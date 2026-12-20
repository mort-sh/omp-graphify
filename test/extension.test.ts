import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createExtension, type Deps, MESSAGE_TYPE, STATUS_KEY, WIDGET_PLACED_CHANNEL } from "../src/extension";
import { DEFAULT_SETTINGS, type Settings, saveSettings } from "../src/settings";
import { type Call, cleanup, fakeRun, fixtureRaw, ok, type Reply, tempDir, tempProject, writeGraph } from "./helpers";

afterEach(cleanup);

type Handler = (event: any, ctx: any) => unknown;

/** Stands in for `pi.zod`: every call and property is the same chainable stub; the schema itself is omp's concern. */
const zod: any = new Proxy(() => zod, { get: () => zod });

interface Options {
	graph?: boolean;
	settings?: Partial<Settings>;
	/** What `git rev-parse HEAD` prints; the fixture graph is stamped with `builtAt`. */
	head?: string;
	builtAt?: string;
	reply?: (call: Call) => ReturnType<Reply>;
}

async function rig(options: Options = {}) {
	const root = await tempProject();
	if (options.graph) {
		const raw = await fixtureRaw();
		if (options.builtAt) raw.built_at_commit = options.builtAt;
		await writeGraph(root, raw);
	}
	const settingsFile = path.join(await tempDir(), "omp-graphify.json");
	if (options.settings) saveSettings({ ...DEFAULT_SETTINGS, ...options.settings }, settingsFile);
	const clock = { now: 1_000_000 };
	const fake = fakeRun(async call => {
		const custom = await options.reply?.(call);
		if (custom) return custom;
		if (call.program === "git" && call.args[0] === "rev-parse") {
			if (!options.head) return undefined;
			return ok(call.args.includes("--show-prefix") ? `\n${options.head}\n` : `${options.head}\n`);
		}
		if (call.program === "git" && call.args[0] === "status") return ok("");
		if (call.program === "graphify" && call.args[0] === "update") {
			await writeGraph(call.cwd);
			return ok("[graphify watch] Rebuilt: 19 nodes, 33 edges, 5 communities\n");
		}
		if (call.program === "graphify" && call.args[0] === "--version") return ok("graphify 0.9.129\n");
		if (call.program === "graphify" && call.args[0] === "def") return ok("openPane()  src/launch.ts:L20\n");
		return undefined;
	});
	const deps: Deps = { run: fake.run, settingsFile, now: () => clock.now };
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, any>();
	const tools = new Map<string, any>();
	const state = {
		active: ["read", "grep", "glob", "bash", "edit", "code_graph"],
		status: new Map<string, string | undefined>(),
		notes: [] as { text: string; level: string }[],
		messages: [] as any[],
		label: "",
		renderers: new Map<string, (message: any) => unknown>(),
		events: [] as { channel: string; data: any }[],
		widgets: [] as { key: string; content: unknown; options?: unknown }[],
		panels: 0,
	};
	createExtension(deps)({
		on: (name: string, handler: Handler) => void handlers.set(name, handler),
		registerTool: (tool: any) => void tools.set(tool.name, tool),
		registerCommand: (name: string, command: unknown) => void commands.set(name, command),
		setLabel: (label: string) => {
			state.label = label;
		},
		getActiveTools: () => [...state.active],
		setActiveTools: async (names: string[]) => {
			state.active = names;
		},
		sendMessage: (message: unknown) => void state.messages.push(message),
		registerMessageRenderer: (type: string, renderer: (message: any) => unknown) =>
			void state.renderers.set(type, renderer),
		events: { emit: (channel: string, data: any) => void state.events.push({ channel, data }) },
		zod,
	} as never);
	const ctx = (kind: "main" | "sub" = "main", session = "sess", cwd = root) => ({
		cwd,
		hasUI: true,
		agent: { kind },
		sessionManager: { getSessionId: () => session },
		ui: {
			notify: (text: string, level: string) => void state.notes.push({ text, level }),
			setStatus: (key: string, text: string | undefined) => void state.status.set(key, text),
		},
	});
	/** The interactive TUI: it has the box under the prompt and overlays (which close at once here). */
	const tuiCtx = (session = "sess") => {
		const base = ctx("main", session);
		return {
			...base,
			mode: "tui",
			ui: {
				...base.ui,
				setWidget: (key: string, content: unknown, options?: unknown) =>
					void state.widgets.push({ key, content, options }),
				custom: async () => {
					state.panels++;
				},
			},
		};
	};
	const emit = async (name: string, event: any = {}, context: any = ctx()) => handlers.get(name)?.(event, context);
	const graphifyCalls = () => fake.calls.filter(call => call.program === "graphify").map(call => call.args.join(" "));
	const result = (toolName: string, input: any, text: string, details: any = {}, isError = false, context?: any) =>
		emit("tool_result", { toolName, input, content: [{ type: "text", text }], details, isError }, context);
	const grepMiss = (pattern: string, context?: any) =>
		result("grep", { pattern }, "No matches found", { matchCount: 0 }, false, context);
	return {
		root,
		tuiCtx,
		handlers,
		commands,
		tools,
		state,
		ctx,
		emit,
		calls: fake.calls,
		graphifyCalls,
		result,
		grepMiss,
		clock,
	};
}

