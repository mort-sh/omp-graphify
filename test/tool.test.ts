import { expect, test } from "bun:test";
import { INSTALL_HINT } from "../src/cli";
import { answer, MAX_OUTPUT_BYTES, OPS, type ToolDeps, toolArgs } from "../src/tool";
import { fakeRun, fixtureIndex, missing, ok, type Reply } from "./helpers";

test("toolArgs maps every op to graphify's argv", () => {
	expect(toolArgs({ op: "query", target: " how does the pane open " })).toEqual({
		args: ["query", "how does the pane open", "--budget", "2000"],
	});
	expect(toolArgs({ op: "query", target: "x", budget: 50, depth: 9 })).toEqual({
		args: ["query", "x", "--budget", "200", "--depth", "6"],
	});
	expect(toolArgs({ op: "query", target: "x", budget: 1e9 })).toEqual({ args: ["query", "x", "--budget", "20000"] });
	expect(toolArgs({ op: "callers", target: "openPane", depth: 2.7 })).toEqual({
		args: ["callers", "openPane", "--depth", "2"],
	});
	expect(toolArgs({ op: "affected", target: "openPane", depth: 0 })).toEqual({
		args: ["affected", "openPane", "--depth", "1"],
	});
	expect(toolArgs({ op: "path", target: "startApp", to: "wtArgv" })).toEqual({ args: ["path", "startApp", "wtArgv"] });
	expect(toolArgs({ op: "hubs" })).toEqual({ args: ["god-nodes", "--top", "10"] });
	expect(toolArgs({ op: "hubs", target: "500" })).toEqual({ args: ["god-nodes", "--top", "50"] });
	for (const op of ["def", "callees", "importers", "tests", "outline", "explain"] as const) {
		expect(toolArgs({ op, target: "openPane", depth: 3 })).toEqual({ args: [op, "openPane"] });
	}
});

test("toolArgs refuses a call without what its op needs", () => {
	for (const op of OPS.filter(op => op !== "hubs"))
		expect(toolArgs({ op, target: "  " })).toEqual({ error: `op "${op}" needs a target` });
	expect(toolArgs({ op: "path", target: "a" })).toEqual({ error: 'op "path" needs both target and to' });
});

test("toolArgs never passes a target or `to` that graphify would read as an option", () => {
	for (const op of OPS.filter(op => op !== "hubs"))
		expect(toolArgs({ op, target: " --help" })).toEqual({ error: 'the target cannot start with "-"' });
	expect(toolArgs({ op: "path", target: "a", to: "-o" })).toEqual({ error: '"to" cannot start with "-"' });
});

async function rig(reply: Reply, over: Partial<ToolDeps> = {}) {
	const fake = fakeRun(reply);
	const index = await fixtureIndex();
	const deps: ToolDeps = {
		run: fake.run,
		bin: () => "graphify",
		rootOf: async () => "/repo",
		indexOf: () => index,
		staleNote: () => null,
		...over,
	};
	return { ...fake, deps };
}

test("an answer is graphify's output, run at the graph root, without its tips", async () => {
	const r = await rig(() => ok("openPane()  src/launch.ts:L20\nTip: set GEMINI_API_KEY\n"));
	const result = await answer({ op: "def", target: "openPane" }, "/repo", r.deps);
	expect(result).toEqual({
		text: "openPane()  src/launch.ts:L20",
		isError: false,
		details: { op: "def", code: 0, root: "/repo" },
	});
	expect(r.calls).toEqual([{ program: "graphify", args: ["def", "openPane"], cwd: "/repo" }]);
});

test("no graph, a malformed call and a missing CLI are errors that say what to do", async () => {
	const none = await rig(() => ok("x"), { rootOf: async () => null });
	const noGraph = await answer({ op: "def", target: "openPane" }, "/repo", none.deps);
	expect(noGraph.isError).toBe(true);
	expect(noGraph.text).toContain("/graphify init");
	expect(none.calls).toHaveLength(0);

	const r = await rig(() => missing);
	const malformed = await answer({ op: "path", target: "a" }, "/repo", r.deps);
	expect(malformed.isError).toBe(true);
	expect(malformed.text).toStartWith('code_graph: op "path" needs both target and to.');
	expect(r.calls).toHaveLength(0);

	expect(await answer({ op: "def", target: "openPane" }, "/repo", r.deps)).toMatchObject({
		isError: true,
		text: INSTALL_HINT,
	});
});

