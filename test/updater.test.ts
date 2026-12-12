import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { run as realRun } from "../src/cli";
import { GraphCache } from "../src/graph";
import { GAP_FACTOR, MIN_GAP_MS, staleness, Updater } from "../src/updater";
import { cleanup, fakeRun, fixtureRaw, missing, ok, type Reply, tempProject, writeGraph } from "./helpers";

afterEach(cleanup);

const REBUILT = "[graphify watch] Rebuilt: 19 nodes, 33 edges, 5 communities\nTip: set GEMINI_API_KEY";

function rig(reply: Reply = () => ok(REBUILT)) {
	const fake = fakeRun(reply);
	const clock = { now: 1_000 };
	const changes: string[] = [];
	const updater = new Updater({
		run: fake.run,
		bin: () => "graphify",
		now: () => clock.now,
		onChange: root => void changes.push(root),
	});
	return { ...fake, clock, changes, updater };
}

test("update runs `graphify update .` at the root and reports the counts", async () => {
	const r = rig();
	const result = await r.updater.update("/repo");
	expect(r.calls).toEqual([{ program: "graphify", args: ["update", "."], cwd: "/repo" }]);
	expect(result).toEqual({ ok: true, summary: "19 nodes, 33 edges, 5 communities", ms: 0, missing: false });
	expect(r.changes).toEqual(["/repo", "/repo"]);
	await r.updater.update("/repo", { force: true });
	expect(r.calls[1]?.args).toEqual(["update", ".", "--force"]);
});

test("a second update while one runs joins it", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const r = rig(async () => {
		await gate;
		return ok(REBUILT);
	});
	const first = r.updater.update("/repo");
	const second = r.updater.update("/repo");
	expect(second).toBe(first);
	expect(r.updater.running("/repo")).toBe(true);
	release();
	await first;
	expect(r.updater.running("/repo")).toBe(false);
	expect(r.calls).toHaveLength(1);
});

test("edits are tracked relative to the root; the graph, .git and other trees are not", () => {
	const r = rig();
	const root = path.resolve("/repo");
	r.updater.markDirty(root, "src/a.ts", root);
	r.updater.markDirty(root, path.join(root, "src", "a.ts"), "/elsewhere");
	r.updater.markDirty(root, "b.ts", path.join(root, "src"));
	r.updater.markDirty(root, "graphify-out/graph.json", root);
	r.updater.markDirty(root, ".git/config", root);
	r.updater.markDirty(root, "../other/c.ts", root);
	expect(r.updater.dirty(root)).toEqual(["src/a.ts", "src/b.ts"]);
	expect(r.updater.staleReason(root)).toBe("2 files edited since the last update");
});

test("a successful update clears what it covered and keeps edits that landed while it ran", async () => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	const r = rig(async () => {
		await gate;
		return ok(REBUILT);
	});
	r.updater.markDirty("/repo", "a.ts", "/repo");
	r.updater.markStale("/repo", "built at 1234567, HEAD is 89abcde");
	const running = r.updater.update("/repo");
	r.updater.markDirty("/repo", "late.ts", "/repo");
	release();
	await running;
	expect(r.updater.dirty("/repo")).toEqual(["late.ts"]);
	expect(r.updater.staleReason("/repo")).toBe("1 file edited since the last update");
});

test("automatic updates wait ten times the last run, and at least five seconds", async () => {
	const r = rig(() => {
		r.clock.now += 2_000;
		return ok(REBUILT);
	});
	expect(r.updater.due("/repo")).toBe(false);
	r.updater.markDirty("/repo", "a.ts", "/repo");
	expect(r.updater.due("/repo")).toBe(true);
	await r.updater.update("/repo");
	expect(r.updater.lastMs("/repo")).toBe(2_000);
	expect(r.updater.due("/repo")).toBe(false);

	r.updater.markDirty("/repo", "b.ts", "/repo");
	r.clock.now += GAP_FACTOR * 2_000 - 1;
	expect(r.updater.due("/repo")).toBe(false);
	r.clock.now += 1;
	expect(r.updater.due("/repo")).toBe(true);

	const quick = rig();
	quick.updater.markStale("/repo", "HEAD moved");
	await quick.updater.update("/repo");
	quick.updater.markStale("/repo", "HEAD moved");
	quick.clock.now += MIN_GAP_MS - 1;
	expect(quick.updater.due("/repo")).toBe(false);
	quick.clock.now += 1;
	expect(quick.updater.due("/repo")).toBe(true);
});