/** The status line while the fixture graph is current, being rebuilt, and behind one edited file. */
const CURRENT = "graphify: assist · 19 nodes · 5 communities";
const UPDATING = "graphify: assist · 19 nodes · updating…";
const STALE = "graphify: assist · 19 nodes · stale, 1 edited file";

async function until(done: () => boolean) {
	for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
	expect(done()).toBe(true);
}

test("the factory registers the tool, the command and every handler without acting", async () => {
	const r = await rig();
	expect([...r.tools.keys()]).toEqual(["code_graph"]);
	expect(r.tools.get("code_graph")).toMatchObject({ loadMode: "essential", approval: "read", label: "Code graph" });
	expect([...r.commands.keys()]).toEqual(["graphify"]);
	expect([...r.handlers.keys()].sort()).toEqual([
		"agent_end",
		"before_agent_start",
		"session_branch",
		"session_clear",
		"session_shutdown",
		"session_start",
		"session_switch",
		"tool_call",
		"tool_result",
	]);
	expect(r.state.label).toBe("graphify");
	expect(r.calls).toHaveLength(0);
	expect(r.state.messages).toHaveLength(0);
});

test("surface shell registers the tool for omp to mount inside bash", async () => {
	const r = await rig({ settings: { surface: "shell" } });
	expect(r.tools.get("code_graph").loadMode).toBe("discoverable");
});

test("without a graph the tool is taken out of the session and lookups are left alone", async () => {
	const r = await rig();
	await r.emit("session_start");
	expect(r.state.active).not.toContain("code_graph");
	expect(r.state.status.get(STATUS_KEY)).toBeUndefined();
	expect(await r.grepMiss("open_pane")).toBeUndefined();
	expect(await r.emit("tool_call", { toolName: "grep", input: { pattern: "x" } })).toBeUndefined();
	expect(r.calls).toHaveLength(0);
});

test("with a graph the tool is offered and the status line shows the graph", async () => {
	const r = await rig({ graph: true });
	r.state.active = ["read", "grep"];
	await r.emit("session_start");
	expect(r.state.active).toEqual(["read", "grep", "code_graph"]);
	await until(() => r.state.status.get(STATUS_KEY) === CURRENT);
	expect(r.graphifyCalls()).toEqual([]);
});

test("a session that starts on a stale graph rebuilds it in the background", async () => {
	const r = await rig({ graph: true, builtAt: "a".repeat(40), head: "b".repeat(40) });
	await r.emit("session_start");
	await until(() => r.graphifyCalls().length === 1);
	expect(r.calls.find(call => call.program === "graphify")).toEqual({
		program: "graphify",
		args: ["update", "."],
		cwd: r.root,
	});
	await until(() => r.state.status.get(STATUS_KEY) === CURRENT);
});

