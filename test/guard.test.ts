import { expect, test } from "bun:test";
import { consultsGraph, Guard, type GuardOptions, lookupOf, outcomeOf, TEACH_BYTES } from "../src/guard";
import { fixtureIndex } from "./helpers";

const text = (value: string) => [{ type: "text", text: value }];
const grep = (pattern: string) => lookupOf("grep", { pattern })!;

function guard(options: Partial<GuardOptions> = {}) {
	const current: GuardOptions = { mode: "assist", threshold: 3, ...options };
	return { guard: new Guard(() => current), options: current };
}

test("lookupOf reads what omp's lookups are about", () => {
	expect(lookupOf("grep", { pattern: "function\\s+openPane" })).toEqual({
		kind: "text",
		terms: ["openPane"],
		exact: null,
		scoped: false,
	});
	expect(lookupOf("grep", { pattern: "openPane", path: "src/launch.ts" })?.scoped).toBe(true);
	expect(lookupOf("grep", { pattern: "openPane", path: "src/**/*.ts" })?.scoped).toBe(false);
	expect(lookupOf("grep", { pattern: "openPane", path: "src" })?.scoped).toBe(false);
	expect(lookupOf("grep", { pattern: "openPane" })?.exact).toBe("openPane");
	expect(lookupOf("glob", { path: "src/**/*launch*.ts" })).toEqual({ kind: "name", terms: ["launch"], exact: null });
	expect(lookupOf("glob", { pattern: "**/*settings*", path: "src" })?.terms).toEqual(["settings"]);
	expect(lookupOf("read", { path: "src/pane/launcher.ts:20-40" })).toEqual({
		kind: "read",
		terms: ["pane", "launcher"],
		exact: null,
	});
	expect(lookupOf("bash", { command: "rg openPane src" })).toEqual({
		kind: "text",
		terms: ["openPane"],
		exact: null,
		quiet: false,
	});
	expect(lookupOf("bash", { command: "rg -l openPane | xargs rm" })?.quiet).toBe(true);
});

test("lookupOf ignores calls that are not lookups of the tree", () => {
	expect(lookupOf("read", { path: "https://example.com/page" })).toBeNull();
	expect(lookupOf("glob", {})).toBeNull();
	expect(lookupOf("bash", { command: "bun test" })).toBeNull();
	expect(lookupOf("edit", { path: "src/a.ts" })).toBeNull();
	expect(lookupOf("grep", {})).toBeNull();
});

test("consultsGraph covers the tool and the CLI through bash", () => {
	expect(consultsGraph("code_graph", { op: "def" })).toBe(true);
	expect(consultsGraph("bash", { command: "graphify explain openPane" })).toBe(true);
	expect(consultsGraph("bash", { command: "ls" })).toBe(false);
	expect(consultsGraph("grep", { pattern: "graphify" })).toBe(false);
});

