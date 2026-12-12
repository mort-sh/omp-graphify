/**
 * What the extension does around omp's own lookups (`grep`, `glob`, `read`, and `grep`/`rg`/`find` run through
 * `bash`). Pure policy, no I/O: the glue hands it tool calls and results, and applies what it decides.
 *
 * The decisions follow the measurements in docs/findings.md:
 *
 * - A lookup that finds nothing gets the graph's closest names appended to its result at once. Nine wrong guesses in
 *   ten are a real name in another spelling, which the index resolves in a few milliseconds.
 * - A lookup that finds something is left alone, apart from one hint per session that the graph answers a symbol
 *   lookup in a fraction of the bytes: omp's `grep` already shows the defining line.
 * - `threshold` misses in a row mean the name is not the problem. The model is told once to describe what it wants
 *   to `code_graph` instead; in `strict` mode further searches are refused until it has.
 */
import { formatHit, type GraphHit, type GraphIndex } from "./graph";
import { isGraphifyCommand, pathTerms, patternTerms, shellSearch, soleIdentifier } from "./terms";

export const MODES = ["off", "assist", "strict"] as const;
export type Mode = (typeof MODES)[number];

/** The tool this extension registers; a call to it counts as consulting the graph. */
export const TOOL_NAME = "code_graph";

export interface Lookup {
	/** `text`: file contents; `name`: file names; `read`: one file by path. */
	kind: "text" | "name" | "read";
	terms: string[];
	/** The pattern when it is one bare identifier, which the graph can answer exactly. */
	exact: string | null;
	/** An empty result does not mean nothing was found (a quiet flag, output sent elsewhere, a `find` action). */
	quiet?: boolean;
	/** The search was confined to one file, so finding nothing is an answer about that file, not a wrong name. */
	scoped?: boolean;
}

export type Outcome = "hit" | "miss" | "cut" | "other";

export interface ToolOutcome {
	content: readonly { type: string; text?: string }[];
	details: unknown;
	isError: boolean;
}