test("auto off never rebuilds; a current graph is left alone", async () => {
	const off = await rig({ graph: true, builtAt: "a".repeat(40), head: "b".repeat(40), settings: { auto: "off" } });
	await off.emit("session_start");
	await until(() => off.state.status.get(STATUS_KEY) === CURRENT);
	await Bun.sleep(20);
	expect(off.calls).toHaveLength(0);

	const current = await rig({ graph: true, builtAt: "a".repeat(40), head: "a".repeat(40) });
	await current.emit("session_start");
	await until(() => current.calls.some(call => call.args[0] === "status"));
	await Bun.sleep(20);
	expect(current.graphifyCalls()).toEqual([]);
});

test("a search that finds nothing gets the graph's closest names appended to its result", async () => {
	const r = await rig({ graph: true });
	await r.emit("session_start");
	const patched: any = await r.grepMiss("open_pane");
	expect(patched.content).toHaveLength(2);
	expect(patched.content[0]).toEqual({ type: "text", text: "No matches found" });
	expect(patched.content[1].text).toStartWith(
		"[graphify] Nothing matched, but the code graph has close names:\n  src/launch.ts:20 openPane()",
	);
	expect(patched.additionalContext).toBeUndefined();

	const bash: any = await r.result(
		"bash",
		{ command: "rg wt_argv src" },
		"(no output)\n\n[exit code 1]",
		{ exitCode: 1 },
		true,
	);
	expect(bash.content[1].text).toContain("src/launch.ts:16 wtArgv()");
	const read: any = await r.result("read", { path: "src/launcher.ts" }, "Path 'src/launcher.ts' not found", {}, true);
	expect(read.content[1].text).toContain("  src/launch.ts");
});

test("results that found something, and tools that are not lookups, pass through untouched", async () => {
	const r = await rig({ graph: true });
	expect(
		await r.result("grep", { pattern: "openPane" }, "src/launch.ts:20: export function openPane", { matchCount: 1 }),
	).toBeUndefined();
	expect(
		await r.result("bash", { command: "bun test" }, "(no output)\n\n[exit code 1]", { exitCode: 1 }, true),
	).toBeUndefined();
	expect(await r.result("read", { path: "src/launch.ts" }, "1: import")).toBeUndefined();
});

test("the third miss in a row tells the model to ask the graph; a new prompt starts the count again", async () => {
	const r = await rig({ graph: true });
	expect(((await r.grepMiss("paneLauncher")) as any).additionalContext).toBeUndefined();
	await r.grepMiss("spawnPane");
	const third: any = await r.grepMiss("startPane");
	expect(third.additionalContext).toContain("3 lookups in a row found nothing (paneLauncher, spawnPane, startPane)");

	await r.emit("before_agent_start", { reason: "prompt" });
	await r.grepMiss("one");
	await r.emit("before_agent_start", { reason: "auto-continue" });
	await r.grepMiss("two");
	expect(((await r.grepMiss("three")) as any).additionalContext).toContain("3 lookups in a row");
});

test("strict mode blocks searches after the threshold until code_graph is called", async () => {
	const r = await rig({ graph: true, settings: { mode: "strict", threshold: 2 } });
	const grepCall = () => r.emit("tool_call", { toolName: "grep", input: { pattern: "nope" } });
	await r.grepMiss("nope1");
	expect(await grepCall()).toBeUndefined();
	await r.grepMiss("nope2");
	const blocked: any = await grepCall();
	expect(blocked.block).toBe(true);
	expect(blocked.reason).toContain("Call the `code_graph` tool first");
	expect(await r.emit("tool_call", { toolName: "bash", input: { command: "rg nope" } })).toMatchObject({
		block: true,
	});
	expect(await r.emit("tool_call", { toolName: "read", input: { path: "src/launch.ts" } })).toBeUndefined();
	expect(await r.emit("tool_call", { toolName: "bash", input: { command: "bun test" } })).toBeUndefined();
	// Another session in the same process (a subagent) keeps its own count.
	expect(
		await r.emit("tool_call", { toolName: "grep", input: { pattern: "nope" } }, r.ctx("sub", "other")),
	).toBeUndefined();

	expect(
		await r.emit("tool_call", { toolName: "code_graph", input: { op: "query", target: "pane" } }),
	).toBeUndefined();
	expect(await grepCall()).toBeUndefined();
});