// The shapes below are what omp 19.5.1 returns (docs/findings.md).
test("outcomeOf tells a miss from a hit, a cut list and an unrelated failure", () => {
	expect(outcomeOf("grep", { content: text("No matches found"), details: { matchCount: 0 }, isError: false })).toBe(
		"miss",
	);
	expect(outcomeOf("grep", { content: text("src/a.ts:3: x"), details: { matchCount: 1 }, isError: false })).toBe(
		"hit",
	);
	expect(
		outcomeOf("grep", { content: text("..."), details: { matchCount: 90, fileLimitReached: true }, isError: false }),
	).toBe("cut");
	expect(outcomeOf("grep", { content: text("Path not found: srcc"), details: {}, isError: true })).toBe("miss");
	expect(outcomeOf("grep", { content: text("regex parse error"), details: {}, isError: true })).toBe("other");

	expect(outcomeOf("glob", { content: text("No files found"), details: { fileCount: 0 }, isError: false })).toBe(
		"miss",
	);
	expect(outcomeOf("glob", { content: text("src/a.ts"), details: { fileCount: 1 }, isError: false })).toBe("hit");

	expect(outcomeOf("read", { content: text("Path 'src/x.ts' not found"), details: {}, isError: true })).toBe("miss");
	expect(outcomeOf("read", { content: text("permission denied"), details: {}, isError: true })).toBe("other");
	expect(outcomeOf("read", { content: text("1: code"), details: {}, isError: false })).toBe("hit");

	const bash = (body: string, exitCode: number | undefined, isError: boolean) =>
		outcomeOf("bash", { content: text(body), details: { exitCode }, isError });
	expect(bash("(no output)\n\n[exit code 1]", 1, true)).toBe("miss");
	expect(bash("(no output, exit code 0)", undefined, false)).toBe("miss");
	expect(bash("(no output)\n\n[exit code 2]", 2, true)).toBe("other");
	expect(bash("src/a.ts:1:x", undefined, false)).toBe("hit");
	expect(bash("rg: unrecognized flag", 2, true)).toBe("other");
	expect(outcomeOf("edit", { content: [], details: {}, isError: false })).toBe("other");
});

test("outcomeOf does not read absence into a result that cannot show it", () => {
	const empty = { content: text("(no output, exit code 0)"), details: {}, isError: false };
	const shell = (command: string) => outcomeOf("bash", empty, lookupOf("bash", { command }));
	expect(shell("rg -n openPane src")).toBe("miss");
	expect(shell("rg -n openPane src | head -5")).toBe("miss");
	expect(shell("find . -name '*launch*'")).toBe("miss");
	// Found and acted on, found and written elsewhere, asked only for an exit code.
	expect(shell("rg -l openPane | xargs sed -i s/a/b/")).toBe("other");
	expect(shell("rg -n openPane src > /tmp/out.txt")).toBe("other");
	expect(shell("grep -rq openPane src")).toBe("other");
	expect(shell("find . -name '*.pyc' -delete")).toBe("other");

	const timedOut = { content: text("(no output)"), details: { timedOut: true }, isError: true };
	expect(outcomeOf("bash", timedOut, lookupOf("bash", { command: "rg openPane" }))).toBe("other");
	expect(outcomeOf("glob", { content: text(""), details: { fileCount: 0, timedOut: true }, isError: false })).toBe(
		"other",
	);
	const pastEnd = "No more results (3 files total; skip=40 is past the end)";
	expect(outcomeOf("grep", { content: text(pastEnd), details: { matchCount: 0 }, isError: false })).toBe("other");
});

test("a miss gets the graph's closest names at once", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard();
	const advice = g.after("s", grep("open_pane"), "miss", index);
	expect(advice?.note).toBe(
		"[graphify] Nothing matched, but the code graph has close names:\n" +
			"  src/launch.ts:20 openPane() (4 uses)\n" +
			"  tests/launch.ts:3 checkOpenPane()",
	);
	expect(advice?.directive).toBeUndefined();
	expect(g.misses("s")).toBe(1);
});

test("a miss the graph knows nothing about adds nothing until the threshold", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard({ threshold: 2 });
	expect(g.after("s", grep("zzzqqq"), "miss", index)).toBeUndefined();
	const second = g.after("s", grep("qqqzzz"), "miss", index);
	expect(second?.note).toBeUndefined();
	expect(second?.directive).toContain("2 lookups in a row found nothing (zzzqqq, qqqzzz)");
	expect(second?.directive).toContain('`code_graph` tool with op "query"');
});

test("a file lookup is answered with files, then with the files of matching symbols", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard();
	const byName = g.after("s", lookupOf("glob", { path: "**/*launcher*" })!, "miss", index);
	expect(byName?.note).toContain("  src/launch.ts\n  tests/launch.ts");
	const bySymbol = g.after("s", lookupOf("read", { path: "src/wtArgv.ts" })!, "miss", index);
	expect(bySymbol?.note).toContain("src/launch.ts:16 wtArgv()");
});

