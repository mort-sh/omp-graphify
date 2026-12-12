import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { bareName, findGraphRoot, findProjectRoot, formatHit, GraphCache, GraphIndex } from "../src/graph";
import { cleanup, FIXTURE_PROJECT, fixtureIndex, fixtureRaw, tempDir, tempProject, writeGraph } from "./helpers";

afterEach(cleanup);

test("the fixture is what graphify builds from the fixture project", async () => {
	const index = await fixtureIndex();
	expect(index.stats).toEqual({
		nodes: 19,
		edges: 33,
		communities: 5,
		files: 4,
		builtAtCommit: null,
		graphifyVersion: "0.9.129",
	});
	expect(index.hasFile("src/launch.ts")).toBe(true);
	expect(index.hasFile("src\\launch.ts")).toBe(true);
	expect(index.hasFile("README.md")).toBe(false);
});

test.skipIf(!Bun.which("graphify"))("the installed graphify still names nodes the way the fixture does", async () => {
	const dir = await tempDir();
	await fs.cp(FIXTURE_PROJECT, dir, { recursive: true });
	const built = Bun.spawnSync(["graphify", "update", "."], { cwd: dir });
	expect(built.exitCode).toBe(0);
	const fresh = JSON.parse(await fs.readFile(path.join(dir, "graphify-out", "graph.json"), "utf8"));
	const labels = (raw: any) =>
		raw.nodes.map((node: any) => `${node.label} ${node.source_file} ${node.source_location}`).sort();
	expect(labels(fresh)).toEqual(labels(await fixtureRaw()));
});

test("defs finds a symbol by exact name, by another case, and narrowed by its owner", async () => {
	const index = await fixtureIndex();
	expect(index.defs("openPane")).toEqual([
		{ name: "openPane", label: "openPane()", file: "src/launch.ts", line: 20, kind: "symbol", uses: 4 },
	]);
	expect(index.defs("OPENPANE")[0]?.line).toBe(20);
	expect(index.defs("openPane()")[0]?.line).toBe(20);
	expect(index.defs("PaneHost.resizePane")[0]).toMatchObject({ label: ".resizePane()", line: 8 });
	expect(index.defs("nothingLikeThis")).toEqual([]);
	// Headings are not definitions.
	expect(index.defs("Pane sizing")).toEqual([]);
});

test("similar recovers a name from another spelling of it", async () => {
	const index = await fixtureIndex();
	const first = (guess: string) => index.similar([guess], 5)[0]?.name;
	expect(first("open_pane")).toBe("openPane");
	expect(first("paneOpen")).toBe("openPane");
	expect(first("openpane")).toBe("openPane");
	expect(first("opnPane")).toBe("openPane");
	expect(first("OPEN_PANES")).toBe("openPane");
	expect(first("resizingPane")).toBe("resizePane");
	expect(first("default_setting")).toBe("DEFAULT_SETTINGS");
	expect(first("wt_argv")).toBe("wtArgv");
});

test("similar ranks code before tests and headings, lists a place once, and honours the limit", async () => {
	const index = await fixtureIndex();
	const hits = index.similar(["pane"], 10);
	expect(hits.length).toBeGreaterThan(3);
	const at = (name: string) => hits.findIndex(hit => hit.name === name);
	expect(at("openPane")).toBe(0);
	expect(at("Pane sizing")).toBeGreaterThan(at("closePane"));
	expect(at("checkOpenPane")).toBeGreaterThan(at("closePane"));
	expect(new Set(hits.map(hit => `${hit.name} ${hit.file}`)).size).toBe(hits.length);
	expect(index.similar(["pane"], 2)).toHaveLength(2);
	expect(index.similar(["zzzqqq"], 5)).toEqual([]);
	expect(index.similar([], 5)).toEqual([]);
});

