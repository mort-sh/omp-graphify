/**
 * What the status line, the widget under the prompt and the `/graphify` cards say, drawn like omp-software-factory's.
 * Pure and host-free: rows are spans of theme style tokens (painted by omp against the live theme), glyphs come from
 * a lookup (the live theme's symbol preset in a UI, none elsewhere), widths from a measure, and the status line is
 * plain text with glyphs because omp strips styling from it.
 */
import type { Mode } from "./guard";
import type { Auto, Surface } from "./settings";
import { codePoints, type Glyphs, type Measure, noGlyphs, type Row, type Span } from "./settings-panel";

export { codePoints, type Glyphs, type Measure, noGlyphs, type Row, type Span };

/** How the graph stands against the code: current, behind it, being rebuilt, or the last rebuild failed. */
export type Freshness = "fresh" | "stale" | "updating" | "failed";

export interface GraphSize {
	nodes: number;
	edges: number;
	communities: number;
	files: number;
	/** The commit graphify built the graph at; null when it was built outside git. */
	builtAt: string | null;
}

/** Everything the status line and the widget show about the project's graph. */
export interface GraphView {
	size: GraphSize;
	freshness: Freshness;
	/** Why the graph is stale, or what the failed update said. */
	reason?: string;
	/** Files edited in this session that the graph has not seen yet, relative to the graph root. */
	dirty: readonly string[];
	mode: Mode;
	threshold: number;
	auto: Auto;
}

export const sep = (glyphs: Glyphs): string => glyphs("sep.dot") || " · ";

export const count = (n: number): string => n.toLocaleString("en-US");

/** `1 node`, `2,115 nodes`; `many` for a word whose plural is not `word` + s. */
export const plural = (n: number, word: string, many = `${word}s`): string => `${count(n)} ${n === 1 ? word : many}`;
const communities = (n: number): string => plural(n, "community", "communities");

/** `glyph ` in `style`, or nothing when the preset has no glyph for `key`. */
export function mark(glyphs: Glyphs, key: string, style: string): Span[] {
	const glyph = glyphs(key);
	return glyph ? [{ t: glyph, s: style }, { t: " " }] : [];
}

/** Glyph key and style of each tone, as omp-software-factory draws them. */
export const TONE_MARK: Readonly<Record<string, readonly [key: string, style: string]>> = {
	success: ["status.success", "success"],
	info: ["status.info", "accent"],
	warning: ["status.warning", "warning"],
	error: ["status.error", "error"],
	running: ["status.running", "warning"],
	pending: ["status.pending", "muted"],
	disabled: ["status.disabled", "dim"],
};

export function toneMark(glyphs: Glyphs, tone: string): Span[] {
	const [key, style] = TONE_MARK[tone] ?? TONE_MARK.info!;
	return mark(glyphs, key, style);
}

/** The tone each freshness is drawn in. */
export const FRESHNESS_TONE: Readonly<Record<Freshness, string>> = {
	fresh: "success",
	stale: "warning",
	updating: "running",
	failed: "error",
};

/** A short commit: the seven characters git shows. */
export const shortCommit = (commit: string): string => commit.slice(0, 7);

/** Files named in a row: the first few, then how many more. */
export function fileList(files: readonly string[], shown = 3): string {
	const head = files.slice(0, shown).join(", ");
	return files.length > shown ? `${head} +${files.length - shown}` : head;
}

/** The freshness in a few words: `up to date`, `stale`, `updating…`, `update failed`. */
export function freshnessWord(freshness: Freshness, glyphs: Glyphs = noGlyphs): string {
	switch (freshness) {
		case "fresh":
			return "up to date";
		case "stale":
			return "stale";
		case "updating":
			return `updating${glyphs("ellipsis") || "…"}`;
		case "failed":
			return "update failed";
	}
}

// ---------------------------------------------------------------------------
// Status line
// ---------------------------------------------------------------------------

/**
 * One line for omp's status row, which strips styling, so the meaning rides on words and glyphs:
 * `✓ graphify: assist · 2,115 nodes · 109 communities` while the graph is current, its state in place of the
 * communities while it is not (`⚠ graphify: assist · 2,115 nodes · stale, 2 edited files`).
 */
