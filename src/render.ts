/**
 * The terminal surfaces, drawn like omp-software-factory's: the widget under the prompt, the `/graphify` panel and the
 * cards `/graphify` posts in the transcript. pi-tui nodes over the pure content of ui.ts and panel.ts; glyphs, key
 * labels and cell widths are read inside accessors from the live theme, so a theme or symbol-preset switch repaints
 * them. Rows never wrap unless they are prose; the painter cuts them to the width.
 */
import {
	type ExtensionCommandContext,
	formatKeyHint,
	getKeybindings,
	type KeybindingsManager,
} from "@oh-my-pi/pi-coding-agent";
import {
	type Accessor,
	computed,
	Index,
	type JSXNode,
	type KeyEvent,
	type PasteEvent,
	Show,
	signal,
	untrack,
} from "@oh-my-pi/pi-tui";
import { jsx } from "@oh-my-pi/pi-tui/jsx-runtime";
import { visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import {
	graphView,
	helpView,
	type Notice,
	overviewActions,
	overviewView,
	PANEL_TABS,
	type PanelActions,
	type PanelData,
	type PanelTab,
	selectableCount,
	settingsTabView,
	tabHints,
	tabLabels,
} from "./panel";
import {
	applyEdit,
	type EditBuffer,
	type EditOp,
	editLine,
	editOf,
	fitView,
	formatValue,
	type Glyphs,
	hintPairs,
	hintRow,
	isChanged,
	type Measure,
	type Move,
	moveIndex,
	noticeLine,
	type PanelKeys,
	type PanelLine,
	type PanelSetting,
	type PanelView,
	type Row,
	stepChoice,
} from "./settings-panel";
import {
	type GraphView,
	type StatusData,
	sep,
	statusHead,
	statusRows,
	statusTone,
	type WidgetContent,
	widgetContent,
} from "./ui";

/** Glyph lookup over the live theme's symbol preset, plus its ellipsis. */
export function themeGlyphs(): Glyphs {
	const theme = currentTheme();
	return key => (key === "ellipsis" ? theme.symbols.ellipsis : theme.symbols.symbol(key));
}

/** Terminal cell width (wide glyphs take two cells). */
export const cells: Measure = text => visibleWidth(text);

const plainOf = (row: Row): string => row.map(span => span.t).join("");

function line(row: Accessor<Row>): JSXNode {
	return jsx("text", { spans: row, wrap: "none", truncate: "end" });
}

function panelLine(item: Accessor<PanelLine>): JSXNode {
	return jsx("text", {
		spans: () => item().row,
		wrap: () => (item().fit === "wrap" ? "word" : "none"),
		truncate: () => (item().fit === "wrap" ? undefined : "end"),
	});
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

/** The widget under the prompt: install `factory` once per session, then feed it with `update`. */
export interface WidgetMount {
	/** Passed to `ctx.ui.setWidget`; returns the widget node. */
	readonly factory: () => JSXNode;
	update(view: GraphView): void;
}

/**
 * omp's rounded box: the graph's facts in the top edge, how it stands inside, the border in the warning tone while
 * it is behind the code and in the error tone after a failed update.
 */
export function widgetNode(view: Accessor<GraphView | undefined>): JSXNode {
	const content = computed<WidgetContent | undefined>(() => {
		const current = view();
		return current ? widgetContent(current, themeGlyphs(), cells) : undefined;
	});
	// One blank row first: the host gives widgets under the prompt no gap, and the box would touch the one above it.
	return jsx("col", {
		children: [
			jsx("text", { text: " " }),
			jsx("card", {
				head: () => content()?.header ?? [],
				tone: () => content()?.tone,
				children: [Index({ each: () => content()?.rows ?? [], children: (row: Accessor<Row>) => line(row) })],
			}),
		],
	});
}

export function createWidget(): WidgetMount {
	const view = signal<GraphView | undefined>(undefined);
	return {
		factory: () => widgetNode(view),
		update: next => view.set(next),
	};
}

// ---------------------------------------------------------------------------
// Transcript cards
// ---------------------------------------------------------------------------

/** What a posted `/graphify` result carries in `details`: the status facts, or a titled block of text. */
export type OutputDetails =
	| { kind: "status"; data: StatusData }
	| { kind: "text"; title: string; text: string; tone?: "warning" | "error" };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A result card: `graphify · <head>` in the top edge, its rows inside, the border in the result's tone. */
export function outputCardNode(head: Accessor<Row>, rows: Accessor<PanelLine[]>, tone?: Accessor<string | undefined>) {
	return jsx("card", {
		head: () => [{ t: "graphify", s: "accent strong" }, { t: sep(themeGlyphs()), s: "dim" }, ...head()],
		tone: () => tone?.(),
		children: [Index({ each: rows, children: (item: Accessor<PanelLine>) => panelLine(item) })],
	});
}

/** The card for a posted `/graphify` result, or undefined (omp's plain card) for details this version cannot read. */
export function renderOutputMessage(details: unknown): JSXNode | undefined {
	if (!isRecord(details)) return undefined;
	if (details.kind === "status" && isRecord(details.data)) {
		const data = details.data as unknown as StatusData;
		return outputCardNode(
			() => statusHead(data, themeGlyphs()),
			() => statusRows(data, themeGlyphs(), cells).map(row => ({ row })),
			() => statusTone(data),
		);
	}
	if (details.kind === "text" && typeof details.title === "string" && typeof details.text === "string") {
		// The head already says graphify: a report's own `graphify:` prefix would say it twice.
		const text = details.text.replace(/^graphify:\s*/, "");
		const tone = details.tone === "warning" || details.tone === "error" ? details.tone : undefined;
		return outputCardNode(
			() => [
				{ t: details.title as string, s: tone === "error" ? "error" : tone === "warning" ? "warning" : "text" },
			],
			() => text.split("\n").map(row => ({ row: [{ t: row || " ", s: "text" }], fit: "wrap" as const })),
			() => tone,
		);
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// The /graphify panel
// ---------------------------------------------------------------------------

/** Key labels from the live keymap and symbol preset. */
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

export interface PanelOptions {
	/** The tab the panel opens on. */
	tab?: PanelTab;
	/** The commands, one per line, for the Help tab. */
	help: string;
	keybindings?: KeybindingsManager;
	/** The terminal's size (`ui.size()`, reactive); without it the panel takes the height its content needs. */
	size?: () => { readonly columns: number; readonly rows: number };
}

/** Terminal rows the panel leaves free for the host's chrome around an overlay. */
const SCREEN_MARGIN = 1;
/** Cells the card's frame takes from each row (`│ ` and ` │`). */
const FRAME_CELLS = 4;

interface Edit {
	label: string;
	buffer: EditBuffer;
	placeholder?: string;
	commit(text: string): string | undefined;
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

const failure = (error: unknown): Notice => ({
	text: error instanceof Error ? error.message : String(error),
	tone: "error",
});

/**
 * The panel: tabs (Overview, Settings, Graph, Help) over one frame, as `/factory` draws its own. ←→ switch tabs,
 * ↑↓ move, ⏎ acts on the selected row; the cancel key closes once nothing is being edited.
 */
export function panelNode(
	actions: PanelActions,
	initial: PanelData,
	options: PanelOptions,
	close: () => void,
): JSXNode {
	const keybindings = options.keybindings ?? getKeybindings();
	const data = signal<PanelData>(initial);
	const tab = signal<PanelTab>(options.tab ?? "overview");
	const cursors = signal<Record<PanelTab, number>>({ overview: 0, settings: 0, graph: 0, help: 0 });
	const notice = signal<Notice | undefined>(undefined);
	const edit = signal<Edit | undefined>(undefined);
	const busy = signal<string | undefined>(undefined);
	const scrolled = signal(0);
	// Not reactive: where each view's window starts, the body rows last shown (a page), the tallest panel so far.
	const tops = new Map<string, number>();
	let pageRows = 5;
	let stableRows = 0;
	let closed = false;

	const glyphs = () => themeGlyphs();
	const keys = () => panelKeys(keybindings);
	const finish = () => {
		closed = true;
		close();
	};

	const clamp = (next: PanelData) => {
		cursors.update(all => {
			const out = { ...all };
			for (const t of PANEL_TABS) out[t.id] = Math.min(all[t.id], Math.max(0, selectableCount(t.id, next) - 1));
			return out;
		});
	};
	const reload = async () => {
		try {
			const next = await actions.load();
			if (closed) return;
			data.set(next);
			clamp(next);
		} catch (error) {
			notice.set(failure(error));
		}
	};
	/** A settings change applies at once; the panel shows the new values straight away and the rest after a reload. */
	const settle = (outcome: string | undefined) => {
		notice.set(outcome ? { text: outcome, tone: "success" } : undefined);
		void reload();
	};
	const attempt = (change: () => string | undefined) => {
		try {
			settle(change());
		} catch (error) {
			notice.set(failure(error));
		}
	};

	// --- what is on screen ---------------------------------------------------

	const columns = () => options.size?.().columns;
	const contentWidth = () => Math.max(8, (columns() ?? 200) - FRAME_CELLS);
	const heightOf = (item: PanelLine): number =>
		item.fit === "wrap" ? Math.max(1, wrap(plainOf(item.row), contentWidth()).length) : 1;

	const viewOf = (which: PanelTab): PanelView => {
		const g = glyphs();
		const d = data();
		const at = cursors()[which];
		switch (which) {
			case "overview":
				return overviewView(d, at, g, cells);
			case "settings":
				return settingsTabView(d, at, actions.settingsFile, g, cells);
			case "graph":
				return graphView(d, at, g, cells);
			case "help":
				return helpView(options.help, keys(), g);
		}
	};

	const extras = (): PanelLine[] => {
		const field = edit();
		return field
			? [
					{ row: [{ t: " " }] },
					editLine(field.label, field.buffer, contentWidth(), field.placeholder, glyphs(), cells),
				]
			: [];
	};

	const hints = computed<Row>(() => {
		const k = keys();
		if (edit()) return hintRow(hintPairs("edit", k), glyphs());
		return hintRow(tabHints(tab(), data(), cursors()[tab()], k), glyphs());
	});

	const tabStrip = computed(() => tabLabels(tab(), contentWidth(), cells));

	/** Rows around the content: the frame, the tab strip and its rule, the notice row, the rule and the hint row. */
	const chromeRows = (withRules: boolean): number =>
		2 +
		(tabStrip().fits ? 1 : 2) +
		1 +
		(withRules ? 2 : 0) +
		Math.max(1, wrap(plainOf(hints()), contentWidth()).length);
	/** On a short terminal the two rules give their rows to the list. */
	const compact = computed(() => {
		const size = options.size?.();
		return size !== undefined && size.rows - SCREEN_MARGIN - chromeRows(true) < 7;
	});

	const lines = computed<PanelLine[]>(() => {
		const view = viewOf(tab());
		const withExtras: PanelView = { ...view, foot: [...view.foot, ...extras()] };
		const size = options.size?.();
		scrolled();
		const top = tops.get(tab()) ?? 0;
		if (!size) return fitView(withExtras, undefined, top, heightOf, glyphs()).lines;
		const room = Math.max(2, size.rows - SCREEN_MARGIN - chromeRows(!compact()));
		// One height while the panel is open: the tallest of the tabs but Help (which scrolls), never shrinking.
		const natural = (v: PanelView) => [...v.head, ...v.body, ...v.foot].reduce((n, l) => n + heightOf(l), 0);
		const others = PANEL_TABS.filter(t => t.id !== "help").map(t => natural(untrack(() => viewOf(t.id))));
		const tallest = Math.max(tab() === "help" ? 0 : natural(withExtras), ...others);
		stableRows = Math.min(room, Math.max(stableRows, tallest));
		const fitted = fitView(withExtras, stableRows, top, heightOf, glyphs());
		tops.set(tab(), fitted.top);
		pageRows = Math.max(1, stableRows - 2);
		return fitted.lines;
	});

	const noticeRow = computed<Row>(() => {
		const working = busy();
		if (working) return noticeLine({ text: working, tone: "info" }, glyphs()).row;
		const current = notice();
		return current ? noticeLine(current, glyphs()).row : [{ t: " " }];
	});

	// --- keys ----------------------------------------------------------------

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

	const move = (to: Move) => {
		const which = tab();
		if (which === "help") {
			// Help has no cursor: keys scroll its window (the window clamps itself at the end).
			const current = tops.get("help") ?? 0;
			const next =
				to === "home"
					? 0
					: to === "end"
						? Number.MAX_SAFE_INTEGER
						: to === "pageUp"
							? current - pageRows
							: to === "pageDown"
								? current + pageRows
								: current + to;
			tops.set("help", Math.max(0, next));
			scrolled.update(n => n + 1);
			return;
		}
		const count = selectableCount(which, data());
		cursors.update(all => ({ ...all, [which]: moveIndex(all[which], count, to, pageRows) }));
	};

	const switchTab = (by: 1 | -1) => {
		const index = PANEL_TABS.findIndex(t => t.id === tab());
		tab.set(PANEL_TABS[(index + by + PANEL_TABS.length) % PANEL_TABS.length]!.id);
		notice.set(undefined);
	};

	/** An overview action: graph builds and updates run while the panel stays open, the rest are quick. */
	const runAction = (index: number) => {
		const action = overviewActions(data())[index];
		if (!action || busy()) return;
		const ellipsis = glyphs()("ellipsis") || "…";
		const working: Partial<Record<string, string>> = {
			update: `rebuilding the graph${ellipsis}`,
			init: `building the graph${ellipsis}`,
			"hooks-install": `installing git hooks${ellipsis}`,
			"hooks-uninstall": `removing git hooks${ellipsis}`,
		};
		busy.set(working[action.id]);
		void actions.run(action.id).then(
			async outcome => {
				await reload();
				busy.set(undefined);
				if (!closed) notice.set(outcome);
			},
			error => {
				busy.set(undefined);
				notice.set(failure(error));
			},
		);
	};

	const openEdit = (setting: PanelSetting) =>
		edit.set({
			label: `${setting.key}:`,
			buffer: editOf(Array.isArray(setting.value) ? "" : String(setting.value)),
			placeholder: `default ${formatValue(setting.fallback)}`,
			commit: text => actions.set(setting.key, text),
		});

	const changeSetting = (setting: PanelSetting, by: 1 | -1, enter: boolean) => {
		if (setting.kind === "toggle") return attempt(() => actions.set(setting.key, setting.value !== true));
		if (setting.kind === "choice")
			return attempt(() => actions.set(setting.key, stepChoice(setting.choices ?? [], setting.value, by)));
		if (enter) openEdit(setting);
	};

	const editKey = (key: KeyEvent, field: Edit) => {
		if (is(key, "tui.select.cancel")) return edit.set(undefined);
		if (is(key, "tui.select.confirm")) {
			try {
				const outcome = field.commit(field.buffer.text.trim());
				edit.set(undefined);
				settle(outcome);
			} catch (error) {
				// A rejected value keeps the field open for another try.
				notice.set(failure(error));
			}
			return;
		}
		for (const [action, op, raw] of EDIT_ACTIONS) {
			if (is(key, action) || (raw !== undefined && key.id === raw))
				return edit.set({ ...field, buffer: applyEdit(field.buffer, op) });
		}
		const text = typed(key);
		if (text !== undefined) edit.set({ ...field, buffer: applyEdit(field.buffer, { insert: text }) });
	};

	const onKey = (key: KeyEvent): boolean => {
		if (key.kind === "release") return false;
		try {
			const field = untrack(edit);
			if (field) {
				editKey(key, field);
				return true;
			}
			if (is(key, "tui.select.cancel")) {
				finish();
				return true;
			}
			const which = untrack(tab);
			const at = untrack(cursors)[which];
			const d = untrack(data);
			const to = moveOf(key);
			if (to !== undefined) {
				move(to);
				notice.set(undefined);
				return true;
			}
			if (key.id === "right" || key.id === "tab" || key.id === "left" || key.id === "shift+tab") {
				switchTab(key.id === "right" || key.id === "tab" ? 1 : -1);
				return true;
			}
			const confirm = is(key, "tui.select.confirm");
			const letter = typed(key)?.toLowerCase();
			switch (which) {
				case "overview":
					if (confirm) runAction(at);
					break;
				case "settings": {
					const setting = d.settings[at];
					if (!setting) break;
					if (confirm) changeSetting(setting, 1, true);
					else if (key.id === "space") changeSetting(setting, 1, false);
					else if (letter === "r" && isChanged(setting)) attempt(() => actions.reset(setting.key));
					break;
				}
				case "graph": {
					const hub = d.status.view ? d.hubs[at] : undefined;
					if (!hub) break;
					if (confirm || letter === "c") {
						actions.lookup(confirm ? "explain" : "callers", hub.label);
						finish();
					}
					break;
				}
				case "help":
					break;
			}
			return true;
		} catch (error) {
			notice.set(failure(error));
			return true;
		}
	};

	const onPaste = (paste: PasteEvent): boolean => {
		const field = untrack(edit);
		if (!field) return false;
		edit.set({ ...field, buffer: applyEdit(field.buffer, { insert: paste.text }) });
		return true;
	};

	return jsx("card", {
		head: () => [{ t: "Graphify", s: "accent strong" }],
		onKey,
		onPaste,
		children: [
			jsx("tabs", { items: () => tabStrip().labels, active: tab }),
			Show({ when: () => !compact(), children: jsx("rule", {}) }),
			Index({ each: lines, children: (item: Accessor<PanelLine>) => panelLine(item) }),
			jsx("text", { spans: noticeRow, wrap: "none", truncate: "end" }),
			Show({ when: () => !compact(), children: jsx("rule", {}) }),
			jsx("text", { spans: hints, wrap: "word" }),
		],
	});
}

/** Open the panel as an overlay until it closes. Returns false, having shown nothing, where omp has no TUI. */
export async function showPanel(
	ctx: ExtensionCommandContext,
	actions: PanelActions,
	initial: PanelData,
	options: PanelOptions,
): Promise<boolean> {
	if (!ctx.hasUI) return false;
	try {
		await ctx.ui.custom<void>(
			(ui, _theme, keybindings, done) =>
				panelNode(actions, initial, { keybindings, size: () => ui.size(), ...options }, () => done()),
			{ overlay: true },
		);
		return true;
	} catch {
		// Hosts without overlays (RPC) reject `custom`: the caller reports as text instead.
		return false;
	}
}

export type { PanelSetting };