test("a name graphify does not know comes back with the index's closest names", async () => {
	const r = await rig(() => ({ ...ok("", 4), stderr: "No node matching 'open_pane'. Try: graphify explain ..." }));
	const result = await answer({ op: "def", target: "open_pane" }, "/repo", r.deps);
	expect(result.isError).toBe(false);
	expect(result.details.code).toBe(4);
	expect(result.text).toBe(
		'No node matches "open_pane".\nClosest names in the graph:\n  src/launch.ts:20 openPane() (4 uses)\n  tests/launch.ts:3 checkOpenPane()',
	);

	const unknown = await answer({ op: "def", target: "zzzqqq" }, "/repo", r.deps);
	expect(unknown.text).toBe('No node matches "zzzqqq". Try op "query" with a description instead of a name.');
	const unloaded = await rig(() => ok("", 4), { indexOf: () => null });
	expect((await answer({ op: "def", target: "open_pane" }, "/repo", unloaded.deps)).text).toContain('Try op "query"');
});

test("an ambiguous name lists its candidates; other failures are errors", async () => {
	const ambiguous = await rig(() => ok("2 nodes match 'launch':\n  src/launch.ts\n  tests/launch.ts", 3));
	expect(await answer({ op: "outline", target: "launch" }, "/repo", ambiguous.deps)).toMatchObject({
		isError: false,
		text: "2 nodes match 'launch':\n  src/launch.ts\n  tests/launch.ts",
	});
	const broken = await rig(() => ({ ...ok("", 1), stderr: "error: graph.json is corrupt" }));
	expect(await answer({ op: "def", target: "x" }, "/repo", broken.deps)).toMatchObject({
		isError: true,
		text: "error: graph.json is corrupt",
	});
	const silent = await rig(() => ok("", 2));
	expect((await answer({ op: "def", target: "x" }, "/repo", silent.deps)).text).toBe("graphify exited with code 2");
	const slow = await rig(() => ({ ...ok("", -1), timedOut: true }));
	expect((await answer({ op: "query", target: "x" }, "/repo", slow.deps)).text).toBe(
		"code_graph: graphify did not answer in time.",
	);
});

test("an empty answer says so, a long one is cut, and a lagging graph is flagged", async () => {
	const empty = await rig(() => ok("\n"));
	expect((await answer({ op: "tests", target: "wtArgv" }, "/repo", empty.deps)).text).toBe("(no results)");

	const long = await rig(() => ok("x".repeat(MAX_OUTPUT_BYTES + 500)));
	const cut = (await answer({ op: "query", target: "x" }, "/repo", long.deps)).text;
	expect(cut.length).toBeLessThan(MAX_OUTPUT_BYTES + 200);
	expect(cut).toEndWith("ask about one symbol]");

	const stale = await rig(() => ok("openPane()  src/launch.ts:L20"), {
		staleNote: () => "2 files edited since the last update",
	});
	expect((await answer({ op: "def", target: "openPane" }, "/repo", stale.deps)).text).toEndWith(
		"\n[graph: 2 files edited since the last update; line numbers in those files may have moved]",
	);
});

test("from a directory below the graph root, file targets are read from there and the answer says where its paths start", async () => {
	const r = await rig(() => ok("launch.ts\n  openPane()  L20\n"));
	const outline = await answer({ op: "outline", target: "launch.ts" }, "/repo/src", r.deps);
	expect(r.calls[0]).toEqual({ program: "graphify", args: ["outline", "src/launch.ts"], cwd: "/repo" });
	expect(outline.text).toBe("launch.ts\n  openPane()  L20\n[paths are relative to /repo]");

	// A name, or a path the graph does not have from there, goes through as it was given.
	await answer({ op: "def", target: "openPane" }, "/repo/src", r.deps);
	expect(r.calls[1]?.args).toEqual(["def", "openPane"]);
	await answer({ op: "outline", target: "src/launch.ts" }, "/repo/src", r.deps);
	expect(r.calls[2]?.args).toEqual(["outline", "src/launch.ts"]);

	const none = await rig(() => ok("", 4));
	const missed = await answer({ op: "def", target: "open_pane" }, "/repo/src", none.deps);
	expect(missed.text).toEndWith("[paths are relative to /repo]");
});
