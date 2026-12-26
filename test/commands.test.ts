import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { INSTALL_HINT, run as realRun } from "../src/cli";
import {
	type App,
	completions,
	graphifyCommand,
	hideFromSearch,
	RULE_FILE,
	RULE_TEXT,
	tilde,
	took,
	words,
} from "../src/commands";
import { findGraphRoot, GraphCache } from "../src/graph";
import { DEFAULT_SETTINGS, loadSettings } from "../src/settings";
import { Updater } from "../src/updater";
import { type Call, cleanup, fakeRun, missing, ok, type Reply, tempDir, tempProject, writeGraph } from "./helpers";

afterEach(cleanup);

interface Said {
	text: string;
	level?: string;
	context?: boolean;
}

/** graphify as the commands see it: `update` writes the fixture graph, as the real one writes a graph. */
function graphifyReply(over: (call: Call) => ReturnType<Reply> = () => undefined) {
	return async (call: Call) => {
		const custom = await over(call);
		if (custom) return custom;
		if (call.program !== "graphify") return undefined;
		const [sub, action] = call.args;
		if (sub === "--version") return ok("graphify 0.9.133\n");
		if (sub === "update") {
			await writeGraph(call.cwd);
			return ok("[graphify watch] Rebuilt: 19 nodes, 33 edges, 5 communities\n");
		}
		if (sub === "hook" && action === "status")
			return ok("post-commit: not installed\npost-checkout: not installed\n");
		if (sub === "hook") return ok(`graphify hooks ${action}ed\n`);
		if (sub === "def") return ok("openPane()  src/launch.ts:L20\n");
		return ok(`ran ${call.args.join(" ")}\n`);
	};
}

async function rig(options: { graph?: boolean; reply?: Parameters<typeof graphifyReply>[0] } = {}) {
	const root = await tempProject({ graph: options.graph });
	const fake = fakeRun(graphifyReply(options.reply));
	const settings = { ...DEFAULT_SETTINGS };
	const settingsFile = path.join(await tempDir(), "omp-graphify.json");
	const cache = new GraphCache();
	const updater = new Updater({ run: fake.run, bin: () => settings.bin, now: () => Date.now() });
	const said: Said[] = [];
	const seen = { synced: 0, refreshed: 0 };
	const rootOf = (cwd: string) => findGraphRoot(cwd);
	const app: App = {
		settings,
		settingsFile,
		run: fake.run,
		cache,
		updater,
		rootOf,
		syncTool: async () => void seen.synced++,
		refresh: () => void seen.refreshed++,
		tool: {
			run: fake.run,
			bin: () => settings.bin,
			rootOf,
			indexOf: r => cache.peek(r)?.index ?? null,
			staleNote: () => null,
		},
	};
	const command = (args: string, cwd = root) =>
		graphifyCommand(args, cwd, app, (text, o = {}) => void said.push({ text, ...o }));
	const graphifyCalls = () => fake.calls.filter(call => call.program === "graphify").map(call => call.args.join(" "));
	return { root, app, said, seen, command, calls: fake.calls, graphifyCalls, settingsFile };
}

test("words groups quoted text; completions follow the subcommand", () => {
	expect(words(`query "how does the pane open" 'and close'  now`)).toEqual([
		"query",
		"how does the pane open",
		"and close",
		"now",
	]);
	expect(completions("")?.map(item => item.value)).toContain("init");
	expect(completions("se")).toEqual([{ label: "setup", value: "setup" }]);
	expect(completions("up")).toEqual([{ label: "update", value: "update" }]);
	expect(completions("config ")?.map(item => item.label)).toEqual([
		"mode",
		"threshold",
		"auto",
		"surface",
		"bin",
		"widget",
	]);
	expect(completions("config mode s")).toEqual([{ label: "strict", value: "config mode strict" }]);
	expect(completions("config threshold ")).toBeNull();
	expect(completions("hooks u")).toEqual([{ label: "uninstall", value: "hooks uninstall" }]);
	expect(completions("rule o")?.map(item => item.value)).toEqual(["rule on", "rule off"]);
	expect(completions("init --")).toEqual([{ label: "--hooks", value: "init --hooks" }]);
	expect(completions("query pane")).toBeNull();
	expect(completions("zzz")).toBeNull();
});

test("status without a graph points at init", async () => {
	const r = await rig();
	await r.command("");
	expect(r.said).toHaveLength(1);
	expect(r.said[0]?.text).toBe(
		"graphify 0.9.133\nNo code graph in this project. Build one with /graphify init.\n" +
			"mode assist (threshold 3), auto turn, code_graph as a top-level tool",
	);
});

