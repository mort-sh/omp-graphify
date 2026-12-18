/**
 * `/graphify`: build and refresh the graph, wire graphify's git hooks, install the search rule, change settings, and
 * ask the graph directly. Each subcommand reports through `App.say`; nothing here talks to omp's UI itself.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { cleanOutput, INSTALL_HINT, type Run } from "./cli";
import { findProjectRoot, type GraphCache } from "./graph";
import { TOOL_NAME } from "./guard";
import {
	DEFAULT_SETTINGS,
	ENUM_VALUES,
	SETTING_HELP,
	SETTING_KEYS,
	type SettingKey,
	type Settings,
	saveSettings,
	setSetting,
} from "./settings";
import type { PanelSetting, SettingsModel } from "./settings-panel";
import { answer, OPS, type Op, type ToolDeps } from "./tool";
import { staleness, type Updater } from "./updater";

export const SUBCOMMANDS = [
	"status",
	"init",
	"update",
	"config",
	"hooks",
	"rule",
	"query",
	"explain",
	"path",
	"def",
	"callers",
	"run",
	"help",
] as const;

export const HELP = [
	"/graphify                      graph, freshness and settings at a glance",
	"/graphify init [--hooks]       build the code graph for this project (no model needed); --hooks also installs git hooks",
	"/graphify update [--force]     rebuild the graph now",
	"/graphify hooks [install|uninstall|status]   graphify's git hooks: rebuild after commit, checkout, merge and rewrite",
	"/graphify rule [on|off|status] a project rule that stops shell text searches once and points at the graph",
	"/graphify config [key] [value] settings: the settings panel, or show or set mode, threshold, auto, surface, bin",
	"/graphify query <question>     ask the graph; also: explain <name>, def <name>, callers <name>, path <a> <b>",
	"/graphify run <args>           run the graphify CLI at the graph root (export, cluster-only, benchmark, ...)",
].join("\n");

/** The project rule `/graphify rule on` writes. omp interrupts a matching `bash` call once and delivers the body. */
export const RULE_FILE = path.join(".omp", "rules", "graphify-search.md");
export const RULE_MARK = "<!-- managed by omp-graphify: /graphify rule off removes this file -->";
export const RULE_TEXT = `---
description: Ask the code graph before a shell text search
condition: "\\\\b(?:grep\\\\s+-[A-Za-z]*[rR][A-Za-z]*|rg|ag|ack|git\\\\s+grep)\\\\s+"
scope: "tool:bash"
---
${RULE_MARK}
This project has a graphify code graph. Before searching the tree for a symbol or a concept, call the \`${TOOL_NAME}\`
tool: op "def", "callers" or "callees" with a name, or op "query" with a plain description. It answers with
\`file:line\` in a few lines. Use the \`grep\` tool, not a shell search, when you need every textual occurrence.
`;

export type Say = (text: string, options?: { level?: "info" | "warning" | "error"; context?: boolean }) => void;

export interface App {
	settings: Settings;
	settingsFile: string;
	run: Run;
	cache: GraphCache;
	updater: Updater;
	tool: ToolDeps;
	/** The graph root for a working directory; `fresh` looks at the disk again. */
	rootOf(cwd: string, fresh?: boolean): Promise<string | null>;
	/** Show or hide `code_graph` for the session, by whether there is a graph to query. */
	syncTool(cwd: string): Promise<void>;
	/** Redraw the status line. */
	refresh(cwd: string): void;
}