test("a failed update keeps the edits and says why", async () => {
	const failing = rig(() => ({
		code: 1,
		stdout: "",
		stderr: "Traceback\nValueError: bad file",
		missing: false,
		timedOut: false,
	}));
	failing.updater.markDirty("/repo", "a.ts", "/repo");
	expect(await failing.updater.update("/repo")).toMatchObject({ ok: false, summary: "ValueError: bad file" });
	expect(failing.updater.lastError("/repo")).toBe("ValueError: bad file");
	expect(failing.updater.dirty("/repo")).toEqual(["a.ts"]);

	const absent = rig(() => missing);
	expect(await absent.updater.update("/repo")).toMatchObject({
		ok: false,
		missing: true,
		summary: "graphify is not installed",
	});

	const slow = rig(() => ({ code: -1, stdout: "", stderr: "", missing: false, timedOut: true }));
	expect((await slow.updater.update("/repo")).summary).toBe("graphify update timed out");

	const silent = rig(() => ok("", 2));
	expect((await silent.updater.update("/repo")).summary).toBe("graphify update exited with code 2");
});

test("an update that succeeds clears the last error", async () => {
	let fail = true;
	const r = rig(() => (fail ? ok("boom", 1) : ok(REBUILT)));
	await r.updater.update("/repo");
	expect(r.updater.lastError("/repo")).toBe("boom");
	fail = false;
	await r.updater.update("/repo");
	expect(r.updater.lastError("/repo")).toBeNull();
});

// Real git, real files: staleness is only as good as its reading of them.
const git = (cwd: string, ...args: string[]) =>
	Bun.spawnSync(
		["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
		{ cwd },
	);

async function repoWithGraph(builtAt: (head: string) => string | undefined) {
	const root = await tempProject();
	await fs.rm(path.join(root, ".git"), { recursive: true });
	git(root, "init", "-q");
	await fs.writeFile(path.join(root, "a.ts"), "export const a = 1;\n");
	await fs.writeFile(path.join(root, ".gitignore"), "graphify-out/\n");
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "one");
	const head = git(root, "rev-parse", "HEAD").stdout.toString().trim();
	const raw = await fixtureRaw();
	raw.built_at_commit = builtAt(head);
	await writeGraph(root, raw);
	const graph = (await new GraphCache().get(root))!;
	return { root, graph, head };
}

test("staleness: a graph built at HEAD with nothing changed is current", async () => {
	const { graph, head } = await repoWithGraph(h => h);
	expect(head).toMatch(/^[0-9a-f]{40}$/);
	expect(await staleness(graph, realRun)).toBeNull();
});

test("staleness: HEAD moved since the build", async () => {
	const { graph, head } = await repoWithGraph(() => "0123456789abcdef0123456789abcdef01234567");
	expect(await staleness(graph, realRun)).toBe(`built at 0123456, HEAD is ${head.slice(0, 7)}`);
});

test("staleness: changed, new, renamed and deleted files newer than the graph", async () => {
	const { root, graph } = await repoWithGraph(h => h);
	const later = new Date(graph.mtimeMs + 60_000);
	await fs.writeFile(path.join(root, "a.ts"), "export const a = 2;\n");
	await fs.utimes(path.join(root, "a.ts"), later, later);
	expect(await staleness(graph, realRun)).toBe("1 changed file is newer than the graph");

	await fs.writeFile(path.join(root, "new file.ts"), "export const b = 1;\n");
	await fs.utimes(path.join(root, "new file.ts"), later, later);
	expect(await staleness(graph, realRun)).toBe("2 changed files are newer than the graph");

	git(root, "mv", "a.ts", "renamed.ts");
	await fs.utimes(path.join(root, "renamed.ts"), later, later);
	expect(await staleness(graph, realRun)).toBe("2 changed files are newer than the graph");

	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "two");
	await fs.rm(path.join(root, "renamed.ts"));
	// HEAD moved as well; the commit check answers first.
	expect(await staleness(graph, realRun)).toMatch(/^built at /);
});

test("staleness: files changed before the graph was built do not count, and no git means no answer", async () => {
	const { root, graph } = await repoWithGraph(() => undefined);
	const earlier = new Date(graph.mtimeMs - 60_000);
	await fs.writeFile(path.join(root, "a.ts"), "export const a = 3;\n");
	await fs.utimes(path.join(root, "a.ts"), earlier, earlier);
	expect(await staleness(graph, realRun)).toBeNull();

	const plain = await tempProject({ graph: true });
	await fs.rm(path.join(plain, ".git"), { recursive: true });
	expect(await staleness((await new GraphCache().get(plain))!, fakeRun(() => ok("", 128)).run)).toBeNull();
});