test("status with a graph reports its size, freshness, hooks and rule", async () => {
	const r = await rig({ graph: true });
	await r.command("status", path.join(r.root));
	const lines = r.said[0]!.text.split("\n");
	expect(lines[1]).toBe(
		`graph: ${path.join(r.root, "graphify-out")} (19 nodes, 33 edges, 5 communities, 4 code files)`,
	);
	expect(lines[2]).toBe("built outside git, up to date");
	expect(lines[3]).toBe("git hooks: not installed (/graphify hooks install); search rule: off");

	r.app.updater.markDirty(r.root, "src/a.ts", r.root);
	await r.command("rule on");
	await r.command("status");
	const after = r.said.at(-1)!.text.split("\n");
	expect(after[2]).toBe("built outside git, stale: 1 file edited since the last update");
	expect(after[3]).toEndWith("search rule: on");
});

test("status and init say how to install graphify when it is missing", async () => {
	const r = await rig({ reply: call => (call.program === "graphify" ? missing : undefined) });
	await r.command("status");
	expect(r.said[0]?.text).toStartWith(INSTALL_HINT);
	await r.command("init");
	expect(r.said[1]).toEqual({ text: INSTALL_HINT, level: "error" });
	expect(await findGraphRoot(r.root)).toBeNull();
});

test("init builds the graph at the repository root, turns the tool on and hides the graph from searches", async () => {
	const r = await rig();
	const deep = path.join(r.root, "src");
	await fs.mkdir(deep);
	await r.command("init", deep);
	expect(r.calls.find(call => call.args[0] === "update")).toEqual({
		program: "graphify",
		args: ["update", "."],
		cwd: r.root,
	});
	expect(r.said[0]?.text).toContain(`building the code graph in ${tilde(r.root)}`);
	const report = r.said[1]!.text.split("\n");
	expect(report[0]).toBe("graphify: 19 nodes, 33 edges, 5 communities. The code_graph tool is on.");
	expect(report[1]).toStartWith("Added graphify-out/ to .ignore");
	expect(report[2]).toBe("Keep it current outside omp too with /graphify hooks install.");
	expect(await fs.readFile(path.join(r.root, ".ignore"), "utf8")).toBe("graphify-out/\n");
	// .ignore is written before the build: a file newer than the graph would make it look out of date at once.
	const order = r.calls.map(call => call.args[0]);
	expect(order.indexOf("check-ignore")).toBeLessThan(order.indexOf("update"));
	expect(r.app.cache.peek(r.root)?.index.stats.nodes).toBe(19);
	expect(r.seen).toEqual({ synced: 1, refreshed: 1 });
});

test("init with surface shell says the tool is top-level until the next session", async () => {
	const r = await rig();
	r.app.settings.surface = "shell";
	await r.command("init");
	expect(r.said[1]!.text.split("\n")).toContain(
		"code_graph is a top-level tool for the rest of this session and a bash command from the next.",
	);
});

test("init --hooks installs graphify's git hooks; a failed build is reported", async () => {
	const r = await rig();
	await r.command("init --hooks");
	expect(r.graphifyCalls()).toContain("hook install");
	expect(r.said[1]?.text).toContain("Git hooks installed");

	const failing = await rig({
		reply: call => (call.args[0] === "update" ? ok("ValueError: no files", 1) : undefined),
	});
	await failing.command("init");
	expect(failing.said[1]).toEqual({ text: "graphify: the build failed: ValueError: no files", level: "error" });
	expect(failing.seen.synced).toBe(0);
});

test("setup writes the files before it builds, then says what to commit", async () => {
	const r = await rig({
		reply: call => (call.program === "git" ? realRun("git", call.args, { cwd: call.cwd }) : undefined),
	});
	await fs.rm(path.join(r.root, ".git"), { recursive: true });
	Bun.spawnSync(["git", "init", "-q"], { cwd: r.root });
	await r.command("setup");
	const calls = r.graphifyCalls();
	expect(calls.at(-1)).toBe("update .");
	expect(calls).toContain("install --project --platform claude");
	expect(calls).toContain("install --project --platform codex");
	expect(calls).toContain("hook install");
	const report = r.said.at(-1)!.text;
	expect(report).toStartWith("graphify: 19 nodes, 33 edges, 5 communities. The code_graph tool is on.");
	expect(report).toContain("To share it, review and commit: .gitignore, .graphifyignore,");
	expect(await fs.readFile(path.join(r.root, RULE_FILE), "utf8")).toBe(RULE_TEXT);
	// git ignores the graph now, so searches need no .ignore.
	expect(await Bun.file(path.join(r.root, ".ignore")).exists()).toBe(false);
	expect(r.seen).toEqual({ synced: 1, refreshed: 1 });
});

