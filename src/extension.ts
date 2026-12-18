/**
 * omp-graphify: graphify's code knowledge graph inside omp.
 *
 * - `code_graph`, a tool over graphify's lookups, offered only while the project has a graph.
 * - A guard around omp's own lookups (`guard.ts`): a search that finds nothing gets the graph's closest names, and
 *   repeated misses send the model to the graph (or, in strict mode, hold searches until it goes).
 * - Background `graphify update` when a session starts on a stale graph and after turns that edited code.
 * - `/graphify` for building, updating, git hooks, the search rule, settings and direct questions.
 *
 * omp runs the factory again for every subagent session, in the same process. Their lookups are guarded and their
 * edits tracked like the main session's, against the same graph cache; only the main session owns the status line
 * and starts updates.
 */

import * as path from "node:path";
import { type ExtensionAPI, type ExtensionContext, unwrapHashlineHeaderPath } from "@oh-my-pi/pi-coding-agent";
import { type Run, run as realRun } from "./cli";
import { type App, completions, graphifyCommand, type Say, settingsModel, words } from "./commands";
import { findGraphRoot, GraphCache } from "./graph";
import { consultsGraph, Guard, lookupOf, outcomeOf, TOOL_NAME } from "./guard";
import { defaultSettingsPath, loadSettings } from "./settings";
import { openSettingsPanel } from "./settings-panel";
import { answer, OP_HELP, OPS, TOOL_DESCRIPTION, TOOL_LABEL, type ToolParams } from "./tool";
import { fileCheckedStore, staleness, Updater } from "./updater";

/** omp titles a custom message with its type, so this is what the user reads above a `/graphify` report. */
export const MESSAGE_TYPE = "graphify";
export const STATUS_KEY = "graphify";
/** Beside the settings file: when each graph was last updated successfully. */
export const STATE_FILE = "omp-graphify-state.json";
/** How long a "no graph here" answer for a directory is trusted before the disk is checked again. */
const ROOT_TTL_MS = 15_000;

/** Everything the glue needs from the outside world; tests inject fakes. */
export interface Deps {
	run: Run;
	settingsFile: string;
	now(): number;
}

export const defaultDeps = (): Deps => ({ run: realRun, settingsFile: defaultSettingsPath(), now: () => Date.now() });

const isMain = (ctx: ExtensionContext) => ctx.agent.kind === "main";
const sessionOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();

/** The files a successful edit, write or ast_edit touched. */
function editedFiles(toolName: string, input: Record<string, unknown>, details: unknown): string[] {
	const out: string[] = [];
	const add = (value: unknown) => {
		if (typeof value === "string" && value) out.push(unwrapHashlineHeaderPath(value));
	};
	const d = typeof details === "object" && details !== null ? (details as Record<string, unknown>) : {};
	add(input.path);
	if (Array.isArray(input.paths)) input.paths.forEach(add);
	add(d.path);
	if (Array.isArray(d.files)) d.files.forEach(add);
	if (Array.isArray(d.perFileResults)) for (const item of d.perFileResults) add((item as { path?: unknown })?.path);
	return toolName === "edit" || toolName === "write" || toolName === "ast_edit" ? [...new Set(out)] : [];
}