test("the escalation comes once, at the threshold, and names what was looked for", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard();
	expect(g.after("s", grep("paneLauncher"), "miss", index)?.directive).toBeUndefined();
	expect(g.after("s", lookupOf("glob", { path: "**/*spawn*" })!, "miss", index)?.directive).toBeUndefined();
	const third = g.after("s", lookupOf("bash", { command: "rg startPane" })!, "miss", index);
	expect(third?.directive).toContain("3 lookups in a row found nothing (paneLauncher, spawn, startPane)");
	expect(third?.directive).not.toContain("refused");
	expect(g.after("s", grep("another"), "miss", index)?.directive).toBeUndefined();
	expect(g.before("s", grep("another"))).toBeUndefined();
});

test("a search that finds something ends the streak; a read that works does not", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard();
	g.after("s", grep("nope1"), "miss", index);
	g.after("s", lookupOf("read", { path: "src/launch.ts" })!, "hit", index);
	expect(g.misses("s")).toBe(1);
	g.after("s", grep("openPane"), "hit", index);
	expect(g.misses("s")).toBe(0);
	g.after("s", grep("nope2"), "miss", index);
	g.after("s", grep("nope3"), "other", index);
	expect(g.misses("s")).toBe(1);
});

test("strict mode refuses searches after the threshold until the graph is consulted", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard({ mode: "strict", threshold: 2 });
	g.after("s", grep("nope1"), "miss", index);
	expect(g.before("s", grep("nope2"))).toBeUndefined();
	const second = g.after("s", grep("nope2"), "miss", index);
	expect(second?.directive).toContain("Text and file searches are refused until you have.");

	expect(g.before("s", grep("nope3"))).toContain("2 lookups in a row found nothing, so searches are paused");
	expect(g.before("s", lookupOf("bash", { command: "rg nope3" }))).toBeDefined();
	expect(g.before("s", lookupOf("glob", { path: "**/*nope*" }))).toBeDefined();
	// Reading a file and running other commands stay possible.
	expect(g.before("s", lookupOf("read", { path: "src/launch.ts" }))).toBeUndefined();
	expect(g.before("s", null)).toBeUndefined();
	expect(g.before("other-session", grep("nope3"))).toBeUndefined();

	g.consulted("s");
	expect(g.before("s", grep("nope3"))).toBeUndefined();
	expect(g.misses("s")).toBe(0);
});

test("a new prompt and a mode change lift the pause", async () => {
	const index = await fixtureIndex();
	const { guard: g, options } = guard({ mode: "strict", threshold: 1 });
	g.after("s", grep("nope"), "miss", index);
	expect(g.before("s", grep("nope"))).toBeDefined();
	options.mode = "assist";
	expect(g.before("s", grep("nope"))).toBeUndefined();
	options.mode = "strict";
	g.newPrompt("s");
	expect(g.before("s", grep("nope"))).toBeUndefined();
	g.after("s", grep("nope"), "miss", index);
	g.drop("s");
	expect(g.before("s", grep("nope"))).toBeUndefined();
});

test("off mode, a missing graph and non-lookups do nothing", async () => {
	const index = await fixtureIndex();
	expect(guard({ mode: "off" }).guard.after("s", grep("open_pane"), "miss", index)).toBeUndefined();
	const { guard: g } = guard();
	expect(g.after("s", grep("open_pane"), "miss", null)).toBeUndefined();
	expect(g.after("s", null, "miss", index)).toBeUndefined();
	expect(g.misses("s")).toBe(0);
});