test("setup reports a step that failed, a failed build and a missing graphify", async () => {
	const partly = await rig({ reply: call => (call.args.at(-1) === "codex" ? ok("error: no", 1) : undefined) });
	await partly.command("setup");
	expect(partly.said.at(-1)?.level).toBe("warning");
	expect(partly.said.at(-1)?.text).toContain("NOT DONE  Codex: graphify's installer failed: error: no");

	const unbuilt = await rig({
		reply: call => (call.args[0] === "update" ? ok("ValueError: no files", 1) : undefined),
	});
	await unbuilt.command("setup");
	expect(unbuilt.said.at(-1)?.level).toBe("error");
	expect(unbuilt.said.at(-1)?.text).toStartWith("graphify: the build failed: ValueError: no files\n");

	const none = await rig({ reply: call => (call.program === "graphify" ? missing : undefined) });
	await none.command("setup");
	expect(none.said).toEqual([{ text: INSTALL_HINT, level: "error" }]);
	expect(await Bun.file(path.join(none.root, ".graphifyignore")).exists()).toBe(false);
});

test("hideFromSearch leaves a git-ignored graph and an existing entry alone, and appends to an existing .ignore", async () => {
	const ignored = await tempProject();
	expect(await hideFromSearch(ignored, { run: fakeRun(() => ok()).run })).toBeNull();
	expect(await Bun.file(path.join(ignored, ".ignore")).exists()).toBe(false);

	const notIgnored = { run: fakeRun(() => undefined).run };
	const root = await tempProject();
	await fs.writeFile(path.join(root, ".ignore"), "dist");
	expect(await hideFromSearch(root, notIgnored)).toStartWith("Added graphify-out/ to .ignore");
	expect(await fs.readFile(path.join(root, ".ignore"), "utf8")).toBe("dist\ngraphify-out/\n");
	expect(await hideFromSearch(root, notIgnored)).toBeNull();
	expect(await fs.readFile(path.join(root, ".ignore"), "utf8")).toBe("dist\ngraphify-out/\n");
});

test("hideFromSearch asks real git, before the graph directory exists", async () => {
	const root = await tempProject();
	await fs.rm(path.join(root, ".git"), { recursive: true });
	Bun.spawnSync(["git", "init", "-q"], { cwd: root });
	expect(await hideFromSearch(root, { run: realRun })).toStartWith("Added graphify-out/ to .ignore");
	await fs.rm(path.join(root, ".ignore"));
	await fs.writeFile(path.join(root, ".gitignore"), "graphify-out/\n");
	expect(await hideFromSearch(root, { run: realRun })).toBeNull();
	expect(await Bun.file(path.join(root, ".ignore")).exists()).toBe(false);
});

test("update rebuilds an existing graph and refuses without one", async () => {
	const none = await rig();
	await none.command("update");
	expect(none.said[0]).toMatchObject({
		level: "warning",
		text: "No code graph in this project. Build one with /graphify init.",
	});

	const r = await rig({ graph: true });
	await r.command("update --force");
	expect(r.graphifyCalls()).toEqual(["update . --force"]);
	expect(r.said[0]?.text).toBe("graphify: 19 nodes, 33 edges, 5 communities");
	expect(r.said[0]?.level).toBe("info");
	expect(r.seen.refreshed).toBe(1);
});

test("config lists, shows, sets and persists settings", async () => {
	const r = await rig();
	await r.command("config");
	expect(r.said[0]?.text.split("\n")).toHaveLength(6);
	expect(r.said[0]?.text).toContain('mode = "assist"');

	await r.command("config mode");
	expect(r.said[1]?.text).toStartWith('graphify mode = "assist"');

	await r.command("config mode strict");
	expect(r.said[2]?.text).toBe('graphify mode = "strict"');
	expect(r.app.settings.mode).toBe("strict");
	expect(loadSettings(r.settingsFile).mode).toBe("strict");

	await r.command("config surface shell");
	expect(r.said[3]?.text).toBe('graphify surface = "shell" (applies when omp restarts)');
	await r.command("config threshold 5");
	expect(loadSettings(r.settingsFile)).toMatchObject({ mode: "strict", surface: "shell", threshold: 5 });

	await r.command("config threshold lots");
	expect(r.said.at(-1)).toMatchObject({ level: "error" });
	await r.command("config colour blue");
	expect(r.said.at(-1)?.text).toStartWith('Unknown setting "colour".');
	expect(r.app.settings.threshold).toBe(5);
});

test("hooks passes install, uninstall and status to graphify at the root", async () => {
	const r = await rig({ graph: true });
	await r.command("hooks install", r.root);
	await r.command("hooks");
	await r.command("hooks frobnicate");
	expect(r.graphifyCalls()).toEqual(["hook install", "hook status"]);
	expect(r.said[0]).toEqual({ text: "graphify hooks installed", level: "info" });
	expect(r.said[2]).toMatchObject({ level: "error", text: "Usage: /graphify hooks [install|uninstall|status]" });
});

