/**
 * The `/graphify` panel without the terminal, modelled on omp-software-factory's `/factory` panel: tabs (Overview,
 * Settings, Graph, Help) over one frame, what each tab shows, which keys act where and what the hint row says. Pure
 * and host-free like ui.ts; render.ts wires it to signals and pi-tui nodes, and what an action does lives behind
 * {@link PanelActions} (commands.ts). The Settings tab is the shared settings panel's view (settings-panel.ts).
 */
import type { Community, GraphHit } from "./graph";
import {
	codePoints,
	type Glyphs,
	type Measure,
	type PanelKeys,
	type PanelLine,
	type PanelSetting,
	type PanelView,
	type Row,
	type Span,
	settingsView,
} from "./settings-panel";
import {
	factRow,
	fileList,
	freshnessValue,
	INSTALL_COMMAND,
	modeValue,
	noGlyphs,
	padCells,
	plural,
	type StatusData,
	sep,
	shortCommit,
	sizeValue,
	surfaceText,
	toneMark,
} from "./ui";

export type PanelTab = "overview" | "settings" | "graph" | "help";

/** The tabs, with the short forms the strip shrinks to on a narrow terminal (the active tab keeps its label). */
export const PANEL_TABS: readonly { id: PanelTab; label: string; short: string; tiny?: string }[] = [
	{ id: "overview", label: "Overview", short: "Ovw" },
	{ id: "settings", label: "Settings", short: "Set" },
	{ id: "graph", label: "Graph", short: "Gra" },
	{ id: "help", label: "Help", short: "Help", tiny: "?" },
];

/**
 * The tab labels for a strip `width` cells wide: full labels when they fit, else the tabs farthest from the active one
 * shrink to their short form first, and to a tiny form only if that is still too wide. `fits`: the strip is one row.
 */
export function tabLabels(
	active: PanelTab,
	width: number,
	measure: Measure = codePoints,
): { labels: { id: PanelTab; label: string }[]; fits: boolean } {
	const labels = PANEL_TABS.map(t => t.label);
	// ` label ` per tab, two cells between tabs.
	const total = () => labels.reduce((n, label) => n + measure(label) + 2, 0) + 2 * (labels.length - 1);
	const at = PANEL_TABS.findIndex(t => t.id === active);
	const order = PANEL_TABS.map((_, i) => i)
		.filter(i => i !== at)
		.sort((a, b) => Math.abs(b - at) - Math.abs(a - at));
	for (const tier of ["short", "tiny"] as const) {
		for (const i of order) {
			if (total() <= width) break;
			labels[i] = PANEL_TABS[i]![tier] ?? labels[i]!;
		}
	}
	return { labels: PANEL_TABS.map((t, i) => ({ id: t.id, label: labels[i] ?? t.label })), fits: total() <= width };
}

/** A snapshot of everything the panel shows; taken again after every action. */
export interface PanelData {
	status: StatusData;
	settings: readonly PanelSetting[];
	/** The largest communities and the most used symbols; empty without a graph. */
	communities: readonly Community[];
	hubs: readonly GraphHit[];
}

/** What ⏎ does on an overview row. */
export type OverviewAction = "update" | "init" | "hooks-install" | "hooks-uninstall" | "rule-on" | "rule-off" | "mode";

/** The outcome of an action: one line in the panel's notice row. */
export interface Notice {
	text: string;
	tone: "success" | "info" | "warning" | "error";
}

/** What the panel can do to the project. */
export interface PanelActions {
	/** Everything the panel shows, gathered again (runs graphify and git). */
	load(): Promise<PanelData>;
	run(action: OverviewAction): Promise<Notice>;
	/** Ask the graph about a symbol; the answer goes to the transcript as the panel closes. */
	lookup(op: "explain" | "callers", label: string): void;
	set(key: string, value: string | number | boolean | readonly string[]): string | undefined;
	reset(key: string): string | undefined;
	/** The settings file, as people read it. */
	settingsFile: string;
}

const line = (row: Row, fit?: PanelLine["fit"], optional?: boolean): PanelLine => ({
	row,
	...(fit ? { fit } : {}),
	...(optional ? { optional } : {}),
});
const blank: PanelLine = { row: [{ t: " " }], optional: true };