test("mode off leaves every result alone", async () => {
	const r = await rig({ graph: true, settings: { mode: "off" } });
	expect(await r.grepMiss("open_pane")).toBeUndefined();
});

test("the tool runs graphify at the graph root and returns its answer", async () => {
	const r = await rig({ graph: true });
	const deep = path.join(r.root, "src");
	await fs.mkdir(deep);
	const result = await r.tools
		.get("code_graph")
		.execute("id", { op: "def", target: "openPane" }, undefined, undefined, r.ctx("main", "sess", deep));
	expect(result).toEqual({
		content: [{ type: "text", text: `openPane()  src/launch.ts:L20\n[paths are relative to ${r.root}]` }],
		details: { op: "def", code: 0, root: r.root },
		isError: false,
	});
	expect(r.calls.at(-1)).toEqual({ program: "graphify", args: ["def", "openPane"], cwd: r.root });
});

test("a session below the graph root is given paths it can open from where it is", async () => {
	const r = await rig({ graph: true });
	const deep = path.join(r.root, "packages", "web");
	await fs.mkdir(deep, { recursive: true });
	const patched: any = await r.grepMiss("open_pane", r.ctx("main", "sess", deep));
	expect(patched.content[1].text).toContain("  ../../src/launch.ts:20 openPane()");
	const inSrc: any = await r.grepMiss("open_pane", r.ctx("main", "sess", path.join(r.root, "src")));
	expect(inSrc.content[1].text).toContain("  launch.ts:20 openPane()");
});

test("a search for a name the turn just removed is not answered from the graph of before the edit", async () => {
	const r = await rig({ graph: true, settings: { mode: "strict", threshold: 1 } });
	await r.result("edit", { path: "src/launch.ts" }, "edited");
	// Renamed openPane, then checked nothing is left: "no matches" is the right answer.
	const check: any = await r.grepMiss("openPane");
	expect(JSON.stringify(check ?? {})).not.toContain("src/launch.ts");
	expect(check?.additionalContext).toBeUndefined();
	expect(await r.emit("tool_call", { toolName: "grep", input: { pattern: "openPane" } })).toBeUndefined();
});

test("a shell search whose output went elsewhere is not read as finding nothing", async () => {
	const r = await rig({ graph: true });
	const empty = "(no output, exit code 0)";
	expect(await r.result("bash", { command: "rg -l openPane | xargs sed -i s/a/b/" }, empty)).toBeUndefined();
	expect(await r.result("bash", { command: "grep -rq openPane src" }, empty)).toBeUndefined();
	expect(await r.result("bash", { command: "rg -n open_pane src > /tmp/out.txt" }, empty)).toBeUndefined();
	const piped: any = await r.result("bash", { command: "rg -n open_pane src | head -20" }, empty);
	expect(piped.content[1].text).toContain("src/launch.ts:20 openPane()");
});

test("a subagent that was not given the tool is never told to call it, in any mode", async () => {
	const r = await rig({ graph: true, settings: { mode: "strict", threshold: 2 } });
	// omp keeps the hooks for a subagent restricted to other tools, and ignores attempts to add this one.
	r.state.active = ["read", "grep", "glob"];
	const sub = r.ctx("sub", "explore");
	const first: any = await r.grepMiss("open_pane", sub);
	expect(first.content[1].text).toContain("openPane()");
	for (const pattern of ["nope1", "nope2", "nope3"])
		expect(((await r.grepMiss(pattern, sub)) as any)?.additionalContext).toBeUndefined();
	expect(await r.emit("tool_call", { toolName: "grep", input: { pattern: "nope4" } }, sub)).toBeUndefined();
});