/** Split a command line into words; double and single quotes group. */
export function words(line: string): string[] {
	const out: string[] = [];
	for (const match of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(match[1] ?? match[2] ?? match[3] ?? "");
	return out;
}

export function completions(prefix: string): { label: string; value: string }[] | null {
	const [first = "", ...rest] = prefix.split(/\s+/);
	if (rest.length === 0) return list(SUBCOMMANDS, first, "");
	const typed = rest.join(" ");
	if (first === "config") {
		const [key = "", ...valueParts] = rest;
		if (valueParts.length === 0) return list(SETTING_KEYS, key, "config ");
		const values: readonly string[] = (ENUM_VALUES as Record<string, readonly string[]>)[key] ?? [];
		return list(values, valueParts.join(" "), `config ${key} `);
	}
	if (first === "hooks") return list(["install", "uninstall", "status"], typed, "hooks ");
	if (first === "rule") return list(["on", "off", "status"], typed, "rule ");
	if (first === "init") return list(["--hooks"], typed, "init ");
	if (first === "update") return list(["--force"], typed, "update ");
	return null;
}

function list(values: readonly string[], typed: string, lead: string) {
	const found = values.filter(value => value.startsWith(typed));
	return found.length > 0 ? found.map(value => ({ label: value, value: `${lead}${value}` })) : null;
}

const count = (n: number) => n.toLocaleString("en-US");

/** A path as people write it: under the home directory it starts with `~`. */
export function tilde(file: string, home = os.homedir()): string {
	if (!home || home === path.parse(home).root) return file;
	return file === home || file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}

/** How long a run took, said only when it was long enough to notice. */
export function took(ms: number): string {
	return ms >= 1_000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s` : "";
}

export async function graphifyCommand(args: string, cwd: string, app: App, say: Say): Promise<void> {
	const [sub = "status", ...rest] = words(args);
	switch (sub) {
		case "status":
			return status(cwd, app, say);
		case "init":
			return init(cwd, app, say, rest.includes("--hooks"));
		case "update":
			return update(cwd, app, say, rest.includes("--force"));
		case "config":
			return config(rest, cwd, app, say);
		case "hooks":
			return hooks(rest[0] ?? "status", cwd, app, say);
		case "rule":
			return rule(rest[0] ?? "status", cwd, app, say);
		case "run":
			return passthrough(rest, cwd, app, say);
		case "help":
			return say(HELP);
		default:
			if ((OPS as readonly string[]).includes(sub)) return lookup(sub as Op, rest, cwd, app, say);
			return say(`Unknown subcommand "${sub}".\n${HELP}`, { level: "error" });
	}
}

async function graphify(args: string[], cwd: string, app: App, timeoutMs = 60_000) {
	return app.run(app.settings.bin, args, { cwd, timeoutMs });
}

async function status(cwd: string, app: App, say: Say) {
	const lines: string[] = [];
	const version = await graphify(["--version"], cwd, app, 15_000);
	lines.push(version.missing ? INSTALL_HINT : cleanOutput(version.stdout) || "graphify: version unknown");
	const root = await app.rootOf(cwd, true);
	const graph = root ? await app.cache.get(root) : null;
	if (!root || !graph) {
		lines.push("No code graph in this project. Build one with /graphify init.");
	} else {
		const { nodes, edges, communities, files, builtAtCommit } = graph.index.stats;
		lines.push(
			`graph: ${tilde(path.join(root, "graphify-out"))} (${count(nodes)} nodes, ${count(edges)} edges, ${count(communities)} communities, ${count(files)} code files)`,
		);
		const stale = app.updater.staleReason(root) ?? (await staleness(graph, app.run, app.updater.checked(root)));
		const built = builtAtCommit ? `built at ${builtAtCommit.slice(0, 7)}` : "built outside git";
		const state = app.updater.running(root) ? "updating now" : stale ? `stale: ${stale}` : "up to date";
		lines.push(
			`${built}, ${state}${app.updater.lastError(root) ? `; last update failed: ${app.updater.lastError(root)}` : ""}`,
		);
		if (!version.missing) {
			const hook = await graphify(["hook", "status"], root, app, 15_000);
			const installed = /\binstalled\b/i.test(hook.stdout) && !/not installed/i.test(hook.stdout);
			lines.push(
				`git hooks: ${installed ? "installed" : "not installed (/graphify hooks install)"}; search rule: ${(await ruleInstalled(root)) ? "on" : "off"}`,
			);
		}
	}
	const s = app.settings;
	lines.push(
		`mode ${s.mode} (threshold ${s.threshold}), auto ${s.auto}, ${TOOL_NAME} as a ${s.surface === "top" ? "top-level tool" : "bash command"}`,
	);
	say(lines.join("\n"));
}

async function init(cwd: string, app: App, say: Say, withHooks: boolean) {
	const version = await graphify(["--version"], cwd, app, 15_000);
	if (version.missing) return say(INSTALL_HINT, { level: "error" });
	const root = (await app.rootOf(cwd, true)) ?? (await findProjectRoot(cwd));
	// Before the build: a file written after it would make the new graph look out of date.
	const hidden = await hideFromSearch(root, app);
	say(`graphify: building the code graph in ${tilde(root)} (about a second per 50 files)...`);
	const result = await app.updater.update(root);
	if (!result.ok) return say(`graphify: the build failed: ${result.summary}`, { level: "error" });
	await app.rootOf(cwd, true);
	await app.cache.get(root);
	await app.syncTool(cwd);
	app.refresh(cwd);
	const time = took(result.ms);
	const lines = [`graphify: ${result.summary}${time ? ` in ${time}` : ""}. The ${TOOL_NAME} tool is on.`];
	if (hidden) lines.push(hidden);
	// omp mounts a tool that joins a running session at the top level, whatever its load mode.
	if (app.settings.surface === "shell")
		lines.push(`${TOOL_NAME} is a top-level tool for the rest of this session and a bash command from the next.`);
	if (withHooks) {
		const hook = await graphify(["hook", "install"], root, app);
		lines.push(
			hook.code === 0
				? "Git hooks installed: the graph rebuilds after commit, checkout, merge and rewrite."
				: `Installing git hooks failed: ${cleanOutput(hook.stdout + hook.stderr)}`,
		);
	} else {
		lines.push("Keep it current outside omp too with /graphify hooks install.");
	}
	say(lines.join("\n"));
}

/**
 * omp's grep and glob would otherwise match inside graphify-out (graph.json, graph.html, the report) on every search.
 * They honour `.ignore`, which leaves the choice of committing the graph to git alone.
 */
export async function hideFromSearch(root: string, app: Pick<App, "run">): Promise<string | null> {
	// A file inside it, because `graphify-out/` in a .gitignore does not match a directory that is not there yet.
	const ignored = await app.run("git", ["check-ignore", "-q", "graphify-out/graph.json"], {
		cwd: root,
		timeoutMs: 5_000,
	});
	if (ignored.code === 0) return null;
	const file = path.join(root, ".ignore");
	let current = "";
	try {
		current = await fs.readFile(file, "utf8");
	} catch {
		// No .ignore yet.
	}
	if (/^\/?graphify-out\/?\s*$/m.test(current)) return null;
	await fs.writeFile(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}graphify-out/\n`);
	return "Added graphify-out/ to .ignore so searches skip the graph files (git is unaffected: commit the graph or gitignore it as you prefer).";
}