test("one long hit list for a single symbol earns one hint per session", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard();
	expect(g.after("s", grep("openPane"), "hit", index, { bytes: TEACH_BYTES - 1 })).toBeUndefined();
	expect(g.after("s", grep("open.*Pane"), "hit", index, { bytes: 9000 })).toBeUndefined();
	expect(g.after("s", grep("notInTheGraph"), "cut", index, { bytes: 9000 })).toBeUndefined();
	const hint = g.after("s", grep("openPane"), "cut", index, { bytes: 3276 });
	expect(hint?.note).toBeUndefined();
	expect(hint?.directive).toContain("returned 3.2 KB for one symbol");
	expect(hint?.directive).toContain('target "openPane"');
	expect(hint?.directive).toContain("it is defined at src/launch.ts:20");
	expect(g.after("s", grep("wtArgv"), "hit", index, { bytes: 9000 })).toBeUndefined();
	expect(g.after("t", grep("wtArgv"), "hit", index, { bytes: 9000 })?.directive).toContain("src/launch.ts:16");
});

test("only a search of the tree for a name counts as a wrong guess", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard({ mode: "strict", threshold: 2 });
	// Globs without a name in them, files that are not there, one file searched for a string.
	for (const path of ["**/*.test.ts", "**/*.spec.ts", "**/__tests__/**"])
		expect(g.after("s", lookupOf("glob", { path })!, "miss", index)).toBeUndefined();
	for (const path of [".eslintrc.json", "vitest.config.ts", "src/launcher.ts"])
		expect(g.after("s", lookupOf("read", { path })!, "miss", index)?.directive).toBeUndefined();
	for (const pattern of ["spawnPane", "PaneLauncher", "startPane"])
		expect(
			g.after("s", lookupOf("grep", { pattern, path: "src/app.ts" })!, "miss", index)?.directive,
		).toBeUndefined();
	expect(g.misses("s")).toBe(0);
	expect(g.before("s", grep("anything"))).toBeUndefined();
	// A file that is not there still gets the graph's idea of where it is.
	expect(g.after("s", lookupOf("read", { path: "src/launcher.ts" })!, "miss", index)?.note).toContain("src/launch.ts");
});

test("what the graph says about a file edited since it was built is not offered and not held against the search", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard({ threshold: 1 });
	// The model renamed openPane and greps to confirm it is gone: the graph still has it, at a line that moved.
	const edited = new Set(["src/launch.ts"]);
	const advice = g.after("s", grep("openPane"), "miss", index, { edited });
	expect(advice?.note ?? "").not.toContain("src/launch.ts");
	expect(advice?.directive).toBeUndefined();
	expect(g.misses("s")).toBe(0);
	// The long-list hint does not cite a definition in an edited file either.
	expect(g.after("s", grep("openPane"), "hit", index, { bytes: 9000, edited })).toBeUndefined();
	// With nothing edited the same miss is a guess.
	expect(g.after("s", grep("open_pane"), "miss", index)?.directive).toContain("1 lookups in a row");
});

test("paths are given as the session reads them", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard();
	const place = (file: string) => `../../${file}`;
	expect(g.after("s", grep("open_pane"), "miss", index, { place })?.note).toContain(
		"  ../../src/launch.ts:20 openPane() (4 uses)",
	);
	expect(g.after("s", grep("openPane"), "cut", index, { bytes: 9000, place })?.directive).toContain(
		"it is defined at ../../src/launch.ts:20",
	);
});

test("a session without the tool gets the names but is never sent to it or locked out", async () => {
	const index = await fixtureIndex();
	const { guard: g } = guard({ mode: "strict", threshold: 2 });
	const situation = { canConsult: false };
	expect(g.after("s", grep("open_pane"), "miss", index, situation)?.note).toContain("openPane()");
	for (const pattern of ["nope1", "nope2", "nope3"])
		expect(g.after("s", grep(pattern), "miss", index, situation)?.directive).toBeUndefined();
	expect(g.before("s", grep("nope4"))).toBeUndefined();
	expect(g.after("s", grep("openPane"), "hit", index, { bytes: 9000, canConsult: false })).toBeUndefined();
});
