/**
 * Keeping the graph current. `graphify update` re-extracts changed code without a model; it takes under a second on
 * a small repository and half a minute on a large one (docs/findings.md), so it always runs in the background, one
 * at a time per graph, and automatic runs wait ten times as long as the last one took.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { cleanOutput, type Run, rebuiltSummary } from "./cli";
import type { LoadedGraph } from "./graph";

/** An automatic update never starts sooner than this after the last one ended. */
export const MIN_GAP_MS = 5_000;
/** Automatic updates leave this many times the last run's duration between runs. */
export const GAP_FACTOR = 10;
export const UPDATE_TIMEOUT_MS = 30 * 60_000;

export interface UpdateResult {
	ok: boolean;
	/** `1651 nodes, 3886 edges, 83 communities`, or the reason it failed. */
	summary: string;
	ms: number;
	missing: boolean;
}

interface RootState {
	running: Promise<UpdateResult> | null;
	lastMs: number | null;
	lastEnd: number | null;
	lastError: string | null;
	/** Files this process edited since the last update started, relative to the root. */
	dirty: Set<string>;
	/** A stale graph was seen (HEAD moved, or files changed outside this process). */
	stale: string | null;
}

export interface UpdaterDeps {
	run: Run;
	bin(): string;
	now(): number;
	/** Called when an update starts and when it ends. */
	onChange?(root: string): void;
}

export class Updater {
	private readonly roots = new Map<string, RootState>();

	constructor(private readonly deps: UpdaterDeps) {}

	private state(root: string): RootState {
		let state = this.roots.get(root);
		if (!state) {
			state = { running: null, lastMs: null, lastEnd: null, lastError: null, dirty: new Set(), stale: null };
			this.roots.set(root, state);
		}
		return state;
	}

	running(root: string): boolean {
		return this.roots.get(root)?.running != null;
	}

	lastError(root: string): string | null {
		return this.roots.get(root)?.lastError ?? null;
	}

	lastMs(root: string): number | null {
		return this.roots.get(root)?.lastMs ?? null;
	}

	/** Files edited through omp since the graph was last rebuilt. */
	dirty(root: string): readonly string[] {
		return [...(this.roots.get(root)?.dirty ?? [])];
	}

	/** Record an edit made through omp; `file` may be absolute or relative to `cwd`. Files outside the root are ignored. */
	markDirty(root: string, file: string, cwd: string) {
		const relative = path.relative(root, path.resolve(cwd, file));
		if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return;
		const normal = relative.replaceAll("\\", "/");
		if (normal.startsWith("graphify-out/") || normal.startsWith(".git/")) return;
		this.state(root).dirty.add(normal);
	}

	markStale(root: string, reason: string | null) {
		this.state(root).stale = reason;
	}

	staleReason(root: string): string | null {
		const state = this.roots.get(root);
		if (!state) return null;
		if (state.dirty.size > 0) {
			return `${state.dirty.size} ${state.dirty.size === 1 ? "file" : "files"} edited since the last update`;
		}
		return state.stale;
	}

	/** Whether an automatic update should start now: something changed, none is running, and the gap has passed. */
	due(root: string): boolean {
		const state = this.roots.get(root);
		if (!state || state.running || (state.dirty.size === 0 && !state.stale)) return false;
		if (state.lastEnd === null) return true;
		const gap = Math.max(MIN_GAP_MS, GAP_FACTOR * (state.lastMs ?? 0));
		return this.deps.now() - state.lastEnd >= gap;
	}

	/** Rebuild the graph at `root`. A call while an update runs joins that update. */
	update(root: string, options: { force?: boolean } = {}): Promise<UpdateResult> {
		const state = this.state(root);
		if (state.running) return state.running;
		const started = this.deps.now();
		// Edits that land while the update runs may be missed by it: keep them for the next one.
		const covered = new Set(state.dirty);
		const args = ["update", ".", ...(options.force ? ["--force"] : [])];
		const work = (async (): Promise<UpdateResult> => {
			const result = await this.deps.run(this.deps.bin(), args, { cwd: root, timeoutMs: UPDATE_TIMEOUT_MS });
			const ms = this.deps.now() - started;
			const output = cleanOutput(`${result.stdout}\n${result.stderr}`);
			const ok = result.code === 0;
			state.running = null;
			state.lastMs = ms;
			state.lastEnd = this.deps.now();
			if (ok) {
				for (const file of covered) state.dirty.delete(file);
				state.stale = null;
				state.lastError = null;
			} else {
				state.lastError = result.missing
					? "graphify is not installed"
					: result.timedOut
						? "graphify update timed out"
						: lastLine(output) || `graphify update exited with code ${result.code}`;
			}
			const summary = ok ? (rebuiltSummary(output) ?? "graph is up to date") : (state.lastError ?? "failed");
			this.deps.onChange?.(root);
			return { ok, summary, ms, missing: result.missing };
		})();
		state.running = work;
		this.deps.onChange?.(root);
		return work;
	}
}

function lastLine(text: string): string {
	return text.trim().split("\n").at(-1)?.trim() ?? "";
}

/**
 * Why a graph no longer matches the working tree, or null: HEAD is not the commit it was built at, or files git
 * reports as changed are newer than the graph. Edits made through omp are tracked by the updater itself.
 */
export async function staleness(graph: LoadedGraph, run: Run): Promise<string | null> {
	const head = await run("git", ["rev-parse", "HEAD"], { cwd: graph.root, timeoutMs: 5_000 });
	if (head.code !== 0) return null;
	const commit = head.stdout.trim();
	const built = graph.index.stats.builtAtCommit;
	if (built && commit && built !== commit) return `built at ${built.slice(0, 7)}, HEAD is ${commit.slice(0, 7)}`;
	const status = await run("git", ["status", "--porcelain", "-z", "--untracked-files=normal"], {
		cwd: graph.root,
		timeoutMs: 10_000,
	});
	if (status.code !== 0) return null;
	let newer = 0;
	const entries = status.stdout.split("\0");
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		const file = entry.slice(3);
		// A rename or copy is followed by the path it came from, which carries no status of its own.
		if (entry[0] === "R" || entry[0] === "C") i++;
		if (!file || file.startsWith("graphify-out/")) continue;
		try {
			if ((await fs.stat(path.join(graph.root, file))).mtimeMs > graph.mtimeMs) newer++;
		} catch {
			// Deleted since the graph was built.
			newer++;
		}
	}
	return newer > 0 ? `${newer} changed ${newer === 1 ? "file is" : "files are"} newer than the graph` : null;
}