test("an update that changed nothing in the graph still settles it: the next session does not update again", async () => {
	// graphify leaves graph.json, and the commit recorded in it, alone when the graph did not change.
	const r = await rig({
		graph: true,
		builtAt: "a".repeat(40),
		head: "b".repeat(40),
		reply: call =>
			call.program === "graphify" && call.args[0] === "update"
				? ok("[graphify watch] Incremental: none of the 5 scanned files differ from the last build.\n")
				: undefined,
	});
	await r.emit("session_start");
	await until(() => r.graphifyCalls().length === 1);
	await until(() => r.state.status.get(STATUS_KEY) === CURRENT);
	await r.emit("session_start");
	await Bun.sleep(30);
	expect(r.graphifyCalls()).toEqual(["update ."]);
	expect(r.state.status.get(STATUS_KEY)).toBe(CURRENT);
});

test("an update that ends after the session moved to another project leaves that project's status line alone", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const r = await rig({
		graph: true,
		reply: async call => {
			if (call.program !== "graphify" || call.args[0] !== "update") return undefined;
			await gate;
			return ok("[graphify watch] Rebuilt: 19 nodes, 33 edges, 5 communities\n");
		},
	});
	await r.emit("session_start");
	await until(() => r.state.status.get(STATUS_KEY) === CURRENT);
	await r.result("edit", { path: "src/launch.ts" }, "edited");
	await r.emit("agent_end");
	await until(() => r.state.status.get(STATUS_KEY) === UPDATING);

	const elsewhere = await tempProject();
	await r.emit("session_switch", {}, r.ctx("main", "sess", elsewhere));
	expect(r.state.status.get(STATUS_KEY)).toBeUndefined();
	release();
	await Bun.sleep(30);
	expect(r.state.status.get(STATUS_KEY)).toBeUndefined();
});

test("a turn that edited code rebuilds the graph when it ends, and the tool flags the lag until then", async () => {
	const r = await rig({ graph: true });
	await r.emit("session_start");
	await until(() => r.state.status.get(STATUS_KEY) === CURRENT);
	await r.emit("agent_end");
	expect(r.graphifyCalls()).toEqual([]);

	await r.result("edit", { path: "src/launch.ts" }, "edited", { path: path.join(r.root, "src", "launch.ts") });
	await r.result("write", { path: "src/broken.ts" }, "failed", {}, true);
	await r.result("read", { path: "src/app.ts" }, "1: code");
	expect(r.state.status.get(STATUS_KEY)).toBe(CURRENT);
	const lagging = await r.tools
		.get("code_graph")
		.execute("id", { op: "def", target: "openPane" }, undefined, undefined, r.ctx());
	expect(lagging.content[0].text).toEndWith(
		"[graph: 1 file edited since the last update; line numbers in those files may have moved]",
	);

	await r.emit("agent_end");
	await until(() => r.graphifyCalls().includes("update ."));
	await until(() => r.state.status.get(STATUS_KEY) === CURRENT);
	const fresh = await r.tools
		.get("code_graph")
		.execute("id", { op: "def", target: "openPane" }, undefined, undefined, r.ctx());
	expect(fresh.content[0].text).toBe("openPane()  src/launch.ts:L20");
});

test("subagent turns and auto session do not start updates; the next main turn does", async () => {
	const r = await rig({ graph: true });
	await r.result("edit", { path: "src/launch.ts" }, "edited", {}, false, r.ctx("sub", "child"));
	await r.emit("agent_end", {}, r.ctx("sub", "child"));
	await Bun.sleep(20);
	expect(r.graphifyCalls()).toEqual([]);
	await r.emit("agent_end");
	await until(() => r.graphifyCalls().length === 1);

	const session = await rig({ graph: true, settings: { auto: "session" } });
	await session.result("edit", { path: "src/launch.ts" }, "edited");
	await session.emit("agent_end");
	await Bun.sleep(20);
	expect(session.graphifyCalls()).toEqual([]);
});