test("rule on writes the project rule only when there is a graph; rule off removes only its own file", async () => {
	const none = await rig();
	await none.command("rule on");
	expect(none.said[0]?.level).toBe("warning");
	expect(await Bun.file(path.join(none.root, RULE_FILE)).exists()).toBe(false);

	const r = await rig({ graph: true });
	const file = path.join(r.root, RULE_FILE);
	await r.command("rule");
	expect(r.said[0]?.text).toBe("graphify search rule: off");
	await r.command("rule on");
	expect(await fs.readFile(file, "utf8")).toBe(RULE_TEXT);
	await r.command("rule status");
	expect(r.said[2]?.text).toBe(`graphify search rule: on (${tilde(file)})`);
	await r.command("rule off");
	expect(await Bun.file(file).exists()).toBe(false);
	await r.command("rule off");
	expect(r.said[4]?.text).toBe("graphify search rule: already off.");

	const mine = "---\ndescription: mine\n---\nhand-written rule\n";
	await fs.writeFile(file, mine);
	await r.command("rule off");
	expect(await fs.readFile(file, "utf8")).toBe(mine);
	// Nor does "on" replace a file it did not write, or one of its own that was tuned since.
	await r.command("rule on");
	expect(r.said.at(-1)).toMatchObject({ level: "warning", text: expect.stringContaining("was left as it is") });
	expect(await fs.readFile(file, "utf8")).toBe(mine);
	const tuned = RULE_TEXT.replace("scope:", "# tuned\nscope:");
	await fs.writeFile(file, tuned);
	await r.command("rule on");
	expect(r.said.at(-1)?.text).toBe(`graphify search rule: already on (${tilde(file)}).`);
	expect(await fs.readFile(file, "utf8")).toBe(tuned);
	await r.command("rule sideways");
	expect(r.said.at(-1)?.level).toBe("error");
});

test("the rule's condition matches shell text searches and nothing else", () => {
	const source = /condition: "(.+)"\n/.exec(RULE_TEXT)![1]!.replaceAll("\\\\", "\\");
	const condition = new RegExp(source);
	for (const command of [
		"grep -rn openPane src",
		"grep -R foo .",
		"rg openPane",
		"cd x && rg -n foo",
		"git grep foo",
		"ack foo",
	]) {
		expect(condition.test(command)).toBe(true);
	}
	for (const command of ["grep foo file.txt", "ls | grep foo", "cargo build", "echo merge", "bun test"]) {
		expect(condition.test(command)).toBe(false);
	}
});

test("a lookup subcommand asks the graph and puts the answer in the conversation", async () => {
	const r = await rig({ graph: true });
	await r.command("def openPane");
	expect(r.graphifyCalls()).toEqual(["def openPane"]);
	expect(r.said[0]).toEqual({ text: "openPane()  src/launch.ts:L20", level: "info", context: true });

	await r.command('path startApp "wtArgv"');
	expect(r.graphifyCalls()[1]).toBe("path startApp wtArgv");
	await r.command("query how does the pane open");
	expect(r.graphifyCalls()[2]).toBe("query how does the pane open --budget 2000");

	const none = await rig();
	await none.command("def openPane");
	expect(none.said[0]).toMatchObject({ level: "error", context: false });
});

test("run passes arguments through, then re-reads the project; help and unknown subcommands explain", async () => {
	const r = await rig({ graph: true });
	await r.command("run export obsidian --dir vault");
	expect(r.graphifyCalls()).toEqual(["export obsidian --dir vault"]);
	expect(r.said[0]).toEqual({ text: "ran export obsidian --dir vault", level: "info" });
	expect(r.seen).toEqual({ synced: 1, refreshed: 1 });
	await r.command("run");
	expect(r.said[1]?.level).toBe("error");
	await r.command("help");
	expect(r.said[2]?.text).toContain("/graphify init [--hooks]");
	await r.command("frobnicate");
	expect(r.said[3]).toMatchObject({ level: "error" });
	expect(r.said[3]?.text).toStartWith('Unknown subcommand "frobnicate".');
});

test("paths under home are shown with a tilde, and only runs long enough to notice say how long they took", () => {
	const home = path.resolve("/home/me");
	expect(tilde(path.join(home, "code", "app"), home)).toBe(`~${path.sep}code${path.sep}app`);
	expect(tilde(home, home)).toBe("~");
	expect(tilde(path.resolve("/home/mellow/app"), home)).toBe(path.resolve("/home/mellow/app"));
	expect(tilde(path.resolve("/srv/app"), path.parse(home).root)).toBe(path.resolve("/srv/app"));
	expect(took(999)).toBe("");
	expect(took(1_234)).toBe("1.2 s");
	expect(took(32_600)).toBe("33 s");
});
