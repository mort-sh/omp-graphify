/** Shared by the suites: the fixture graph (built by graphify from test/fixtures/project), temp projects, a scripted runner. */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Run, RunResult } from "../src/cli";
import { GRAPH_DIR, GRAPH_FILE, GraphIndex } from "../src/graph";

export const FIXTURE_GRAPH = path.join(import.meta.dir, "fixtures", "graph.json");
export const FIXTURE_PROJECT = path.join(import.meta.dir, "fixtures", "project");

export async function fixtureRaw(): Promise<any> {
	return JSON.parse(await fs.readFile(FIXTURE_GRAPH, "utf8"));
}

export async function fixtureIndex(): Promise<GraphIndex> {
	return new GraphIndex(await fixtureRaw());
}

const dirs: string[] = [];

/** A temp directory; `cleanup()` (call it from afterEach) removes every one made so far. */
export async function tempDir(prefix = "omp-graphify-"): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

export async function cleanup() {
	for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
}

/** A temp project that looks like a repository root; `graph: true` gives it the fixture graph. */
export async function tempProject(options: { graph?: boolean } = {}): Promise<string> {
	const root = await tempDir();
	await fs.mkdir(path.join(root, ".git"));
	if (options.graph) await writeGraph(root);
	return root;
}

export async function writeGraph(root: string, raw?: unknown) {
	await fs.mkdir(path.join(root, GRAPH_DIR), { recursive: true });
	const text = raw === undefined ? await fs.readFile(FIXTURE_GRAPH, "utf8") : JSON.stringify(raw);
	await fs.writeFile(path.join(root, GRAPH_DIR, GRAPH_FILE), text);
}

export interface Call {
	program: string;
	args: string[];
	cwd: string;
}

export const ok = (stdout = "", code = 0): RunResult => ({ code, stdout, stderr: "", missing: false, timedOut: false });
export const missing: RunResult = { code: -1, stdout: "", stderr: "not installed", missing: true, timedOut: false };

/**
 * A runner that records calls and answers from `reply`; a call `reply` does not answer exits 1 with no output
 * (which is what git does for `check-ignore` on a path that is not ignored).
 */
export type Reply = (call: Call) => RunResult | undefined | Promise<RunResult | undefined>;

export function fakeRun(reply: Reply): { run: Run; calls: Call[] } {
	const calls: Call[] = [];
	const run: Run = async (program, args, options) => {
		const call = { program, args, cwd: options.cwd };
		calls.push(call);
		return (await reply(call)) ?? ok("", 1);
	};
	return { run, calls };
}