test("the status line says when the graph lags and belongs to the main session", async () => {
	const r = await rig({ graph: true });
	await r.emit("session_start", {}, r.ctx("sub", "child"));
	await Bun.sleep(20);
	expect(r.state.status.size).toBe(0);
	await r.emit("session_start");
	await until(() => r.state.status.get(STATUS_KEY) === CURRENT);
	await r.result("edit", { path: "src/launch.ts" }, "edited");
	await r.emit("session_clear");
	expect(r.state.status.get(STATUS_KEY)).toBe(STALE);
});

test("switching session re-reads the project and forgets the old session's misses", async () => {
	const r = await rig({ settings: { mode: "strict", threshold: 1 } });
	await r.emit("session_start");
	expect(r.state.active).not.toContain("code_graph");
	await writeGraph(r.root);
	await r.emit("session_switch");
	expect(r.state.active).toContain("code_graph");

	await r.grepMiss("nope");
	expect(await r.emit("tool_call", { toolName: "grep", input: { pattern: "nope" } })).toMatchObject({ block: true });
	await r.emit("session_branch");
	expect(await r.emit("tool_call", { toolName: "grep", input: { pattern: "nope" } })).toBeUndefined();
	await r.grepMiss("nope");
	await r.emit("session_shutdown");
	expect(await r.emit("tool_call", { toolName: "grep", input: { pattern: "nope" } })).toBeUndefined();
});

test("/graphify reports one line as a notification and a report as a transcript row outside the context", async () => {
	const r = await rig({ graph: true });
	const command = r.commands.get("graphify");
	expect(command.getArgumentCompletions("ini")).toEqual([{ label: "init", value: "init" }]);
	await command.handler("config mode strict", r.ctx());
	expect(r.state.notes).toEqual([{ text: 'graphify mode = "strict"', level: "info" }]);

	await command.handler("", r.ctx());
	expect(r.state.messages).toHaveLength(1);
	expect(r.state.messages[0]).toMatchObject({ customType: MESSAGE_TYPE, display: true, excludeFromContext: true });
	expect(r.state.messages[0].content).toContain("mode strict (threshold 3)");

	await command.handler("def openPane", r.ctx());
	expect(r.state.messages[1]).toMatchObject({ content: "openPane()  src/launch.ts:L20", excludeFromContext: false });
});

test("/graphify init in a project without a graph builds one and brings the tool in", async () => {
	const r = await rig();
	await r.emit("session_start");
	expect(r.state.active).not.toContain("code_graph");
	await r.commands.get("graphify").handler("init", r.ctx());
	expect(r.graphifyCalls()).toEqual(["--version", "update ."]);
	expect(r.state.active).toContain("code_graph");
	expect(r.state.status.get(STATUS_KEY)).toBe(CURRENT);
	expect(r.state.messages.at(-1).content).toContain("The code_graph tool is on.");
	expect(((await r.grepMiss("open_pane")) as any).content[1].text).toContain("openPane()");
});

test("a command that throws is reported, not raised", async () => {
	const r = await rig({
		graph: true,
		reply: call => {
			if (call.args[0] === "hook") throw new Error("spawn failed");
			return undefined;
		},
	});
	await r.commands.get("graphify").handler("hooks install", r.ctx());
	expect(r.state.notes).toEqual([{ text: "graphify: spawn failed", level: "error" }]);
});

