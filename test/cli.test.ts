import { expect, test } from "bun:test";
import * as os from "node:os";
import { cleanOutput, rebuiltSummary, run } from "../src/cli";

const cwd = os.tmpdir();

test("run captures output and the exit code of a real process", async () => {
	const result = await run(process.execPath, ["-e", "console.log('out'); console.error('err'); process.exit(3)"], {
		cwd,
	});
	expect(result).toMatchObject({ code: 3, missing: false, timedOut: false });
	expect(result.stdout.trim()).toBe("out");
	expect(result.stderr.trim()).toBe("err");
});

test("run turns colour off for the child", async () => {
	const result = await run(process.execPath, ["-e", "console.log(process.env.NO_COLOR)"], { cwd });
	expect(result.stdout.trim()).toBe("1");
});

test("run reports a program that is not installed", async () => {
	for (const program of ["omp-graphify-no-such-program", "/nonexistent/dir/graphify"]) {
		const result = await run(program, ["--version"], { cwd });
		expect(result).toMatchObject({ code: -1, missing: true, stdout: "" });
	}
});

test("run kills a process that outlives its timeout or is aborted", async () => {
	const slow = ["-e", "setTimeout(() => {}, 30000)"];
	const timed = await run(process.execPath, slow, { cwd, timeoutMs: 100 });
	expect(timed).toMatchObject({ code: -1, timedOut: true, missing: false });

	const abort = new AbortController();
	setTimeout(() => abort.abort(), 100);
	const aborted = await run(process.execPath, slow, { cwd, signal: abort.signal });
	expect(aborted).toMatchObject({ code: -1, timedOut: false });
});

test("cleanOutput drops graphify's tips and advertising", () => {
	expect(
		cleanOutput(
			"\nCode graph updated.\nTip: set GEMINI_API_KEY or GOOGLE_API_KEY to use Gemini.\nPrefer a hosted version? Try\nhttps://app.graphify.com/x\n",
		),
	).toBe("Code graph updated.");
});

test("rebuiltSummary reads the counts of an update", () => {
	expect(
		rebuiltSummary(
			"[graphify watch] Rebuilt: 19 nodes, 33 edges, 5 communities\n[graphify watch] graph.json updated",
		),
	).toBe("19 nodes, 33 edges, 5 communities");
	expect(rebuiltSummary("nothing to do")).toBeNull();
});