async function update(cwd: string, app: App, say: Say, force: boolean) {
	const root = await app.rootOf(cwd, true);
	if (!root) return say("No code graph in this project. Build one with /graphify init.", { level: "warning" });
	const result = await app.updater.update(root, { force });
	await app.cache.get(root);
	app.refresh(cwd);
	if (result.missing) return say(INSTALL_HINT, { level: "error" });
	const time = took(result.ms);
	say(
		result.ok
			? `graphify: ${result.summary}${time ? ` (${time})` : ""}`
			: `graphify: the update failed: ${result.summary}`,
		{
			level: result.ok ? "info" : "error",
		},
	);
}

const SETTING_KINDS: Record<SettingKey, PanelSetting["kind"]> = {
	mode: "choice",
	threshold: "number",
	auto: "choice",
	surface: "choice",
	bin: "text",
};

/** What a saved change says; `surface` applies only when omp restarts. */
const savedText = (app: App, key: SettingKey) =>
	`${key} set to ${String(app.settings[key])}${key === "surface" ? " (applies when omp restarts)" : ""}`;

/** The settings for the settings panel (`/graphify config`): every change is saved and redraws the status line. */
export function settingsModel(app: App, cwd: string): SettingsModel {
	const save = (key: SettingKey): string => {
		saveSettings(app.settings, app.settingsFile);
		app.refresh(cwd);
		return savedText(app, key);
	};
	return {
		title: "graphify settings",
		file: tilde(app.settingsFile),
		settings: () =>
			SETTING_KEYS.map(key => ({
				key,
				kind: SETTING_KINDS[key],
				value: app.settings[key],
				fallback: DEFAULT_SETTINGS[key],
				...(key in ENUM_VALUES ? { choices: ENUM_VALUES[key as keyof typeof ENUM_VALUES] } : {}),
				summary: SETTING_HELP[key],
				...(key === "surface" ? { restart: true } : {}),
			})),
		set(key, value) {
			const name = key as SettingKey;
			const result = setSetting(app.settings, name, String(value));
			if (!result.ok) throw new Error(result.error);
			return save(name);
		},
		reset(key) {
			const name = key as SettingKey;
			(app.settings as unknown as Record<SettingKey, unknown>)[name] = DEFAULT_SETTINGS[name];
			return save(name);
		},
	};
}