test("a file's node is a file hit whatever part of its path graphify used as the label", async () => {
	const index = await fixtureIndex();
	const files = index.similar(["launch"], 10).filter(hit => hit.kind === "file");
	expect(files.map(hit => hit.file)).toEqual(["src/launch.ts", "tests/launch.ts"]);
	expect(files[0]).toMatchObject({ name: "launch.ts", label: "src/launch.ts" });
	expect(index.similar(["settings"], 10).some(hit => hit.kind === "file" && hit.file === "src/settings.ts")).toBe(
		true,
	);
});

test("formatHit prints a place the model can open", async () => {
	const index = await fixtureIndex();
	expect(formatHit(index.defs("openPane")[0]!)).toBe("src/launch.ts:20 openPane() (4 uses)");
	expect(formatHit(index.defs("closePane")[0]!)).toBe("src/launch.ts:12 .closePane()");
	expect(
		formatHit({ name: "launch.ts", label: "src/launch.ts", file: "src/launch.ts", line: 1, kind: "file", uses: 3 }),
	).toBe("src/launch.ts");
	expect(bareName(".resizePane()")).toBe("resizePane");
});

test("an index over something that is not a graph is empty, not an error", () => {
	for (const raw of [
		null,
		42,
		[],
		{},
		{ nodes: "x", links: 3 },
		{ nodes: [null, { id: 1 }, { id: "a", label: 2 }] },
	]) {
		const index = new GraphIndex(raw);
		expect(index.similar(["anything"])).toEqual([]);
		expect(index.defs("anything")).toEqual([]);
	}
});

test("findGraphRoot walks up to the graph and stops at the repository root", async () => {
	const root = await tempProject({ graph: true });
	const deep = path.join(root, "src", "pane");
	await fs.mkdir(deep, { recursive: true });
	expect(await findGraphRoot(deep)).toBe(root);
	expect(await findGraphRoot(root)).toBe(root);

	const bare = await tempProject();
	await fs.mkdir(path.join(bare, "src"));
	expect(await findGraphRoot(path.join(bare, "src"))).toBeNull();
	expect(await findProjectRoot(path.join(bare, "src"))).toBe(bare);
});

test("a nested repository does not use its parent's graph", async () => {
	const outer = await tempProject({ graph: true });
	const inner = path.join(outer, "vendor", "lib");
	await fs.mkdir(path.join(inner, ".git"), { recursive: true });
	expect(await findGraphRoot(inner)).toBeNull();
	expect(await findProjectRoot(inner)).toBe(inner);
});

test("GraphCache loads once, reloads a rewritten graph, and keeps the last good index over a broken file", async () => {
	const root = await tempProject({ graph: true });
	const cache = new GraphCache();
	expect(cache.peek(root)).toBeNull();
	const first = await cache.get(root);
	expect(first?.index.stats.nodes).toBe(19);
	expect(await cache.get(root)).toBe(first!);
	expect(cache.peek(root)).toBe(first!);

	const raw = await fixtureRaw();
	raw.nodes.push({
		id: "extra",
		label: "extraThing()",
		file_type: "code",
		source_file: "src/extra.ts",
		source_location: "L3",
	});
	await writeGraph(root, raw);
	const second = await cache.get(root);
	expect(second).not.toBe(first!);
	expect(second?.index.defs("extraThing")).toHaveLength(1);

	await fs.writeFile(path.join(root, "graphify-out", "graph.json"), '{"nodes": [');
	expect(await cache.get(root)).toBe(second!);

	await fs.rm(path.join(root, "graphify-out"), { recursive: true });
	expect(await cache.get(root)).toBeNull();
	expect(cache.peek(root)).toBeNull();
});

test("GraphCache shares one load between concurrent callers", async () => {
	const root = await tempProject({ graph: true });
	const cache = new GraphCache();
	const [a, b] = await Promise.all([cache.get(root), cache.get(root)]);
	expect(a).toBe(b!);
	expect(await new GraphCache().get(await tempProject())).toBeNull();
});
