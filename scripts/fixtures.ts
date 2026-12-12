/**
 * Rebuilds what the tests and the README pictures use in place of a live graphify: `bun scripts/fixtures.ts`.
 *
 * - `test/fixtures/graph.json`: the graph graphify builds from `test/fixtures/project`.
 * - `test/fixtures/cli.json`: graphify's answers to the commands in `COMMANDS`, run in that project.
 *   `test/fixtures/graphify-replay.ts` replays them, so the pictures can be drawn and checked where graphify is not
 *   installed.
 *
 * `--check` writes nothing and fails when the installed graphify no longer gives these answers (a test runs it where
 * graphify is installed). Needs graphify and git on PATH.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const ROOT = path.join(import.meta.dir, "..");
const FIXTURES = path.join(ROOT, "test", "fixtures");
const GRAPH = path.join(FIXTURES, "graph.json");
const CLI = path.join(FIXTURES, "cli.json");

/** In this order: the graph is built outside git (so it names no commit), then the project becomes a repository. */
export const COMMANDS: string[][] = [
	["--version"],
	["update", "."],
	["hook", "status"],
	["def", "openPane"],
	["callers", "openPane"],
	["query", "what opens the pane", "--budget", "2000"],
];

export interface Recording {
	args: string[];
	code: number;
	stdout: string;
	stderr: string;
}

function record(): { graph: string; recordings: Recording[] } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-graphify-fixtures-"));
	try {
		fs.cpSync(path.join(FIXTURES, "project"), dir, { recursive: true });
		const env = { ...process.env, NO_COLOR: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
		const recordings: Recording[] = [];
		for (const args of COMMANDS) {
			if (args[0] === "hook") {
				for (const git of [
					["init", "-q", "-b", "main"],
					["add", "."],
					["-c", "user.name=fixture", "-c", "user.email=fixture@localhost", "commit", "-q", "-m", "fixture"],
				]) {
					Bun.spawnSync(["git", ...git], { cwd: dir, env });
				}
			}
			const run = Bun.spawnSync(["graphify", ...args], { cwd: dir, env });
			recordings.push({
				args,
				code: run.exitCode ?? -1,
				// The project's own path is the only thing in graphify's output that differs between machines.
				stdout: run.stdout.toString().replaceAll(dir, "."),
				stderr: run.stderr.toString().replaceAll(dir, "."),
			});
		}
		return { graph: fs.readFileSync(path.join(dir, "graphify-out", "graph.json"), "utf8"), recordings };
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

/** What a graph says, without what graphify is free to reorder: each node's label and place. */
function nodes(graph: string): string[] {
	return (JSON.parse(graph).nodes as { label: string; source_file?: string; source_location?: string }[])
		.map(node => `${node.label} ${node.source_file} ${node.source_location}`)
		.sort();
}

if (import.meta.main) {
	if (!Bun.which("graphify") || !Bun.which("git")) {
		console.error("fixtures: graphify and git must be on PATH (uv tool install graphifyy)");
		process.exit(2);
	}
	const { graph, recordings } = record();
	const cli = `${JSON.stringify(recordings, null, "\t")}\n`;
	if (process.argv.includes("--check")) {
		const stale: string[] = [];
		if (JSON.stringify(nodes(graph)) !== JSON.stringify(nodes(fs.readFileSync(GRAPH, "utf8")))) {
			stale.push("test/fixtures/graph.json");
		}
		if (!fs.existsSync(CLI) || fs.readFileSync(CLI, "utf8") !== cli) stale.push("test/fixtures/cli.json");
		if (stale.length > 0) {
			console.error(
				`fixtures: the installed graphify answers differently (run \`bun scripts/fixtures.ts\`): ${stale.join(", ")}`,
			);
			process.exit(1);
		}
		console.error("fixtures: up to date");
	} else {
		fs.writeFileSync(GRAPH, graph);
		fs.writeFileSync(CLI, cli);
		console.error(
			`fixtures: wrote test/fixtures/graph.json and ${recordings.length} recordings to test/fixtures/cli.json`,
		);
	}
}
