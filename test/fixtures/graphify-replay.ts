#!/usr/bin/env bun
/**
 * Stands in for the graphify CLI where it is not installed: answers a command with what graphify printed for it when
 * `bun scripts/fixtures.ts` recorded it in the fixture project (cli.json), and "builds" the fixture graph on `update`.
 * A command that was not recorded exits 2. Point the `bin` setting at this file to use it.
 */
import * as fs from "node:fs";
import * as path from "node:path";

interface Recording {
	args: string[];
	code: number;
	stdout: string;
	stderr: string;
}

const args = process.argv.slice(2);
const recordings: Recording[] = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "cli.json"), "utf8"));
const found = recordings.find(recording => JSON.stringify(recording.args) === JSON.stringify(args));
if (!found) {
	console.error(`graphify-replay: no recording for ${JSON.stringify(args)}`);
	process.exit(2);
}
if (args[0] === "update") {
	fs.mkdirSync("graphify-out", { recursive: true });
	fs.copyFileSync(path.join(import.meta.dir, "graph.json"), path.join("graphify-out", "graph.json"));
}
process.stdout.write(found.stdout);
process.stderr.write(found.stderr);
process.exit(found.code);