/** The selection cursor (`nav.cursor`, accent) or blanks as wide, so rows stay aligned. */
function cursor(selected: boolean | undefined, glyphs: Glyphs, measure: Measure): Span[] {
	if (selected === undefined) return [];
	const glyph = glyphs("nav.cursor") || ">";
	return selected ? [{ t: glyph, s: "accent strong" }, { t: " " }] : [{ t: " ".repeat(measure(glyph) + 1) }];
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

/** One overview row and, for the rows ⏎ acts on, what it does and the hint row's word for it. */
export interface OverviewItem {
	row: Row;
	action?: { id: OverviewAction; label: string };
}

/** The overview's rows, top to bottom: the graph and what changes it, then the facts nothing here changes. */
export function overviewItems(
	data: PanelData,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): OverviewItem[] {
	const { status } = data;
	const dot = sep(glyphs);
	const items: OverviewItem[] = [];
	const installed = status.version !== undefined;
	const view = status.view;
	if (view) {
		items.push({
			row: factRow("graph", freshnessValue(view, glyphs), measure),
			...(view.freshness === "updating" ? {} : { action: { id: "update", label: "update now" } }),
		});
		items.push({ row: factRow("size", sizeValue(view.size, glyphs), measure) });
		items.push({
			row: factRow(
				"built",
				[{ t: view.size.builtAt ? `at ${shortCommit(view.size.builtAt)}` : "outside git", s: "text" }],
				measure,
			),
		});
		if (view.dirty.length > 0)
			items.push({ row: factRow("edited", [{ t: fileList(view.dirty), s: "muted" }], measure) });
	} else {
		items.push({
			row: factRow("graph", [...toneMark(glyphs, "pending"), { t: "none yet", s: "muted" }], measure),
			...(installed ? { action: { id: "init", label: "build the graph" } } : {}),
		});
	}
	if (installed && status.hooks !== undefined) {
		items.push({
			row: factRow(
				"hooks",
				status.hooks
					? [
							...toneMark(glyphs, "success"),
							{ t: "installed", s: "text" },
							{ t: `${dot}rebuild after commit`, s: "dim" },
						]
					: [{ t: "not installed", s: "muted" }],
				measure,
			),
			action: status.hooks
				? { id: "hooks-uninstall", label: "uninstall hooks" }
				: { id: "hooks-install", label: "install hooks" },
		});
	}
	items.push({
		row: factRow(
			"rule",
			status.rule
				? [
						{ t: "on", s: "text" },
						{ t: `${dot}shell searches point at the graph`, s: "dim" },
					]
				: [{ t: "off", s: "muted" }],
			measure,
		),
		...(status.rule
			? { action: { id: "rule-off" as const, label: "turn the rule off" } }
			: view
				? { action: { id: "rule-on" as const, label: "turn the rule on" } }
				: {}),
	});
	const mode = data.settings.find(s => s.key === "mode")?.value;
	const threshold = data.settings.find(s => s.key === "threshold")?.value;
	const auto = data.settings.find(s => s.key === "auto")?.value;
	items.push({
		row: factRow(
			"mode",
			modeValue(
				{
					mode: String(mode ?? "assist") as never,
					threshold: Number(threshold ?? 3),
					auto: String(auto ?? "turn") as never,
				},
				glyphs,
			),
			measure,
		),
		action: { id: "mode", label: "next mode" },
	});
	items.push({ row: factRow("tool", [{ t: surfaceText(status.surface), s: "muted" }], measure) });
	items.push({
		row: factRow(
			"graphify",
			installed
				? [{ t: status.version!.replace(/^graphify\s+/i, ""), s: "text" }]
				: [
						...toneMark(glyphs, "error"),
						{ t: "not installed", s: "error" },
						{ t: `${dot}${INSTALL_COMMAND}`, s: "dim" },
					],
			measure,
		),
	});
	if (status.output) items.push({ row: factRow("output", [{ t: status.output, s: "muted" }], measure) });
	items.push({ row: factRow("settings", [{ t: status.settingsFile, s: "muted" }], measure) });
	return items;
}

/** The overview: every row, a cursor on the rows ⏎ acts on. `selected` counts only those rows. */
export function overviewView(
	data: PanelData,
	selected: number,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	const items = overviewItems(data, glyphs, measure);
	let n = -1;
	let at: number | undefined;
	const body = items.map((item, i) => {
		const pick = item.action ? ++n === selected : false;
		if (pick) at = i;
		return line([...cursor(pick, glyphs, measure), ...item.row]);
	});
	return { head: [], body, ...(at === undefined ? {} : { cursor: at }), foot: [] };
}

/** The rows ⏎ acts on, in order. */
export const overviewActions = (data: PanelData): { id: OverviewAction; label: string }[] =>
	overviewItems(data).flatMap(item => (item.action ? [item.action] : []));

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

/** The graph at a glance: its largest communities, then the symbols the code leans on most (⏎ explains one). */
export function graphView(
	data: PanelData,
	selected: number,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	if (!data.status.view) {
		return {
			head: [],
			body: [
				line([{ t: "No graph yet. Build one on the Overview tab or with /graphify init.", s: "muted" }], "wrap"),
			],
			foot: [],
		};
	}
	const dot = sep(glyphs);
	const body: PanelLine[] = [];
	body.push(line([{ t: "largest communities", s: "strong" }]));
	const nameWidth = Math.min(28, Math.max(0, ...data.communities.map(c => measure(c.name))));
	for (const community of data.communities) {
		body.push(
			line([
				...cursor(false, glyphs, measure),
				{ t: padCells(community.name, nameWidth, measure), s: "text" },
				{ t: `  ${plural(community.nodes, "node")}`, s: "muted" },
				...(community.files > 0 ? [{ t: `${dot}${plural(community.files, "file")}`, s: "dim" }] : []),
			]),
		);
	}
	body.push(blank);
	body.push(line([{ t: "most used", s: "strong" }]));
	const first = body.length;
	const labelWidth = Math.min(28, Math.max(0, ...data.hubs.map(h => measure(h.label))));
	for (const [i, hub] of data.hubs.entries()) {
		body.push(
			line([
				...cursor(i === selected, glyphs, measure),
				{ t: padCells(hub.label, labelWidth, measure), s: i === selected ? "accent strong" : "accent" },
				{ t: `  ${plural(hub.uses, "use")}`, s: "muted" },
				{ t: `${dot}${hub.file}:${hub.line}`, s: "dim" },
			]),
		);
	}
	if (data.hubs.length === 0) body.push(line([{ t: "Nothing in the graph is used by other code yet.", s: "muted" }]));
	return { head: [], body, ...(data.hubs.length > 0 ? { cursor: first + selected } : {}), foot: [] };
}

// ---------------------------------------------------------------------------
// Settings and help
// ---------------------------------------------------------------------------

export function settingsTabView(
	data: PanelData,
	selected: number,
	file: string,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	return settingsView({ file }, data.settings, selected, glyphs, measure);
}

/** Help: the commands, one per row, then the panel's keys. Scrolls; nothing is selected. */
export function helpView(help: string, keys: PanelKeys, glyphs: Glyphs = noGlyphs): PanelView {
	const dot = sep(glyphs);
	const body: PanelLine[] = [line([{ t: "commands", s: "strong" }])];
	for (const entry of help.split("\n")) {
		const match = /^(\S.*?)\s{2,}(.*)$/.exec(entry);
		if (!match) {
			body.push(line([{ t: entry, s: "muted" }], "wrap"));
			continue;
		}
		// The command on its own row, what it does under it, so a narrow panel wraps prose and not the command.
		body.push(line([{ t: match[1]!, s: "accent" }]), line([{ t: `  ${match[2]}`, s: "muted" }], "wrap"));
	}
	body.push(blank, line([{ t: "keys", s: "strong" }]));
	const keyRows: [string, string][] = [
		[`${keys.left}${keys.right}`, "switch tabs"],
		[`${keys.up}${keys.down}`, "move, or scroll this page"],
		[keys.confirm, "act on the selected row: update, hooks, rule, mode; change a setting; explain a symbol"],
		["c", `callers of the selected symbol (Graph)${dot}r reset a setting (Settings)`],
		[keys.cancel, "close"],
	];
	for (const [key, what] of keyRows)
		body.push(
			line(
				[
					{ t: padCells(key, 6), s: "accent" },
					{ t: what, s: "muted" },
				],
				"wrap",
			),
		);
	return { head: [], body, foot: [] };
}

/** Number of selectable rows (the panel clamps its cursors with this). */
export function selectableCount(tab: PanelTab, data: PanelData): number {
	switch (tab) {
		case "overview":
			return overviewActions(data).length;
		case "settings":
			return data.settings.length;
		case "graph":
			return data.status.view ? data.hubs.length : 0;
		case "help":
			return 0;
	}
}

// ---------------------------------------------------------------------------
// Hints
// ---------------------------------------------------------------------------

/** What ⏎ does on a setting, in the hint row's words. */
function changeLabel(setting: PanelSetting | undefined): string {
	switch (setting?.kind) {
		case "toggle":
			return "flip";
		case "choice":
			return "next";
		case "list":
			return "open";
		default:
			return "edit";
	}
}

/** The hint row's pairs for a tab and its selected row, as `/factory` shows them: the act first, close last. */
export function tabHints(
	tab: PanelTab,
	data: PanelData,
	selected: number,
	keys: PanelKeys,
): (readonly [string, string])[] {
	const pairs: (readonly [string, string])[] = [];
	const move: readonly [string, string] = [`${keys.up}${keys.down}`, tab === "help" ? "scroll" : "move"];
	switch (tab) {
		case "overview": {
			const action = overviewActions(data)[selected];
			if (action) pairs.push([keys.confirm, action.label]);
			break;
		}
		case "settings": {
			const setting = data.settings[selected];
			if (setting) pairs.push([keys.confirm, changeLabel(setting)]);
			if (setting?.kind === "choice" || setting?.kind === "toggle") pairs.push([keys.space, "step"]);
			if (setting && JSON.stringify(setting.value) !== JSON.stringify(setting.fallback)) pairs.push(["r", "reset"]);
			break;
		}
		case "graph":
			if (data.status.view && data.hubs[selected]) pairs.push([keys.confirm, "explain"], ["c", "callers"]);
			break;
		case "help":
			break;
	}
	pairs.push(move, [`${keys.left}/${keys.right}`, "tabs"], [keys.cancel, "close"]);
	return pairs;
}