function text(content: ToolOutcome["content"]): string {
	return content.map(part => (part.type === "text" && typeof part.text === "string" ? part.text : "")).join("\n");
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** omp read selectors after a path: `:50`, `:50-80`, `:raw`. */
function withoutSelector(target: string): string {
	return target.replace(/(?::[^:\\/]+)+$/, "");
}

/** The lookup a tool call performs, or null when it is not one (or is a URL or another non-file target). */
export function lookupOf(toolName: string, input: Record<string, unknown>): Lookup | null {
	if (toolName === "grep" && typeof input.pattern === "string") {
		const scoped = typeof input.path === "string" && /\.[A-Za-z0-9]+$/.test(input.path) && !/[*?{]/.test(input.path);
		return { kind: "text", terms: patternTerms(input.pattern), exact: soleIdentifier(input.pattern), scoped };
	}
	if (toolName === "glob") {
		// omp's glob takes the pattern in `path`; models also send `pattern`.
		const target = [input.pattern, input.path].filter(value => typeof value === "string").join("/");
		if (!target || target.includes("://")) return null;
		return { kind: "name", terms: pathTerms(target), exact: null };
	}
	if (toolName === "read" && typeof input.path === "string") {
		if (input.path.includes("://")) return null;
		const segments = withoutSelector(input.path)
			.split(/[\\/]+/)
			.filter(Boolean);
		return { kind: "read", terms: pathTerms(segments.slice(-2).join("/")), exact: null };
	}
	if (toolName === "bash" && typeof input.command === "string") {
		const search = shellSearch(input.command);
		return search ? { kind: search.kind, terms: search.terms, exact: null, quiet: search.quiet } : null;
	}
	return null;
}

/** Whether a tool call consults the graph: the extension's tool, or the graphify CLI run through `bash`. */
export function consultsGraph(toolName: string, input: Record<string, unknown>): boolean {
	if (toolName === TOOL_NAME) return true;
	return toolName === "bash" && typeof input.command === "string" && isGraphifyCommand(input.command);
}

const NOT_FOUND = /not found|no such file|does not exist|ENOENT/i;

/**
 * How a lookup ended. `cut` is a hit whose list omp truncated; `other` says nothing about the name: a failure, a
 * search that ran out of time, a page past the end of the results, or a command whose output went elsewhere.
 */
export function outcomeOf(toolName: string, result: ToolOutcome, lookup?: Lookup | null): Outcome {
	const details = record(result.details);
	const body = text(result.content);
	if (details.timedOut) return "other";
	if (toolName === "grep") {
		if (result.isError) return NOT_FOUND.test(body) ? "miss" : "other";
		if (/^No more results\b/.test(body)) return "other";
		if (details.matchCount === 0 || /^No matches\b/.test(body)) return "miss";
		return details.truncated || details.fileLimitReached || details.perFileLimitReached ? "cut" : "hit";
	}
	if (toolName === "glob") {
		if (result.isError) return NOT_FOUND.test(body) ? "miss" : "other";
		return details.fileCount === 0 || /^No files found\b/.test(body) ? "miss" : "hit";
	}
	if (toolName === "read") {
		if (!result.isError) return "hit";
		return NOT_FOUND.test(body) ? "miss" : "other";
	}
	if (toolName === "bash") {
		// grep and rg exit 1 with no output when nothing matches; find, and a search piped into `head`, exit 0
		// (omp leaves `exitCode` out then). Exit 2 is a usage error.
		if (/^\(no output/.test(body.trim())) {
			if (lookup?.quiet) return "other";
			return details.exitCode === undefined || details.exitCode === 1 ? "miss" : "other";
		}
		return result.isError ? "other" : "hit";
	}
	return "other";
}

export interface GuardOptions {
	mode: Mode;
	/** Misses in a row before the model is told to stop guessing (and, in strict mode, before searches are refused). */
	threshold: number;
}

/** What the glue knows about one lookup's surroundings. */
export interface Situation {
	/** Size of the result, for the one hint about long hit lists. */
	bytes?: number;
	/** Files edited since the graph was built, relative to its root: what the graph says about them may be gone. */
	edited?: ReadonlySet<string>;
	/** A graph path as the session should read it (the graph's root is not always the session's directory). */
	place?(file: string): string;
	/** Whether this session can call the tool. A subagent without it is not sent to it, and never locked out. */
	canConsult?: boolean;
}

export interface Advice {
	/** Graph-derived data to append to the tool result: the closest names, or where a symbol is defined. */
	note?: string;
	/** An instruction for the model, delivered outside the tool result. */
	directive?: string;
}

interface Streak {
	misses: number;
	terms: string[];
	escalated: boolean;
	locked: boolean;
	taught: boolean;
}

const SUGGESTIONS = 5;
/** A hit list at least this long is worth one hint that the graph answers symbol lookups in far less. */
export const TEACH_BYTES = 2_000;

export class Guard {
	private readonly streaks = new Map<string, Streak>();

	constructor(private readonly options: () => GuardOptions) {}

	private streak(session: string): Streak {
		let streak = this.streaks.get(session);
		if (!streak) {
			streak = { misses: 0, terms: [], escalated: false, locked: false, taught: false };
			this.streaks.set(session, streak);
		}
		return streak;
	}

	/** Consecutive misses in this session, for status displays. */
	misses(session: string): number {
		return this.streaks.get(session)?.misses ?? 0;
	}

	/** Before a lookup runs: the reason to refuse it, when strict mode has paused searching. Reads always run. */
	before(session: string, lookup: Lookup | null): string | undefined {
		if (!lookup || lookup.kind === "read" || this.options().mode !== "strict") return undefined;
		const streak = this.streaks.get(session);
		if (!streak?.locked) return undefined;
		return (
			`graphify: ${streak.misses} lookups in a row found nothing, so searches are paused. ` +
			`Call the \`${TOOL_NAME}\` tool first (op "query" with a plain description of what you are looking for, ` +
			`or "def"/"explain" with a name); searching works again after that.`
		);
	}

	/** After a lookup: what to add to its result and what to tell the model. */
	after(
		session: string,
		lookup: Lookup | null,
		outcome: Outcome,
		index: GraphIndex | null,
		situation: Situation = {},
	): Advice | undefined {
		const { mode, threshold } = this.options();
		if (!lookup || mode === "off" || !index) return undefined;
		const { bytes: resultBytes = 0, edited, place = file => file, canConsult = true } = situation;
		const streak = this.streak(session);
		if (outcome === "hit" || outcome === "cut") {
			// A read that works is not evidence the search found its topic.
			if (lookup.kind !== "read") this.clear(streak);
			if (lookup.kind !== "text" || !lookup.exact || streak.taught || resultBytes < TEACH_BYTES) return undefined;
			if (!canConsult) return undefined;
			const defs = index.defs(lookup.exact).filter(def => !edited?.has(def.file));
			if (defs.length === 0) return undefined;
			streak.taught = true;
			return {
				directive:
					`graphify: that search returned ${formatBytes(resultBytes)} for one symbol. This project has a code graph: ` +
					`\`${TOOL_NAME}\` with op "def", "callers" or "callees" and target "${lookup.exact}" answers the same ` +
					`question in a few lines (${defs.length === 1 ? `it is defined at ${place(defs[0]!.file)}:${defs[0]!.line}` : `${defs.length} definitions`}). ` +
					"Use grep when you need every textual occurrence.",
			};
		}
		if (outcome !== "miss") return undefined;

		const all = suggest(index, lookup);
		// The graph is rebuilt after the turn: what it says about a file edited in this one may be what was removed.
		const hits = all.filter(hit => !edited?.has(hit.file));
		const advice: Advice = {};
		if (hits.length > 0) {
			advice.note =
				`[graphify] Nothing matched, but the code graph has ${hits.length === 1 ? "a close name" : "close names"}:\n` +
				hits.map(hit => `  ${formatHit({ ...hit, file: place(hit.file) })}`).join("\n");
		}
		// Only a search of the tree for something nameable counts as a wrong guess. Not a file that is not there,
		// not one file searched for a string, and not a name the graph only knows from a file edited since.
		const guess = lookup.kind !== "read" && !lookup.scoped && lookup.terms.length > 0 && hits.length === all.length;
		if (!guess) return advice.note ? advice : undefined;
		streak.misses++;
		for (const term of lookup.terms) if (!streak.terms.includes(term)) streak.terms.push(term);
		if (streak.misses >= threshold && !streak.escalated && canConsult) {
			streak.escalated = true;
			streak.locked = mode === "strict";
			const about = streak.terms.length > 0 ? ` (${streak.terms.slice(0, 8).join(", ")})` : "";
			advice.directive =
				`graphify: ${streak.misses} lookups in a row found nothing${about}. The names are probably wrong, so stop ` +
				`guessing: call the \`${TOOL_NAME}\` tool with op "query" and a plain description of what you are looking ` +
				"for. It searches this project's code graph by name, structure and relations." +
				(streak.locked ? " Text and file searches are refused until you have." : "");
		}
		return advice.note || advice.directive ? advice : undefined;
	}

	/** The model consulted the graph: the streak is over and searching is open again. */
	consulted(session: string) {
		const streak = this.streaks.get(session);
		if (streak) this.clear(streak);
	}

	/** A new user prompt starts a new line of inquiry. */
	newPrompt(session: string) {
		this.consulted(session);
	}

	drop(session: string) {
		this.streaks.delete(session);
	}

	private clear(streak: Streak) {
		streak.misses = 0;
		streak.terms = [];
		streak.escalated = false;
		streak.locked = false;
	}
}

/** The graph's closest names for a lookup: files first when a file was looked for. */
function suggest(index: GraphIndex, lookup: Lookup): GraphHit[] {
	if (lookup.terms.length === 0) return [];
	const hits = index.similar(lookup.terms, lookup.kind === "text" ? SUGGESTIONS : SUGGESTIONS * 3);
	if (lookup.kind === "text") return hits;
	const files = hits.filter(hit => hit.kind === "file");
	const seen = new Set(files.map(hit => hit.file));
	// A symbol's file is a place to look when no file is named like the query.
	for (const hit of hits) {
		if (files.length >= SUGGESTIONS) break;
		if (hit.kind === "symbol" && !seen.has(hit.file)) {
			seen.add(hit.file);
			files.push(hit);
		}
	}
	return files.slice(0, SUGGESTIONS);
}

function formatBytes(bytes: number): string {
	return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} bytes`;
}