export function createExtension(deps: Deps = defaultDeps()) {
	// omp runs the factory once per session, subagents included, in one process: what follows is shared by all of
	// them, so a large graph is loaded once and an update started by one session is seen by the others.
	const settings = loadSettings(deps.settingsFile);
	const cache = new GraphCache();
	const guard = new Guard(() => ({ mode: settings.mode, threshold: settings.threshold }));
	const roots = new Map<string, { root: string | null; at: number }>();
	let statusCtx: ExtensionContext | null = null;

	const rootOf = async (cwd: string, fresh = false): Promise<string | null> => {
		const known = roots.get(cwd);
		if (known && !fresh && (known.root !== null || deps.now() - known.at < ROOT_TTL_MS)) return known.root;
		const root = await findGraphRoot(cwd);
		roots.set(cwd, { root, at: deps.now() });
		return root;
	};

	const refresh = (cwd: string) => {
		const ctx = statusCtx;
		// An update that ends after the session moved to another project is not this status line's news.
		if (!ctx?.hasUI || path.resolve(ctx.cwd) !== path.resolve(cwd)) return;
		const root = roots.get(cwd)?.root ?? null;
		const graph = root ? cache.peek(root) : null;
		if (!root || !graph) return ctx.ui.setStatus(STATUS_KEY, undefined);
		const nodes = Intl.NumberFormat("en", { notation: "compact" }).format(graph.index.stats.nodes);
		const state = updater.running(root) ? "updating" : updater.staleReason(root) ? "stale" : null;
		ctx.ui.setStatus(STATUS_KEY, `graph ${nodes}${state ? ` (${state})` : ""}`);
	};

	const updater = new Updater({
		run: deps.run,
		bin: () => settings.bin,
		now: deps.now,
		checked: fileCheckedStore(path.join(path.dirname(deps.settingsFile), STATE_FILE)),
		onChange: root => {
			for (const [cwd, known] of roots) if (known.root === root) refresh(cwd);
		},
	});

	return function graphifyExtension(pi: ExtensionAPI): void {
		const syncTool = async (cwd: string) => {
			const has = (await rootOf(cwd)) !== null;
			const active = pi.getActiveTools();
			if (has === active.includes(TOOL_NAME)) return;
			await pi.setActiveTools(has ? [...active, TOOL_NAME] : active.filter(name => name !== TOOL_NAME));
		};

		const app: App = {
			settings,
			settingsFile: deps.settingsFile,
			run: deps.run,
			cache,
			updater,
			rootOf,
			syncTool,
			refresh,
			tool: {
				run: deps.run,
				bin: () => settings.bin,
				rootOf,
				indexOf: root => cache.peek(root)?.index ?? null,
				staleNote: root => (updater.dirty(root).length > 0 ? updater.staleReason(root) : null),
			},
		};

		/** Rebuild in the background and load the new graph; failures stay in `/graphify status`. */
		const backgroundUpdate = (root: string, cwd: string) => {
			void updater
				.update(root)
				.then(() => cache.get(root))
				.then(() => refresh(cwd))
				.catch(() => {});
		};

		pi.setLabel("graphify");

		const z = pi.zod;
		pi.registerTool({
			name: TOOL_NAME,
			label: TOOL_LABEL,
			description: TOOL_DESCRIPTION,
			parameters: z.object({
				op: z.enum(OPS).describe(OP_HELP),
				target: z.string().optional().describe("Symbol, file or question, by op."),
				to: z.string().optional().describe('Destination of "path".'),
				depth: z.number().optional().describe("Depth for query, callers, affected (1-6)."),
				budget: z.number().optional().describe('Token budget of "query" (default 2000).'),
			}),
			loadMode: settings.surface === "top" ? "essential" : "discoverable",
			approval: "read",
			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				const result = await answer(params as ToolParams, ctx.cwd, app.tool, signal);
				return { content: [{ type: "text", text: result.text }], details: result.details, isError: result.isError };
			},
		});

		pi.on("session_start", async (_event, ctx) => {
			const root = await rootOf(ctx.cwd, true);
			await syncTool(ctx.cwd);
			if (!isMain(ctx)) return;
			statusCtx = ctx;
			if (!root) return refresh(ctx.cwd);
			// Loading a large graph takes a moment; the first turn does not wait for it.
			void cache
				.get(root)
				.then(async graph => {
					refresh(ctx.cwd);
					if (!graph || settings.auto === "off") return;
					const reason = await staleness(graph, deps.run, updater.checked(root));
					if (!reason) return;
					updater.markStale(root, reason);
					backgroundUpdate(root, ctx.cwd);
				})
				.catch(() => {});
		});

		pi.on("before_agent_start", (event, ctx) => {
			if (event.reason === "prompt") guard.newPrompt(sessionOf(ctx));
		});

		pi.on("tool_call", async (event, ctx) => {
			const session = sessionOf(ctx);
			const input = event.input as Record<string, unknown>;
			if (consultsGraph(event.toolName, input)) return guard.consulted(session);
			const lookup = lookupOf(event.toolName, input);
			if (!lookup || !(await rootOf(ctx.cwd))) return;
			const reason = guard.before(session, lookup);
			if (reason) return { block: true, reason };
		});

		pi.on("tool_result", async (event, ctx) => {
			const root = await rootOf(ctx.cwd);
			if (!root) return;
			if (!event.isError) {
				for (const file of editedFiles(event.toolName, event.input, event.details))
					updater.markDirty(root, file, ctx.cwd);
			}
			const lookup = lookupOf(event.toolName, event.input);
			if (!lookup) return;
			const graph = await cache.get(root);
			const outcome = outcomeOf(event.toolName, event, lookup);
			const advice = guard.after(sessionOf(ctx), lookup, outcome, graph?.index ?? null, {
				bytes: event.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0),
				edited: new Set(updater.dirty(root)),
				place: file => path.relative(ctx.cwd, path.join(root, file)).replaceAll("\\", "/") || file,
				// A subagent restricted to other tools keeps these hooks but cannot call the tool.
				canConsult: pi.getActiveTools().includes(TOOL_NAME),
			});
			if (!advice) return;
			return {
				...(advice.note ? { content: [...event.content, { type: "text" as const, text: advice.note }] } : {}),
				...(advice.directive ? { additionalContext: advice.directive } : {}),
			};
		});

		pi.on("agent_end", async (_event, ctx) => {
			if (!isMain(ctx) || settings.auto !== "turn") return;
			const root = await rootOf(ctx.cwd);
			if (root && updater.due(root)) backgroundUpdate(root, ctx.cwd);
			else refresh(ctx.cwd);
		});

		/** The session now shows other history, perhaps in another directory: start over. */
		const restart = async (_event: unknown, ctx: ExtensionContext) => {
			guard.drop(sessionOf(ctx));
			if (!isMain(ctx)) return;
			statusCtx = ctx;
			await rootOf(ctx.cwd, true);
			await syncTool(ctx.cwd);
			refresh(ctx.cwd);
		};
		pi.on("session_switch", restart);
		pi.on("session_branch", restart);
		pi.on("session_clear", restart);

		pi.on("session_shutdown", (_event, ctx) => {
			guard.drop(sessionOf(ctx));
			if (isMain(ctx)) statusCtx = null;
		});

		pi.registerCommand("graphify", {
			description: "Code graph: status, init, update, hooks, rule, config, query (try /graphify help)",
			getArgumentCompletions: completions,
			handler: async (args, ctx) => {
				const say: Say = (text, options = {}) => {
					const level = options.level ?? "info";
					// One line fits a notification; a report is a transcript row the model only sees when asked for.
					if (!text.includes("\n") && !options.context) return ctx.ui.notify(text, level);
					pi.sendMessage({
						customType: MESSAGE_TYPE,
						content: text,
						display: true,
						excludeFromContext: !options.context,
					});
				};
				try {
					// `/graphify config` alone opens the settings panel; without a TUI it lists the settings as before.
					if (words(args).join(" ") === "config" && (await openSettingsPanel(ctx, settingsModel(app, ctx.cwd))))
						return;
					await graphifyCommand(args, ctx.cwd, app, say);
				} catch (error) {
					ctx.ui.notify(`graphify: ${error instanceof Error ? error.message : String(error)}`, "error");
				}
			},
		});
	};
}

export default createExtension();