export function statusText(view: GraphView, glyphs: Glyphs = noGlyphs): string {
	const dot = sep(glyphs);
	const tone = view.mode === "off" && view.freshness === "fresh" ? "disabled" : FRESHNESS_TONE[view.freshness];
	const glyph = glyphs((TONE_MARK[tone] ?? TONE_MARK.info!)[0]);
	const parts = [`${glyph ? `${glyph} ` : ""}graphify: ${view.mode}`, plural(view.size.nodes, "node")];
	if (view.freshness === "fresh") parts.push(communities(view.size.communities));
	else if (view.freshness === "stale" && view.dirty.length > 0)
		parts.push(`stale, ${plural(view.dirty.length, "edited file")}`);
	else parts.push(freshnessWord(view.freshness, glyphs));
	return parts.join(dot);
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

export interface WidgetContent {
	header: Row;
	rows: Row[];
	/** The box's border tone while the graph is behind or its update failed. */
	tone?: "warning" | "error";
}

/** What keeps a stale graph current, in words: the next turn, the next session, or the user. */
function keepsCurrent(auto: Auto): string {
	if (auto === "turn") return "updates after this turn";
	if (auto === "session") return "updates when a session starts";
	return "/graphify update rebuilds it";
}

/**
 * omp's rounded box under the prompt: `graphify · assist · 2,115 nodes · 6,527 edges · 109 communities` in the top
 * edge, then one row for how the graph stands and, while it is behind, one for what it has not seen yet.
 */
export function widgetContent(
	view: GraphView,
	glyphs: Glyphs = noGlyphs,
	_measure: Measure = codePoints,
): WidgetContent {
	const dot = sep(glyphs);
	const { size } = view;
	const facts = [view.mode, plural(size.nodes, "node"), plural(size.edges, "edge"), communities(size.communities)];
	const header: Span[] = [
		{ t: "graphify", s: "accent strong" },
		{ t: `${dot}${facts.join(dot)}`, s: "dim" },
		...(view.freshness === "fresh" ? [] : [{ t: `${dot}${freshnessWord(view.freshness, glyphs)}`, s: "warning" }]),
	];
	const rows: Row[] = [];
	const tone = toneMark(glyphs, FRESHNESS_TONE[view.freshness]);
	switch (view.freshness) {
		case "fresh":
			rows.push([
				...tone,
				{ t: "up to date", s: "text" },
				{ t: dot, s: "dim" },
				{ t: size.builtAt ? `built at ${shortCommit(size.builtAt)}` : "built outside git", s: "muted" },
				{ t: dot, s: "dim" },
				{ t: plural(size.files, "code file"), s: "muted" },
			]);
			break;
		case "updating":
			rows.push([...tone, { t: `rebuilding the graph${glyphs("ellipsis") || "…"}`, s: "text" }]);
			break;
		case "stale":
			rows.push([
				...tone,
				{ t: view.reason ?? "the code changed since the graph was built", s: "text" },
				{ t: dot, s: "dim" },
				{ t: keepsCurrent(view.auto), s: "muted" },
			]);
			break;
		case "failed":
			rows.push([
				...tone,
				{ t: "the last update failed", s: "error" },
				...(view.reason ? [{ t: `: ${view.reason}`, s: "muted" }] : []),
			]);
			break;
	}
	if (view.dirty.length > 0 && view.freshness !== "fresh") {
		const indent = tone.length > 0 ? " ".repeat(codePoints(tone[0]!.t) + 1) : "";
		rows.push([
			{ t: `${indent}edited `, s: "dim" },
			{ t: fileList(view.dirty), s: "muted" },
		]);
	}
	return {
		header,
		rows,
		...(view.freshness === "stale" ? { tone: "warning" as const } : {}),
		...(view.freshness === "failed" ? { tone: "error" as const } : {}),
	};
}

/** The widget as plain lines, for UIs without the TUI's boxes (RPC). */
export function widgetLines(view: GraphView, glyphs: Glyphs = noGlyphs): string[] {
	const content = widgetContent(view, glyphs);
	const text = (row: Row) => row.map(span => span.t).join("");
	return [text(content.header), ...content.rows.map(row => `  ${text(row).trim()}`)];
}

// ---------------------------------------------------------------------------
// Facts shared by the status card and the panel's overview
// ---------------------------------------------------------------------------

/** Everything `/graphify` reports about the project, gathered once (it runs graphify and git). */
export interface StatusData {
	/** graphify's `--version` line; undefined when it is not installed. */
	version?: string;
	/** The graph's view; undefined when the project has no graph. */
	view?: GraphView;
	/** Where the graph lives, as people read it (`~/x/graphify-out`). */
	output?: string;
	/** Whether graphify's git hooks are installed; undefined when that could not be asked. */
	hooks?: boolean;
	/** Whether the project search rule is on. */
	rule: boolean;
	surface: Surface;
	/** The settings file, as people read it. */
	settingsFile: string;
}

export const LABEL_WIDTH = 9;

export const padCells = (text: string, width: number, measure: Measure = codePoints): string =>
	text + " ".repeat(Math.max(0, width - measure(text)));

/** A fact row: the label in a muted column, then the value. */
export function factRow(label: string, value: Span[], measure: Measure = codePoints): Row {
	return [{ t: padCells(label, LABEL_WIDTH, measure), s: "muted" }, { t: " " }, ...value];
}

/** The freshness as a value: its glyph, its word and the reason or failure after it. */
export function freshnessValue(view: GraphView, glyphs: Glyphs): Span[] {
	const tone = FRESHNESS_TONE[view.freshness];
	const style = tone === "success" ? "text" : tone === "error" ? "error" : "warning";
	const out: Span[] = [...toneMark(glyphs, tone), { t: freshnessWord(view.freshness, glyphs), s: style }];
	if (view.freshness === "stale" && view.reason) out.push({ t: `: ${view.reason}`, s: "muted" });
	if (view.freshness === "failed" && view.reason) out.push({ t: `: ${view.reason}`, s: "muted" });
	return out;
}

export function sizeValue(size: GraphSize, glyphs: Glyphs): Span[] {
	const dot = sep(glyphs);
	return [
		{ t: plural(size.nodes, "node"), s: "text" },
		{
			t: `${dot}${plural(size.edges, "edge")}${dot}${communities(size.communities)}${dot}${plural(size.files, "code file")}`,
			s: "muted",
		},
	];
}

export function modeValue(view: Pick<GraphView, "mode" | "threshold" | "auto">, glyphs: Glyphs): Span[] {
	const dot = sep(glyphs);
	return [
		{ t: view.mode, s: view.mode === "off" ? "dim" : "accent" },
		{ t: `${dot}threshold ${view.threshold}${dot}auto ${view.auto}`, s: "muted" },
	];
}

export const surfaceText = (surface: Surface): string =>
	`code_graph as a ${surface === "top" ? "top-level tool" : "bash command"}`;

export const INSTALL_COMMAND = "uv tool install graphifyy";

/** The `/graphify` status card's rows. */
export function statusRows(data: StatusData, glyphs: Glyphs = noGlyphs, measure: Measure = codePoints): Row[] {
	const dot = sep(glyphs);
	const rows: Row[] = [];
	if (data.view) {
		const { view } = data;
		rows.push(factRow("graph", freshnessValue(view, glyphs), measure));
		rows.push(factRow("size", sizeValue(view.size, glyphs), measure));
		rows.push(
			factRow(
				"built",
				[{ t: view.size.builtAt ? `at ${shortCommit(view.size.builtAt)}` : "outside git", s: "text" }],
				measure,
			),
		);
		if (view.dirty.length > 0) rows.push(factRow("edited", [{ t: fileList(view.dirty), s: "muted" }], measure));
	} else {
		rows.push(
			factRow(
				"graph",
				[
					...toneMark(glyphs, "pending"),
					{ t: "none yet", s: "muted" },
					{ t: `${dot}/graphify init builds it`, s: "dim" },
				],
				measure,
			),
		);
	}
	if (data.hooks !== undefined)
		rows.push(
			factRow(
				"hooks",
				data.hooks
					? [...toneMark(glyphs, "success"), { t: "installed", s: "text" }]
					: [
							{ t: "not installed", s: "muted" },
							{ t: `${dot}/graphify hooks install`, s: "dim" },
						],
				measure,
			),
		);
	rows.push(factRow("rule", [{ t: data.rule ? "on" : "off", s: data.rule ? "text" : "muted" }], measure));
	if (data.view) rows.push(factRow("mode", modeValue(data.view, glyphs), measure));
	rows.push(factRow("tool", [{ t: surfaceText(data.surface), s: "muted" }], measure));
	rows.push(
		factRow(
			"graphify",
			data.version
				? [{ t: data.version.replace(/^graphify\s+/i, ""), s: "text" }]
				: [
						...toneMark(glyphs, "error"),
						{ t: "not installed", s: "error" },
						{ t: `${dot}${INSTALL_COMMAND}`, s: "dim" },
					],
			measure,
		),
	);
	if (data.output) rows.push(factRow("output", [{ t: data.output, s: "muted" }], measure));
	rows.push(factRow("settings", [{ t: data.settingsFile, s: "muted" }], measure));
	return rows;
}

/** The status card's head after `graphify ·`: how the graph stands, or that there is none. */
export function statusHead(data: StatusData, glyphs: Glyphs = noGlyphs): Row {
	if (!data.version) return [{ t: "graphify is not installed", s: "error" }];
	if (!data.view) return [{ t: "no graph yet", s: "muted" }];
	return [
		{ t: freshnessWord(data.view.freshness, glyphs), s: data.view.freshness === "fresh" ? "text" : "warning" },
		{ t: `${sep(glyphs)}${plural(data.view.size.nodes, "node")}`, s: "dim" },
	];
}

export function statusTone(data: StatusData): "warning" | "error" | undefined {
	if (!data.version || data.view?.freshness === "failed") return "error";
	if (data.view?.freshness === "stale") return "warning";
	return undefined;
}
