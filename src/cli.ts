/**
 * Running the graphify CLI (and git) as child processes without a shell. graphify's exit codes for lookups are part of
 * its contract (`graphify --help`): 0 answered, 3 the name is ambiguous (candidates listed), 4 no node matches.
 */

export const EXIT_AMBIGUOUS = 3;
export const EXIT_NOT_FOUND = 4;

export interface RunResult {
	/** Exit code; -1 when the program could not be started or was killed. */
	code: number;
	stdout: string;
	stderr: string;
	/** The program is not installed (not on PATH, or the configured path does not exist). */
	missing: boolean;
	timedOut: boolean;
}

export interface RunOptions {
	cwd: string;
	timeoutMs?: number;
	signal?: AbortSignal;
}

export type Run = (program: string, args: string[], options: RunOptions) => Promise<RunResult>;

/** The real runner: `Bun.spawn`, stdin closed, output captured, killed on timeout or abort. */
export const run: Run = async (program, args, options) => {
	const resolved = Bun.which(program) ?? (program.includes("/") || program.includes("\\") ? program : null);
	if (!resolved)
		return { code: -1, stdout: "", stderr: `${program} is not installed`, missing: true, timedOut: false };
	let timedOut = false;
	try {
		const proc = Bun.spawn([resolved, ...args], {
			cwd: options.cwd,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			// graphify prints progress with colour when it thinks it is on a terminal.
			env: { ...process.env, NO_COLOR: "1", PYTHONUNBUFFERED: "1" },
		});
		const kill = () => proc.kill("SIGKILL");
		const timer = options.timeoutMs
			? setTimeout(() => {
					timedOut = true;
					kill();
				}, options.timeoutMs)
			: null;
		options.signal?.addEventListener("abort", kill, { once: true });
		try {
			const [stdout, stderr, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			const killed = timedOut || options.signal?.aborted === true;
			return { code: killed ? -1 : code, stdout, stderr, missing: false, timedOut };
		} finally {
			if (timer) clearTimeout(timer);
			options.signal?.removeEventListener("abort", kill);
		}
	} catch (error) {
		const missing = (error as { code?: string }).code === "ENOENT";
		return {
			code: -1,
			stdout: "",
			stderr: error instanceof Error ? error.message : String(error),
			missing,
			timedOut,
		};
	}
};

/** graphify's output without its promotional and setup tips, which mean nothing to a model or in a status line. */
export function cleanOutput(text: string): string {
	return text
		.split("\n")
		.filter(line => !/^Tip: |^Prefer a hosted version\?|^https:\/\/app\.graphify\.com\//.test(line))
		.join("\n")
		.trim();
}

/** `1651 nodes, 3886 edges, 83 communities` from an update's `Rebuilt:` line, when it printed one. */
export function rebuiltSummary(output: string): string | null {
	return /Rebuilt: (.+)$/m.exec(output)?.[1]?.trim() ?? null;
}

export const INSTALL_HINT =
	"graphify is not installed. Install it with `uv tool install graphifyy` (or `pipx install graphifyy`), then run /graphify init.";
