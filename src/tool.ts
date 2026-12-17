/**
 * The `code_graph` tool: one tool, one `op` per graphify lookup. The lookups themselves are graphify's (`graphify
 * def`, `callers`, `query`, ...); this module maps arguments, runs the CLI at the graph root and shapes the answer.
 */
import * as path from "node:path";
import { cleanOutput, EXIT_AMBIGUOUS, EXIT_NOT_FOUND, INSTALL_HINT, type Run } from "./cli";
import { formatHit, type GraphIndex } from "./graph";
import { TOOL_NAME } from "./guard";

export const OPS = [
	"query",
	"def",
	"callers",
	"callees",
	"importers",
	"tests",
	"outline",
	"explain",
	"affected",
	"path",
	"hubs",
] as const;
export type Op = (typeof OPS)[number];

export interface ToolParams {
	op: Op;
	target?: string;
	to?: string;
	depth?: number;
	budget?: number;
}

export const TOOL_LABEL = "Code graph";

export const TOOL_DESCRIPTION = [
	"Query this project's code graph (graphify): where a symbol is defined, its callers and callees, a file's symbols",
	"and importers, covering tests, what a change affects, and how parts relate. Answers are a few `file:line` lines.",
	"Prefer it to grep, glob and read for locating code and structure; keep grep for exact text. When a search finds",
	'nothing, ask here with op "query".',
].join(" ");

export const OP_HELP = [
	"query: question or keywords in target. def, callers, callees, tests, explain, affected: a symbol",
	"(Class.method or file:name to disambiguate). outline, importers: a file. path: from target to `to`.",
	"hubs: the most connected nodes.",
].join(" ");

/** Default token budget of a `query`, as graphify's own default. */
export const QUERY_BUDGET = 2_000;
/** Answers longer than this are cut, with a note saying how to narrow the question. */
export const MAX_OUTPUT_BYTES = 24_000;
export const LOOKUP_TIMEOUT_MS = 60_000;

/** The graphify argv for a tool call, or the reason the call is malformed. */
export function toolArgs(params: ToolParams): { args: string[] } | { error: string } {
	const target = params.target?.trim() ?? "";
	const depth =
		params.depth !== undefined ? ["--depth", String(Math.min(6, Math.max(1, Math.trunc(params.depth))))] : [];
	if (params.op === "hubs") return { args: ["god-nodes", "--top", String(clampTop(target))] };
	if (!target) return { error: `op "${params.op}" needs a target` };
	// graphify would read a leading "-" as one of its own options, not as the name or question.
	if (target.startsWith("-")) return { error: `the target cannot start with "-"` };
	switch (params.op) {
		case "query": {
			const budget = Math.min(20_000, Math.max(200, Math.trunc(params.budget ?? QUERY_BUDGET)));
			return { args: ["query", target, "--budget", String(budget), ...depth] };
		}
		case "path": {
			const to = params.to?.trim();
			if (!to) return { error: 'op "path" needs both target and to' };
			if (to.startsWith("-")) return { error: `"to" cannot start with "-"` };
			return { args: ["path", target, to] };
		}
		case "callers":
			return { args: ["callers", target, ...depth] };
		case "affected":
			return { args: ["affected", target, ...depth] };
		default:
			return { args: [params.op, target] };
	}
}

function clampTop(target: string): number {
	const top = Number.parseInt(target, 10);
	return Number.isFinite(top) ? Math.min(50, Math.max(1, top)) : 10;
}

export interface ToolDeps {
	run: Run;
	bin(): string;
	/** The graph root for a working directory, or null when there is no graph. */
	rootOf(cwd: string): Promise<string | null>;
	/** The in-memory index for a root, when one is loaded. */
	indexOf(root: string): GraphIndex | null;
	/** A line about the graph's freshness to append, when it lags the working tree. */
	staleNote(root: string): string | null;
}

export interface ToolAnswer {
	text: string;
	isError: boolean;
	details: { op: Op; code: number; root: string | null };
}

/** Run one lookup and shape the answer for the model. */
export async function answer(
	params: ToolParams,
	cwd: string,
	deps: ToolDeps,
	signal?: AbortSignal,
): Promise<ToolAnswer> {
	const root = await deps.rootOf(cwd);
	const details = { op: params.op, code: -1, root };
	if (!root) {
		return {
			text: "This project has no code graph yet. Ask the user to run /graphify init, and use grep and read meanwhile.",
			isError: true,
			details,
		};
	}
	// graphify runs in the graph's root and names files from there; the session may sit in a package below it.
	const nested = path.resolve(cwd) !== path.resolve(root);
	const index = deps.indexOf(root);
	let asked = params;
	if (nested && index && params.target) {
		const fromRoot = path.relative(root, path.resolve(cwd, params.target)).replaceAll("\\", "/");
		if (!index.hasFile(params.target) && index.hasFile(fromRoot)) asked = { ...params, target: fromRoot };
	}
	const mapped = toolArgs(asked);
	if ("error" in mapped) return { text: `${TOOL_NAME}: ${mapped.error}. ${OP_HELP}`, isError: true, details };
	const result = await deps.run(deps.bin(), mapped.args, { cwd: root, timeoutMs: LOOKUP_TIMEOUT_MS, signal });
	details.code = result.code;
	if (result.missing) return { text: INSTALL_HINT, isError: true, details };
	if (result.timedOut) return { text: `${TOOL_NAME}: graphify did not answer in time.`, isError: true, details };
	let text = cleanOutput(result.stdout) || cleanOutput(result.stderr);
	if (result.code === EXIT_NOT_FOUND) {
		// graphify's own advice here names its CLI; the index knows what the name could have been.
		const close = index?.similar([params.target ?? ""], 5) ?? [];
		text = `No node matches "${params.target}".`;
		if (close.length > 0)
			text += `\nClosest names in the graph:\n${close.map(hit => `  ${formatHit(hit)}`).join("\n")}`;
		else text += ' Try op "query" with a description instead of a name.';
		if (nested && close.length > 0) text += `\n[paths are relative to ${root}]`;
		return { text, isError: false, details };
	}
	if (result.code !== 0 && result.code !== EXIT_AMBIGUOUS) {
		return { text: text || `graphify exited with code ${result.code}`, isError: true, details };
	}
	if (!text) text = "(no results)";
	if (Buffer.byteLength(text) > MAX_OUTPUT_BYTES) {
		text = `${Buffer.from(text).subarray(0, MAX_OUTPUT_BYTES).toString("utf8")}\n[cut at ${MAX_OUTPUT_BYTES} bytes: narrow the question, lower depth, or ask about one symbol]`;
	}
	if (nested) text += `\n[paths are relative to ${root}]`;
	const stale = deps.staleNote(root);
	if (stale) text += `\n[graph: ${stale}; line numbers in those files may have moved]`;
	return { text, isError: false, details };
}
