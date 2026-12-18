/**
 * The settings panel: an overlay where every setting of an extension is one row. ↑↓ pick a setting, ⏎ changes it in
 * place (flips a toggle, steps a choice, edits text, opens a list), ←→ step a choice, r resets it to its default and
 * the cancel key closes. Every change is saved at once.
 *
 * Shared, byte for byte, by the mort-sh omp extensions (CONTRIBUTING.md), and drawn like omp-software-factory's
 * `/factory` panel. The extension owns its settings: the panel shows {@link SettingsModel.settings} and calls its `set`
 * and `reset`, which save and return what they did. Rows are pi-tui nodes over plain functions of the state, so the
 * layout is tested without a terminal.
 */
import {
	type ExtensionCommandContext,
	formatKeyHint,
	getKeybindings,
	type KeybindingsManager,
} from "@oh-my-pi/pi-coding-agent";
import { computed, Index, type JSXNode, type KeyEvent, type PasteEvent, signal, untrack } from "@oh-my-pi/pi-tui";
import { jsx } from "@oh-my-pi/pi-tui/jsx-runtime";
import { visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";

// ---------------------------------------------------------------------------
// What an extension hands the panel
// ---------------------------------------------------------------------------

export type SettingValue = string | number | boolean | readonly string[];

/**
 * One setting as the panel shows it. `choice` steps through `choices`; `toggle` is true or false; `number`, `text`
 * and `key` (a key chord) are typed in place and handed to `set` as the typed text; `list` is a list of strings
 * edited row by row and handed to `set` whole.
 */
export interface PanelSetting {
	key: string;
	kind: "choice" | "toggle" | "number" | "text" | "key" | "list";
	value: SettingValue;
	/** The value `reset` restores. */
	fallback: SettingValue;
	/** The values of a `choice`, in the order ⏎ steps through them. */
	choices?: readonly string[];
	/** What the setting does, in one sentence. */
	summary: string;
	/** What it accepts, in words (`a whole number from 1 to 20`); shown after the summary. */
	accepts?: string;
	/** True when a change applies only after omp restarts. */
	restart?: boolean;
	/** The label of a `list`'s last row, which adds an item (`add a provider…`). */
	addLabel?: string;
}

/** What `set` and `reset` say they did (`detail set to compact`); empty for nothing to say. */
export type SettingOutcome = string | undefined;

export interface SettingsModel {
	/** The card's title (`Sidebar settings`). */
	title: string;
	/** Where the settings are saved, as people read it (`~/.omp/agent/x.json`). */
	file?: string;
	/** The settings as they are now; read again after every change. */
	settings(): readonly PanelSetting[];
	/** Save `value` for `key`. Throw an Error that says what is wrong to reject it (a typed value stays open). */
	set(key: string, value: SettingValue): SettingOutcome | Promise<SettingOutcome>;
	/** Restore `key`'s default. */
	reset(key: string): SettingOutcome | Promise<SettingOutcome>;
}

// ---------------------------------------------------------------------------
// Rows: spans of theme style tokens, painted against the live theme
// ---------------------------------------------------------------------------

/** One styled run: `t` is the text, `s` space-separated theme style tokens (a pi-tui `TspSpan`). */
export interface Span {
	t: string;
	s?: string;
}
export type Row = readonly Span[];

/** Glyph of a theme symbol key (`nav.cursor`), or the theme's ellipsis for `ellipsis`; "" when there is none. */
export type Glyphs = (key: string) => string;
export const noGlyphs: Glyphs = key => (key === "ellipsis" ? "…" : "");

/** Cells a string takes in the terminal; the pure default counts code points. */
export type Measure = (text: string) => number;
export const codePoints: Measure = text => [...text].length;

export interface PanelLine {
	row: Row;
	/** `end` (default) cuts the row with an ellipsis; `wrap` wraps prose by word. */
	fit?: "end" | "wrap";
	/** Dropped first when the terminal is too short for everything (descriptions, spacing). */
	optional?: boolean;
}

export type Tone = "success" | "info" | "warning" | "error";

export interface Notice {
	text: string;
	tone: Tone;
}

const line = (row: Row, fit?: PanelLine["fit"], optional?: boolean): PanelLine => ({
	row,
	...(fit ? { fit } : {}),
	...(optional ? { optional } : {}),
});
const blank: PanelLine = { row: [{ t: " " }], optional: true };

/** No-break space: the painter wraps at spaces, and a hint pair must never be split from its key. */
const NBSP = "\u00a0";

const sep = (glyphs: Glyphs): string => glyphs("sep.dot") || " · ";

const padCells = (text: string, width: number, measure: Measure): string =>
	text + " ".repeat(Math.max(0, width - measure(text)));

const TONE_MARK: Readonly<Record<Tone, readonly [key: string, style: string]>> = {
	success: ["status.success", "success"],
	info: ["status.info", "accent"],
	warning: ["status.warning", "warning"],
	error: ["status.error", "error"],
};

function toneMark(glyphs: Glyphs, tone: Tone): Span[] {
	const [key, style] = TONE_MARK[tone];
	const glyph = glyphs(key);
	return glyph ? [{ t: glyph, s: style }, { t: " " }] : [];
}

/** The selection cursor (`nav.cursor`, accent) or blanks as wide, so rows stay aligned. */
function cursorSpans(selected: boolean, glyphs: Glyphs, measure: Measure): Span[] {
	const glyph = glyphs("nav.cursor") || ">";
	return selected ? [{ t: glyph, s: "accent strong" }, { t: " " }] : [{ t: " ".repeat(measure(glyph) + 1) }];
}

/** A value as the panel shows it: `on`/`off`, a list joined with commas, `(none)` for nothing. */
export function formatValue(value: SettingValue): string {
	if (typeof value === "boolean") return value ? "on" : "off";
	if (Array.isArray(value)) return value.length > 0 ? value.join(", ") : "(none)";
	const text = String(value);
	return text === "" ? "(none)" : text;
}

const sameValue = (a: SettingValue, b: SettingValue): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Whether `setting` differs from its default (the panel marks those). */
export const isChanged = (setting: PanelSetting): boolean => !sameValue(setting.value, setting.fallback);

/**
 * House hint row: keys dim, labels muted, pairs joined by a dim dot. Each pair is one unbreakable word, so a narrow
 * panel wraps between pairs, never inside one. A pair with no key is a plain remark.
 */
export function hintRow(pairs: readonly (readonly [keys: string, label: string])[], glyphs: Glyphs = noGlyphs): Row {
	const dot = sep(glyphs).replace(/^ /, NBSP);
	const out: Span[] = [];
	for (const [i, [keys, label]] of pairs.entries()) {
		if (i > 0) out.push({ t: dot, s: "dim" });
		if (keys) out.push({ t: keys.replaceAll(" ", NBSP), s: "dim" });
		out.push({ t: `${keys ? NBSP : ""}${label.replaceAll(" ", NBSP)}`, s: "muted" });
	}
	return out;
}

/** A notice as one row: the tone's mark, then its first line. */
export function noticeLine(notice: Notice, glyphs: Glyphs = noGlyphs): PanelLine {
	const style = notice.tone === "error" ? "error" : notice.tone === "warning" ? "warning" : "text";
	return line([...toneMark(glyphs, notice.tone), { t: notice.text.split("\n")[0] ?? "", s: style }]);
}

// ---------------------------------------------------------------------------
// Views: a fixed head, a body that scrolls around the cursor, a foot
// ---------------------------------------------------------------------------

export interface PanelView {
	head: PanelLine[];
	body: PanelLine[];
	/** The body row kept in view. */
	cursor?: number;
	foot: PanelLine[];
}

/** Every setting on a row (name, value last so a narrow panel cuts only the value), then the selected one's detail. */
export function settingsView(
	model: { file?: string },
	settings: readonly PanelSetting[],
	selected: number,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	const keyWidth = Math.max(0, ...settings.map(s => measure(s.key)));
	const body = settings.map((s, i) => {
		const changed = isChanged(s);
		return line([
			...cursorSpans(i === selected, glyphs, measure),
			{ t: padCells(s.key, keyWidth, measure), s: i === selected ? "strong" : "text" },
			{ t: "  " },
			{ t: formatValue(s.value), s: changed ? "accent" : "muted" },
		]);
	});
	const current = settings[selected];
	const stick = sep(glyphs).replace(/^ /, NBSP);
	const foot: PanelLine[] = current
		? [
				blank,
				line(
					[
						{ t: current.summary, s: "muted" },
						...(current.accepts ? [{ t: `; accepts ${current.accepts}`, s: "dim" }] : []),
					],
					"wrap",
					true,
				),
				line(
					[
						{ t: "default ", s: "dim" },
						{ t: formatValue(current.fallback), s: "muted" },
						...(isChanged(current) ? [{ t: `${stick}changed`, s: "accent" }] : []),
					],
					"wrap",
					true,
				),
				...(current.restart
					? [
							line(
								[...toneMark(glyphs, "info"), { t: "Takes effect after omp restarts.", s: "muted" }],
								"wrap",
								true,
							),
						]
					: []),
				...(model.file
					? [
							line(
								[
									{ t: "saved in ", s: "dim" },
									{ t: model.file, s: "muted" },
								],
								undefined,
								true,
							),
						]
					: []),
			]
		: [line([{ t: "Nothing to set.", s: "muted" }])];
	return { head: [], body, cursor: selected, foot };
}

/** A `list` opened for editing: its items, then the row that adds one. */
export function listView(
	setting: PanelSetting,
	selected: number,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelView {
	const items = Array.isArray(setting.value) ? (setting.value as readonly string[]) : [];
	const addLabel = setting.addLabel ?? "add an item…";
	return {
		head: [
			line(
				[
					{ t: setting.key, s: "strong" },
					{ t: ` ${setting.summary}`, s: "muted" },
				],
				"wrap",
				true,
			),
			blank,
		],
		body: [
			...items.map((item, i) =>
				line([...cursorSpans(i === selected, glyphs, measure), { t: item, s: i === selected ? "strong" : "text" }]),
			),
			line([
				...cursorSpans(selected === items.length, glyphs, measure),
				{ t: addLabel, s: selected === items.length ? "accent strong" : "accent" },
			]),
		],
		cursor: selected,
		foot: items.length === 0 ? [line([{ t: "The list is empty.", s: "muted" }], "wrap", true)] : [],
	};
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Keys as the hint row shows them (`formatKeyHint` of the bound keys). */
export interface PanelKeys {
	up: string;
	down: string;
	confirm: string;
	cancel: string;
	left: string;
	right: string;
	space: string;
}

export const plainKeys: PanelKeys = {
	up: "↑",
	down: "↓",
	confirm: "enter",
	cancel: "esc",
	left: "←",
	right: "→",
	space: "space",
};

/** What ⏎ does on `setting`, in the hint row's words. */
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

/** The hint row's pairs for where the keys go: the settings, an open list, a text field or a question. */
export function hintPairs(
	where: "settings" | "list" | "edit" | "confirm",
	keys: PanelKeys,
	setting?: PanelSetting,
	onAddRow = false,
): (readonly [string, string])[] {
	switch (where) {
		case "edit":
			return [
				[keys.confirm, "save"],
				[keys.cancel, "cancel"],
				["", "typing goes to the field"],
			];
		case "confirm":
			return [
				[`y/${keys.confirm}`, "yes"],
				[`n/${keys.cancel}`, "no"],
			];
		case "list":
			return [
				[`${keys.up}${keys.down}`, "move"],
				[keys.confirm, onAddRow ? "add" : "remove"],
				[keys.cancel, "back"],
			];
		case "settings": {
			const pairs: (readonly [string, string])[] = [
				[`${keys.up}${keys.down}`, "move"],
				[keys.confirm, changeLabel(setting)],
			];
			if (setting?.kind === "choice") pairs.push([`${keys.left}${keys.right}`, "step"]);
			if (setting && isChanged(setting)) pairs.push(["r", "reset"]);
			pairs.push([keys.cancel, "close"]);
			return pairs;
		}
	}
}

export type Move = number | "home" | "end" | "pageUp" | "pageDown";

/** The cursor after `move` in a list of `count` rows: clamped at both ends, `page` rows per page. */
export function moveIndex(index: number, count: number, move: Move, page: number): number {
	if (count <= 0) return 0;
	const last = count - 1;
	const target =
		move === "home"
			? 0
			: move === "end"
				? last
				: move === "pageUp"
					? index - Math.max(1, page)
					: move === "pageDown"
						? index + Math.max(1, page)
						: index + move;
	return Math.min(last, Math.max(0, target));
}

/** The choice `by` steps from `value` (wrapping), or the first choice when `value` is not one. */
export function stepChoice(choices: readonly string[], value: SettingValue, by: 1 | -1): string {
	if (choices.length === 0) return String(value);
	const at = choices.indexOf(String(value));
	if (at < 0) return choices[0] ?? "";
	return choices[(at + by + choices.length) % choices.length] ?? "";
}

// ---------------------------------------------------------------------------
// Scrolling and fitting the terminal
// ---------------------------------------------------------------------------

/** The slice of a body on screen: rows `[start, end)`, and how many are hidden above and below. */
export interface ScrollWindow {
	start: number;
	end: number;
	above: number;
	below: number;
}

/**
 * Which body rows fit `rows` terminal rows, keeping `cursor` in view and the window still where it can be (`top` is
 * the previous first row). A `… N more` marker takes a row wherever rows are hidden.
 */
export function scrollWindow(
	heights: readonly number[],
	rows: number,
	cursor: number | undefined,
	top: number,
): ScrollWindow {
	const count = heights.length;
	const total = heights.reduce((a, b) => a + b, 0);
	if (total <= rows || count === 0) return { start: 0, end: count, above: 0, below: 0 };
	const fit = (start: number): number => {
		const span = (room: number) => {
			let end = start;
			let used = 0;
			while (end < count && used + (heights[end] ?? 1) <= room) used += heights[end++] ?? 1;
			return Math.max(end, Math.min(count, start + 1));
		};
		const marks = rows >= 3;
		const room = Math.max(1, rows - (marks && start > 0 ? 1 : 0));
		const end = span(room);
		return marks && end < count ? span(Math.max(1, room - 1)) : end;
	};
	let lastTop = 0;
	while (lastTop < count - 1 && fit(lastTop) < count) lastTop++;
	let start = Math.min(Math.max(0, top), lastTop);
	if (cursor !== undefined) {
		if (cursor < start) start = cursor;
		while (start < cursor && fit(start) <= cursor) start++;
		start = Math.min(start, lastTop);
	}
	const end = fit(start);
	return rows >= 3 ? { start, end, above: start, below: count - end } : { start, end, above: 0, below: 0 };
}

const moreLine = (count: number, where: "above" | "below", glyphs: Glyphs): PanelLine =>
	line([{ t: `${glyphs("ellipsis") || "…"} ${count} more ${where}`, s: "dim" }]);

/**
 * `view` fitted to `rows` content rows (`undefined`: no limit): optional lines go first (from the foot's end, then the
 * head's) while the body would get fewer than `minBody` rows; the body scrolls around the cursor with markers; blank
 * rows at the end make up `rows`. Returns the lines and the window's first row (the next call's `top`).
 */
export function fitView(
	view: PanelView,
	rows: number | undefined,
	top: number,
	heightOf: (line: PanelLine) => number,
	glyphs: Glyphs = noGlyphs,
	minBody = 5,
): { lines: PanelLine[]; top: number } {
	if (rows === undefined) return { lines: [...view.head, ...view.body, ...view.foot], top: 0 };
	const sum = (lines: readonly PanelLine[]) => lines.reduce((n, l) => n + heightOf(l), 0);
	const heights = view.body.map(heightOf);
	const bodyNeed = Math.min(
		minBody,
		heights.reduce((a, b) => a + b, 0),
	);
	const foot = [...view.foot];
	const head = [...view.head];
	const dropLast = (lines: PanelLine[]): boolean => {
		for (let i = lines.length - 1; i >= 0; i--) {
			if (lines[i]?.optional) {
				lines.splice(i, 1);
				return true;
			}
		}
		return false;
	};
	let dropping = sum(head) + sum(foot) + bodyNeed > rows;
	while (dropping) dropping = (dropLast(foot) || dropLast(head)) && sum(head) + sum(foot) + bodyNeed > rows;
	const room = Math.max(1, rows - sum(head) - sum(foot));
	const window = scrollWindow(heights, room, view.cursor, top);
	const body = [
		...(window.above > 0 ? [moreLine(window.above, "above", glyphs)] : []),
		...view.body.slice(window.start, window.end),
		...(window.below > 0 ? [moreLine(window.below, "below", glyphs)] : []),
	];
	const lines = [...head, ...body, ...foot];
	const used = sum(lines);
	for (let i = used; i < rows; i++) lines.push({ row: [{ t: " " }] });
	return { lines, top: window.start };
}

// ---------------------------------------------------------------------------
// The line editor
// ---------------------------------------------------------------------------

/** A line being edited: its text and the caret, an index into the text's code points. */
export interface EditBuffer {
	text: string;
	caret: number;
}

export type EditOp =
	| { insert: string }
	| "backspace"
	| "delete"
	| "left"
	| "right"
	| "home"
	| "end"
	| "wordLeft"
	| "wordRight"
	| "deleteToStart"
	| "deleteToEnd"
	| "deleteWordBackward";

/** A buffer holding `text` with the caret at its end. */
export const editOf = (text: string): EditBuffer => ({ text, caret: [...text].length });

function wordStart(chars: readonly string[], at: number): number {
	let i = at;
	while (i > 0 && /\s/.test(chars[i - 1] ?? "")) i--;
	while (i > 0 && !/\s/.test(chars[i - 1] ?? "")) i--;
	return i;
}

function wordEnd(chars: readonly string[], at: number): number {
	let i = at;
	while (i < chars.length && /\s/.test(chars[i] ?? "")) i++;
	while (i < chars.length && !/\s/.test(chars[i] ?? "")) i++;
	return i;
}

/** `buffer` after one editing key. Pasted line breaks become spaces. */
export function applyEdit(buffer: EditBuffer, op: EditOp): EditBuffer {
	const chars = [...buffer.text];
	const caret = Math.min(Math.max(0, buffer.caret), chars.length);
	const result = (next: readonly string[], at: number): EditBuffer => ({ text: next.join(""), caret: at });
	if (typeof op === "object") {
		const added = [...op.insert.replace(/\s*\n\s*/g, " ")];
		return result([...chars.slice(0, caret), ...added, ...chars.slice(caret)], caret + added.length);
	}
	switch (op) {
		case "backspace":
			return caret === 0 ? buffer : result([...chars.slice(0, caret - 1), ...chars.slice(caret)], caret - 1);
		case "delete":
			return caret >= chars.length ? buffer : result([...chars.slice(0, caret), ...chars.slice(caret + 1)], caret);
		case "left":
			return { text: buffer.text, caret: Math.max(0, caret - 1) };
		case "right":
			return { text: buffer.text, caret: Math.min(chars.length, caret + 1) };
		case "home":
			return { text: buffer.text, caret: 0 };
		case "end":
			return { text: buffer.text, caret: chars.length };
		case "wordLeft":
			return { text: buffer.text, caret: wordStart(chars, caret) };
		case "wordRight":
			return { text: buffer.text, caret: wordEnd(chars, caret) };
		case "deleteToStart":
			return result(chars.slice(caret), 0);
		case "deleteToEnd":
			return result(chars.slice(0, caret), caret);
		case "deleteWordBackward": {
			const from = wordStart(chars, caret);
			return result([...chars.slice(0, from), ...chars.slice(caret)], from);
		}
	}
}

/** The part of a buffer that fits `room` cells with the caret in view, and whether text is hidden on either side. */
export function editWindow(
	buffer: EditBuffer,
	room: number,
	measure: Measure = codePoints,
): { before: string; at: string; after: string; left: boolean; right: boolean } {
	const chars = [...buffer.text];
	const caret = Math.min(Math.max(0, buffer.caret), chars.length);
	const at = chars[caret] ?? " ";
	const width = Math.max(1, room);
	let start = caret;
	let used = measure(at);
	while (start > 0 && used + measure(chars[start - 1] ?? "") <= width - (start - 1 > 0 ? 1 : 0))
		used += measure(chars[--start] ?? "");
	let end = caret + 1;
	while (
		end < chars.length &&
		used + measure(chars[end] ?? "") <= width - (end + 1 < chars.length ? 1 : 0) - (start > 0 ? 1 : 0)
	)
		used += measure(chars[end++] ?? "");
	return {
		before: chars.slice(start, caret).join(""),
		at,
		after: chars.slice(caret + 1, Math.max(caret + 1, end)).join(""),
		left: start > 0,
		right: end < chars.length,
	};
}

/** An inline text field in `width` cells: label, the text with an inverse caret, and a dim placeholder while empty. */
export function editLine(
	label: string,
	buffer: EditBuffer,
	width: number,
	placeholder: string | undefined,
	glyphs: Glyphs = noGlyphs,
	measure: Measure = codePoints,
): PanelLine {
	const ellipsis = glyphs("ellipsis") || "…";
	const prefix = `${label} `;
	const view = editWindow(buffer, Math.max(4, width - measure(prefix)), measure);
	return line([
		{ t: prefix, s: "muted" },
		...(view.left ? [{ t: ellipsis, s: "dim" }] : []),
		{ t: view.before, s: "strong" },
		{ t: view.at, s: "inverse" },
		{ t: view.after, s: "strong" },
		...(view.right ? [{ t: ellipsis, s: "dim" }] : []),
		...(buffer.text === "" && placeholder ? [{ t: ` ${placeholder}`, s: "dim" }] : []),
	]);
}

// ---------------------------------------------------------------------------
// The panel node
// ---------------------------------------------------------------------------

export interface PanelOptions {
	keybindings?: KeybindingsManager;
	/** The terminal's size (`ui.size()`, reactive); without it the panel takes the height its content needs. */
	size?: () => { readonly columns: number; readonly rows: number };
	/** The setting the cursor starts on. */
	key?: string;
}

/** Terminal rows the panel leaves free for the host's chrome around an overlay. */
const SCREEN_MARGIN = 1;
/** Cells the card's frame takes from each row (`│ ` and ` │`). */
const FRAME_CELLS = 4;

interface Edit {
	label: string;
	buffer: EditBuffer;
	placeholder?: string;
	commit(text: string): SettingOutcome | Promise<SettingOutcome>;
}

interface Confirm {
	question: string;
	yes(): SettingOutcome | Promise<SettingOutcome>;
}

/** Editing keys of the host's keymap, with the plain keys as a fallback. */
const EDIT_ACTIONS: readonly (readonly [Parameters<KeybindingsManager["matches"]>[1], EditOp, string?])[] = [
	["tui.editor.deleteCharBackward", "backspace", "backspace"],
	["tui.editor.deleteCharForward", "delete", "delete"],
	["tui.editor.deleteToLineStart", "deleteToStart"],
	["tui.editor.deleteToLineEnd", "deleteToEnd"],
	["tui.editor.deleteWordBackward", "deleteWordBackward"],
	["tui.editor.cursorWordLeft", "wordLeft"],
	["tui.editor.cursorWordRight", "wordRight"],
	["tui.editor.cursorLeft", "left", "left"],
	["tui.editor.cursorRight", "right", "right"],
	["tui.editor.cursorLineStart", "home", "home"],
	["tui.editor.cursorLineEnd", "end", "end"],
];

/** Glyph lookup over the live theme's symbol preset, plus its ellipsis. */
function themeGlyphs(): Glyphs {
	const theme = currentTheme();
	return key => (key === "ellipsis" ? theme.symbols.ellipsis : theme.symbols.symbol(key));
}

const cells: Measure = text => visibleWidth(text);
const plainOf = (row: Row): string => row.map(span => span.t).join("");

function panelKeys(keybindings: KeybindingsManager): PanelKeys {
	const key = (action: Parameters<KeybindingsManager["keysFor"]>[0], fallback: string) =>
		formatKeyHint(keybindings.keysFor(action)[0] ?? fallback);
	return {
		up: key("tui.select.up", "up"),
		down: key("tui.select.down", "down"),
		confirm: key("tui.select.confirm", "enter"),
		cancel: key("tui.select.cancel", "escape"),
		left: formatKeyHint("left"),
		right: formatKeyHint("right"),
		space: formatKeyHint("space"),
	};
}

const failure = (error: unknown): Notice => ({
	text: error instanceof Error ? error.message : String(error),
	tone: "error",
});

function textLine(item: () => PanelLine): JSXNode {
	return jsx("text", {
		spans: () => item().row,
		wrap: () => (item().fit === "wrap" ? "word" : "none"),
		truncate: () => (item().fit === "wrap" ? undefined : "end"),
	});
}

/** The settings panel as a pi-tui node; `close` runs when the cancel key leaves it. */
export function settingsPanelNode(model: SettingsModel, options: PanelOptions, close: () => void): JSXNode {
	const keybindings = options.keybindings ?? getKeybindings();
	const settings = signal<readonly PanelSetting[]>(model.settings());
	const cursor = signal(
		Math.max(
			0,
			untrack(settings).findIndex(s => s.key === options.key),
		),
	);
	const listKey = signal<string | undefined>(undefined);
	const listCursor = signal(0);
	const edit = signal<Edit | undefined>(undefined);
	const confirm = signal<Confirm | undefined>(undefined);
	const notice = signal<Notice | undefined>(undefined);
	const busy = signal(false);
	// Not reactive: where each view's window starts, the body rows last shown (a page), the tallest panel so far.
	const tops = new Map<string, number>();
	let pageRows = 5;
	let stableRows = 0;

	const glyphs = () => themeGlyphs();
	const keys = () => panelKeys(keybindings);
	const selected = () => settings()[cursor()];
	const listSetting = computed(() => {
		const key = listKey();
		return key === undefined ? undefined : settings().find(s => s.key === key);
	});
	const listItems = computed<readonly string[]>(() => {
		const value = listSetting()?.value;
		return Array.isArray(value) ? (value as readonly string[]) : [];
	});

	const reload = () => {
		const next = model.settings();
		settings.set(next);
		cursor.set(Math.min(untrack(cursor), Math.max(0, next.length - 1)));
		listCursor.set(Math.min(untrack(listCursor), untrack(listItems).length));
	};

	/** Run a change; its outcome becomes the notice. A rejected typed value keeps its field open for another try. */
	const run = (change: () => SettingOutcome | Promise<SettingOutcome>, field?: Edit) => {
		busy.set(true);
		let outcome: Promise<SettingOutcome>;
		try {
			outcome = Promise.resolve(change());
		} catch (error) {
			outcome = Promise.reject(error);
		}
		void outcome.then(
			text => {
				busy.set(false);
				if (field && untrack(edit) === field) edit.set(undefined);
				notice.set(text ? { text, tone: "success" } : undefined);
				reload();
			},
			error => {
				busy.set(false);
				notice.set(failure(error));
				reload();
			},
		);
	};

	// --- what is on screen ---------------------------------------------------

	const columns = () => options.size?.().columns;
	const contentWidth = () => Math.max(8, (columns() ?? 200) - FRAME_CELLS);
	const heightOf = (item: PanelLine): number =>
		item.fit === "wrap" ? Math.max(1, wrap(plainOf(item.row), contentWidth()).length) : 1;

	const currentView = (): PanelView => {
		const open = listSetting();
		return open
			? listView(open, listCursor(), glyphs(), cells)
			: settingsView(model, settings(), cursor(), glyphs(), cells);
	};
	const extras = (): PanelLine[] => {
		const field = edit();
		const question = confirm();
		const out: PanelLine[] = [];
		if (field)
			out.push(
				{ row: [{ t: " " }] },
				editLine(field.label, field.buffer, contentWidth(), field.placeholder, glyphs(), cells),
			);
		if (question) out.push({ row: [{ t: " " }] }, { row: [{ t: question.question, s: "warning" }], fit: "wrap" });
		return out;
	};

	const hints = computed<Row>(() => {
		const k = keys();
		if (edit()) return hintRow(hintPairs("edit", k), glyphs());
		if (confirm()) return hintRow(hintPairs("confirm", k), glyphs());
		if (listKey() !== undefined)
			return hintRow(hintPairs("list", k, undefined, listCursor() >= listItems().length), glyphs());
		return hintRow(hintPairs("settings", k, selected()), glyphs());
	});

	/** Rows around the content: the frame, the notice row, the rule and the hint row. */
	const chromeRows = (): number => 2 + 1 + 1 + Math.max(1, wrap(plainOf(hints()), contentWidth()).length);

	const lines = computed<PanelLine[]>(() => {
		const view = currentView();
		const withExtras: PanelView = { ...view, foot: [...view.foot, ...extras()] };
		const size = options.size?.();
		const which = listKey() === undefined ? "settings" : `list:${listKey()}`;
		const top = tops.get(which) ?? 0;
		if (!size) return fitView(withExtras, undefined, top, heightOf, glyphs()).lines;
		const room = Math.max(2, size.rows - SCREEN_MARGIN - chromeRows());
		const natural = [...withExtras.head, ...withExtras.body, ...withExtras.foot].reduce((n, l) => n + heightOf(l), 0);
		// One height while the panel is open (the tallest so far, within the terminal): it never jumps as the cursor moves.
		stableRows = Math.min(room, Math.max(stableRows, natural));
		const fitted = fitView(withExtras, stableRows, top, heightOf, glyphs());
		tops.set(which, fitted.top);
		pageRows = Math.max(1, stableRows - withExtras.head.length - 2);
		return fitted.lines;
	});

	const noticeRow = computed<Row>(() => {
		const current = notice();
		return current ? noticeLine(current, glyphs()).row : [{ t: " " }];
	});

	// --- actions ------------------------------------------------------------

	const is = (key: KeyEvent, action: Parameters<KeybindingsManager["matches"]>[1]) => keybindings.matches(key, action);
	const typed = (key: KeyEvent): string | undefined =>
		key.text !== undefined && key.text.length > 0 && !/^(ctrl|alt|super)\+/.test(key.id) ? key.text : undefined;

	const moveOf = (key: KeyEvent): Move | undefined => {
		if (is(key, "tui.select.up")) return -1;
		if (is(key, "tui.select.down")) return 1;
		if (is(key, "tui.select.pageUp")) return "pageUp";
		if (is(key, "tui.select.pageDown")) return "pageDown";
		if (key.id === "home") return "home";
		if (key.id === "end") return "end";
		return undefined;
	};

	const openEdit = (setting: PanelSetting) =>
		edit.set({
			label: `${setting.key}:`,
			buffer: editOf(Array.isArray(setting.value) ? "" : String(setting.value)),
			placeholder: `default ${formatValue(setting.fallback)}`,
			commit(text) {
				return model.set(setting.key, text);
			},
		});

	/** ⏎ on a setting: flip, step, open the list, or edit it in place. */
	const change = (setting: PanelSetting) => {
		switch (setting.kind) {
			case "toggle":
				return run(() => model.set(setting.key, setting.value !== true));
			case "choice":
				return run(() => model.set(setting.key, stepChoice(setting.choices ?? [], setting.value, 1)));
			case "list":
				listKey.set(setting.key);
				listCursor.set(0);
				return;
			default:
				return openEdit(setting);
		}
	};

	const step = (setting: PanelSetting, by: 1 | -1) => {
		if (setting.kind === "choice")
			run(() => model.set(setting.key, stepChoice(setting.choices ?? [], setting.value, by)));
		else if (setting.kind === "toggle") run(() => model.set(setting.key, setting.value !== true));
	};

	const listEnter = (setting: PanelSetting) => {
		const items = untrack(listItems);
		const at = untrack(listCursor);
		const item = items[at];
		if (item === undefined) {
			edit.set({
				label: `add to ${setting.key}:`,
				buffer: editOf(""),
				commit(text) {
					if (!text) throw new Error("Type a value first.");
					if (items.includes(text)) throw new Error(`${text} is already in ${setting.key}.`);
					return model.set(setting.key, [...items, text]);
				},
			});
			return;
		}
		confirm.set({
			question: `Remove ${item} from ${setting.key}?`,
			yes: () =>
				model.set(
					setting.key,
					items.filter((_, i) => i !== at),
				),
		});
	};

	const editKey = (key: KeyEvent, field: Edit) => {
		if (is(key, "tui.select.cancel")) return edit.set(undefined);
		if (is(key, "tui.select.confirm")) return run(() => field.commit(field.buffer.text.trim()), field);
		for (const [action, op, raw] of EDIT_ACTIONS) {
			if (is(key, action) || (raw !== undefined && key.id === raw))
				return edit.set({ ...field, buffer: applyEdit(field.buffer, op) });
		}
		const text = typed(key);
		if (text !== undefined) edit.set({ ...field, buffer: applyEdit(field.buffer, { insert: text }) });
	};

	const confirmKey = (key: KeyEvent, question: Confirm) => {
		const letter = typed(key)?.toLowerCase();
		if (letter === "y" || is(key, "tui.select.confirm")) {
			confirm.set(undefined);
			run(() => question.yes());
		} else if (letter === "n" || is(key, "tui.select.cancel")) confirm.set(undefined);
	};

	const onKey = (key: KeyEvent): boolean => {
		if (key.kind === "release") return false;
		// A change still saving takes no other key but the one that closes the panel.
		if (untrack(busy) && !is(key, "tui.select.cancel")) return true;
		const field = untrack(edit);
		if (field) {
			editKey(key, field);
			return true;
		}
		const question = untrack(confirm);
		if (question) {
			confirmKey(key, question);
			return true;
		}
		const open = untrack(listSetting);
		const move = moveOf(key);
		if (open) {
			if (is(key, "tui.select.cancel") || key.id === "left") listKey.set(undefined);
			else if (move !== undefined)
				listCursor.set(moveIndex(untrack(listCursor), untrack(listItems).length + 1, move, pageRows));
			else if (is(key, "tui.select.confirm")) listEnter(open);
			else if (key.id === "delete" || key.id === "backspace") {
				if (untrack(listCursor) < untrack(listItems).length) listEnter(open);
			} else return true;
			notice.set(undefined);
			return true;
		}
		if (is(key, "tui.select.cancel")) {
			close();
			return true;
		}
		const setting = untrack(selected);
		if (move !== undefined) cursor.set(moveIndex(untrack(cursor), untrack(settings).length, move, pageRows));
		else if (!setting) return true;
		else if (is(key, "tui.select.confirm")) change(setting);
		else if (key.id === "space") step(setting, 1);
		else if (key.id === "right") step(setting, 1);
		else if (key.id === "left") step(setting, -1);
		else if (typed(key)?.toLowerCase() === "r" && isChanged(setting)) run(() => model.reset(setting.key));
		else return true;
		if (move !== undefined || is(key, "tui.select.confirm")) notice.set(undefined);
		return true;
	};

	const onPaste = (paste: PasteEvent): boolean => {
		const field = untrack(edit);
		if (!field) return false;
		edit.set({ ...field, buffer: applyEdit(field.buffer, { insert: paste.text }) });
		return true;
	};

	return jsx("card", {
		head: () => [{ t: model.title, s: "accent strong" }],
		onKey,
		onPaste,
		children: [
			Index({ each: lines, children: (item: () => PanelLine) => textLine(item) }),
			jsx("text", { spans: noticeRow, wrap: "none", truncate: "end" }),
			jsx("rule", {}),
			jsx("text", { spans: hints, wrap: "word" }),
		],
	});
}

/** Open the panel as an overlay until it closes. Returns false, having shown nothing, where omp has no TUI. */
export async function openSettingsPanel(
	ctx: ExtensionCommandContext,
	model: SettingsModel,
	key?: string,
): Promise<boolean> {
	if (!ctx.hasUI) return false;
	try {
		await ctx.ui.custom<void>(
			(ui, _theme, keybindings, done) =>
				settingsPanelNode(model, { keybindings, size: () => ui.size(), ...(key ? { key } : {}) }, () => done()),
			{ overlay: true },
		);
		return true;
	} catch {
		// Hosts without overlays (RPC) reject `custom`: the caller shows the settings as text instead.
		return false;
	}
}