async function config(rest: string[], cwd: string, app: App, say: Say) {
	const [key, ...valueParts] = rest;
	if (!key) {
		return say(SETTING_KEYS.map(k => `${k} = ${JSON.stringify(app.settings[k])}   ${SETTING_HELP[k]}`).join("\n"));
	}
	if (!(SETTING_KEYS as string[]).includes(key)) {
		return say(`Unknown setting "${key}". Keys: ${SETTING_KEYS.join(", ")}`, { level: "error" });
	}
	const name = key as SettingKey;
	if (valueParts.length === 0)
		return say(`graphify ${name} = ${JSON.stringify(app.settings[name])}   ${SETTING_HELP[name]}`);
	const result = setSetting(app.settings, name, valueParts.join(" "));
	if (!result.ok) return say(result.error, { level: "error" });
	try {
		saveSettings(app.settings, app.settingsFile);
	} catch (error) {
		return say(`graphify: could not save settings: ${error instanceof Error ? error.message : String(error)}`, {
			level: "error",
		});
	}
	app.refresh(cwd);
	say(
		`graphify ${name} = ${JSON.stringify(app.settings[name])}${name === "surface" ? " (applies when omp restarts)" : ""}`,
	);
}

async function hooks(action: string, cwd: string, app: App, say: Say) {
	if (!["install", "uninstall", "status"].includes(action))
		return say("Usage: /graphify hooks [install|uninstall|status]", { level: "error" });
	const root = (await app.rootOf(cwd)) ?? (await findProjectRoot(cwd));
	const result = await graphify(["hook", action], root, app);
	if (result.missing) return say(INSTALL_HINT, { level: "error" });
	say(cleanOutput(result.stdout + result.stderr) || `graphify hook ${action}: exit code ${result.code}`, {
		level: result.code === 0 ? "info" : "error",
	});
}

async function ruleInstalled(root: string): Promise<boolean> {
	try {
		return (await fs.readFile(path.join(root, RULE_FILE), "utf8")).includes(RULE_MARK);
	} catch {
		return false;
	}
}

async function rule(action: string, cwd: string, app: App, say: Say) {
	const root = (await app.rootOf(cwd)) ?? (await findProjectRoot(cwd));
	const file = path.join(root, RULE_FILE);
	if (action === "status")
		return say(`graphify search rule: ${(await ruleInstalled(root)) ? `on (${tilde(file)})` : "off"}`);
	if (action === "on") {
		if (!(await app.rootOf(cwd)))
			return say("Build the graph first (/graphify init): the rule points the model at it.", { level: "warning" });
		const existing = await fs.readFile(file, "utf8").catch(() => null);
		if (existing !== null && !existing.includes(RULE_MARK)) {
			return say(`graphify: ${tilde(file)} exists and is not this extension's rule; it was left as it is.`, {
				level: "warning",
			});
		}
		if (existing !== null) return say(`graphify search rule: already on (${tilde(file)}).`);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, RULE_TEXT);
		return say(
			`graphify: wrote ${tilde(file)}. From the next session (or /new), omp stops a shell grep/rg once and points at ${TOOL_NAME}.`,
		);
	}
	if (action === "off") {
		if (!(await ruleInstalled(root))) return say("graphify search rule: already off.");
		await fs.rm(file);
		return say(`graphify: removed ${tilde(file)}.`);
	}
	say("Usage: /graphify rule [on|off|status]", { level: "error" });
}

async function lookup(op: Op, rest: string[], cwd: string, app: App, say: Say) {
	const params = op === "path" ? { op, target: rest[0], to: rest.slice(1).join(" ") } : { op, target: rest.join(" ") };
	const result = await answer(params, cwd, app.tool);
	// What the user asked the graph is worth having in the conversation for the next prompt.
	say(result.text, { level: result.isError ? "error" : "info", context: !result.isError });
}

async function passthrough(rest: string[], cwd: string, app: App, say: Say) {
	if (rest.length === 0) return say("Usage: /graphify run <graphify arguments>", { level: "error" });
	const root = (await app.rootOf(cwd)) ?? (await findProjectRoot(cwd));
	const result = await graphify(rest, root, app, 10 * 60_000);
	if (result.missing) return say(INSTALL_HINT, { level: "error" });
	const output = cleanOutput(`${result.stdout}\n${result.stderr}`) || `(no output, exit code ${result.code})`;
	say(output.length > 8_000 ? `${output.slice(0, 8_000)}\n[cut]` : output, {
		level: result.code === 0 ? "info" : "error",
	});
	await app.rootOf(cwd, true);
	await app.syncTool(cwd);
	app.refresh(cwd);
}