test("sessions created from one extension share the graph and each other's edits", async () => {
	const root = await tempProject({ graph: true });
	const fake = fakeRun(async call => {
		if (call.program === "graphify" && call.args[0] === "update") {
			await writeGraph(call.cwd);
			return ok("[graphify watch] Rebuilt: 19 nodes, 33 edges, 5 communities\n");
		}
		return undefined;
	});
	const factory = createExtension({ run: fake.run, settingsFile: path.join(await tempDir(), "s.json"), now: () => 0 });
	const session = () => {
		const handlers = new Map<string, Handler>();
		factory({
			on: (name: string, handler: Handler) => void handlers.set(name, handler),
			registerTool: () => {},
			registerCommand: () => {},
			setLabel: () => {},
			getActiveTools: () => ["code_graph"],
			setActiveTools: async () => {},
			sendMessage: () => {},
			zod,
		} as never);
		return handlers;
	};
	const context = (kind: string, id: string) => ({
		cwd: root,
		hasUI: false,
		agent: { kind },
		sessionManager: { getSessionId: () => id },
		ui: {},
	});
	const main = session();
	const child = session();
	// The child edits; the main session's turn end picks the edit up.
	await child.get("tool_result")?.(
		{
			toolName: "edit",
			input: { path: "src/launch.ts" },
			content: [{ type: "text", text: "ok" }],
			details: {},
			isError: false,
		},
		context("sub", "child"),
	);
	await main.get("agent_end")?.({}, context("main", "main"));
	await until(() => fake.calls.some(call => call.args[0] === "update"));
});

test("in the TUI the graph is a box under the prompt and the status row stays free; widget off brings the line back", async () => {
	const r = await rig({ graph: true });
	const tui = r.tuiCtx();
	await r.emit("session_start", {}, tui);
	await until(() => r.state.widgets.length > 0);
	expect(r.state.widgets[0]).toMatchObject({ key: STATUS_KEY, options: { placement: "belowEditor" } });
	expect(typeof r.state.widgets[0]!.content).toBe("function");
	expect(r.state.status.get(STATUS_KEY)).toBeUndefined();
	// The other mort-sh extensions hear that a box was added, so the last one can stay last.
	expect(r.state.events).toContainEqual({
		channel: WIDGET_PLACED_CHANNEL,
		data: { key: STATUS_KEY, placement: "belowEditor" },
	});
	// Later changes repaint the box in place: it is set once.
	await r.result("edit", { path: "src/launch.ts" }, "edited", {}, false, tui);
	await r.emit("agent_end", {}, tui);
	await Bun.sleep(30);
	expect(r.state.widgets).toHaveLength(1);

	await r.commands.get("graphify").handler("config widget off", tui);
	expect(r.state.widgets.at(-1)).toMatchObject({ key: STATUS_KEY, content: undefined });
	expect(r.state.status.get(STATUS_KEY)).toStartWith("graphify: assist · 19 nodes");
});

test("/graphify opens the panel in the TUI; /graphify status posts a card the model does not see", async () => {
	const r = await rig({ graph: true });
	const tui = r.tuiCtx();
	await r.emit("session_start", {}, tui);
	await r.commands.get("graphify").handler("", tui);
	expect(r.state.panels).toBe(1);
	await r.commands.get("graphify").handler("config", tui);
	expect(r.state.panels).toBe(2);
	expect(r.state.messages).toHaveLength(0);

	await r.commands.get("graphify").handler("status", tui);
	const message = r.state.messages.at(-1);
	expect(message).toMatchObject({ customType: MESSAGE_TYPE, excludeFromContext: true, details: { kind: "status" } });
	expect(message.details.data.view.size.nodes).toBe(19);
	expect(message.content).toContain("19 nodes, 33 edges, 5 communities");
	expect(r.state.renderers.get(MESSAGE_TYPE)?.(message)).toBeDefined();

	// Outside the TUI `/graphify` still reports as text.
	await r.commands.get("graphify").handler("", r.ctx());
	expect(r.state.panels).toBe(2);
	expect(r.state.messages.at(-1).content).toContain("mode assist (threshold 3)");
});
