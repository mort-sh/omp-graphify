/**
 * The `/graphify` panel (src/panel.ts, src/render.ts) painted by pi-tui's test terminal, and the widget and cards drawn
 * the same way: tabs, the keys on each tab, and that no painted row is wider than the terminal.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { JSXNode, UiNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { HELP } from "../src/commands";
import { type OverviewAction, type PanelActions, type PanelData, tabLabels } from "../src/panel";
import { createWidget, panelNode, renderOutputMessage } from "../src/render";
import type { GraphView, StatusData } from "../src/ui";

const original = currentTheme();
beforeEach(() => setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" })));
afterEach(() => setCurrentTheme(original));

const view: GraphView = {
	size: { nodes: 2115, edges: 6527, communities: 109, files: 112, builtAt: "0b9af5c0123" },
	freshness: "fresh",
	dirty: [],
	mode: "assist",
	threshold: 3,
	auto: "turn",
};

const status: StatusData = {
	version: "graphify 0.9.131",
	view,
	output: "~/p/graphify-out",
	hooks: false,
	rule: false,
	surface: "top",
	settingsFile: "~/.omp/agent/omp-graphify.json",
};

function rig(over: Partial<PanelData> = {}) {
	const calls: string[] = [];
	const values: Record<string, string | number | boolean> = { mode: "assist", threshold: 3, widget: true };
	const data = (): PanelData => ({
		status,
		settings: [
			{
				key: "mode",
				kind: "choice",
				value: values.mode!,
				fallback: "assist",
				choices: ["off", "assist", "strict"],
				summary: "What happens on a miss.",
			},
			{ key: "threshold", kind: "number", value: values.threshold!, fallback: 3, summary: "Misses in a row." },
			{ key: "widget", kind: "toggle", value: values.widget!, fallback: true, summary: "The box." },
		],
		communities: [{ name: "PaneHost", nodes: 312, files: 14 }],
		hubs: [
			{ name: "openPane", label: "openPane()", file: "src/launch.ts", line: 20, kind: "symbol", uses: 14 },
			{ name: "Guard", label: "Guard", file: "src/guard.ts", line: 3, kind: "symbol", uses: 9 },
		],
		...over,
	});
	const actions: PanelActions = {
		settingsFile: "~/.omp/agent/omp-graphify.json",
		load: async () => data(),
		run: async (action: OverviewAction) => {
			calls.push(`run ${action}`);
			return { text: `${action} done`, tone: "success" };
		},
		lookup: (op, label) => void calls.push(`${op} ${label}`),
		set(key, value) {
			if (key === "threshold" && !/^\d+$/.test(String(value))) throw new Error("threshold must be a whole number");
			values[key] = key === "threshold" ? Number(value) : (value as string | boolean);
			calls.push(`set ${key} ${String(value)}`);
			return `${key} set to ${String(value)}`;
		},
		reset(key) {
			values[key] = { mode: "assist", threshold: 3, widget: true }[key] as string | number | boolean;
			calls.push(`reset ${key}`);
			return `${key} reset`;
		},
	};
	return { actions, data, calls };
}

function open(r: ReturnType<typeof rig>, options: { tab?: "settings" | "graph" | "help"; columns?: number } = {}) {
	const columns = options.columns ?? 90;
	let closed = 0;
	const node = panelNode(
		r.actions,
		r.data(),
		{ help: HELP, size: () => ({ columns, rows: 30 }), ...(options.tab ? { tab: options.tab } : {}) },
		() => closed++,
	) as UiNode;
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows: 30, theme: currentTheme() });
	term.focus(node);
	const screen = () => {
		term.render();
		for (const row of term.rows()) expect(visibleWidth(row)).toBeLessThanOrEqual(columns);
		return term
			.screen()
			.filter(row => row.trim().length > 0)
			.map(row => row.replaceAll("\u00a0", " "))
			.join("\n");
	};
	return { term, screen, closed: () => closed };
}

const settle = () => Bun.sleep(1);

function paint(node: JSXNode, columns: number): string[] {
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows: 20, theme: currentTheme() });
	try {
		term.render();
		for (const row of term.rows()) expect(visibleWidth(row)).toBeLessThanOrEqual(columns);
		return term.screen().filter(row => row.trim().length > 0);
	} finally {
		term.dispose();
	}
}

test("the overview lists the graph's facts; enter runs the selected row's action and the panel stays open", async () => {
	const r = rig();
	const panel = open(r);
	const screen = panel.screen();
	for (const tab of ["Overview", "Settings", "Graph", "Help"]) expect(screen).toContain(tab);
	expect(screen).toContain("❯ graph     ✓ up to date");
	expect(screen).toContain("2,115 nodes · 6,527 edges · 109 communities · 112 code files");
	expect(screen).toContain("hooks     not installed");
	expect(screen).toContain("⏎ update now");
	panel.term.press("enter");
	await settle();
	expect(r.calls).toEqual(["run update"]);
	expect(panel.screen()).toContain("update done");
	panel.term.press("down");
	expect(panel.screen()).toContain("⏎ install hooks");
	panel.term.press("down");
	expect(panel.screen()).toContain("⏎ turn the rule on");
	panel.term.press("down");
	panel.term.press("enter");
	await settle();
	expect(r.calls.at(-1)).toBe("run mode");
	expect(panel.closed()).toBe(0);
	panel.term.press("escape");
	expect(panel.closed()).toBe(1);
	panel.term.dispose();
});

test("without a graph the overview offers to build one", async () => {
	const r = rig({ status: { ...status, view: undefined, hooks: undefined } });
	const panel = open(r);
	expect(panel.screen()).toMatch(/❯ graph {5}\S+ none yet/);
	expect(panel.screen()).toContain("⏎ build the graph");
	panel.term.press("enter");
	await settle();
	expect(r.calls).toEqual(["run init"]);
	panel.term.press("right");
	panel.term.press("right");
	expect(panel.screen()).toContain("No graph yet.");
	panel.term.dispose();
});

test("left and right switch tabs; the settings tab steps a choice, flips a toggle, edits a number and resets", async () => {
	const r = rig();
	const panel = open(r);
	panel.term.press("right");
	expect(panel.screen()).toContain("What happens on a miss.");
	panel.term.press("enter");
	await settle();
	expect(r.calls.at(-1)).toBe("set mode strict");
	expect(panel.screen()).toContain("mode set to strict");
	expect(panel.screen()).toContain("r reset");
	panel.term.press("r");
	await settle();
	expect(r.calls.at(-1)).toBe("reset mode");

	panel.term.press("down");
	panel.term.press("enter");
	panel.term.press("backspace");
	panel.term.press("x");
	panel.term.press("enter");
	expect(panel.screen()).toContain("threshold must be a whole number");
	panel.term.press("backspace");
	panel.term.press("7");
	panel.term.press("enter");
	await settle();
	expect(r.calls.at(-1)).toBe("set threshold 7");

	panel.term.press("down");
	panel.term.press("space");
	await settle();
	expect(r.calls.at(-1)).toBe("set widget false");
	panel.term.press("left");
	expect(panel.screen()).toContain("❯ graph");
	panel.term.dispose();
});

test("the graph tab lists communities and the most used symbols; enter explains one and closes", () => {
	const r = rig();
	const panel = open(r, { tab: "graph" });
	const screen = panel.screen();
	expect(screen).toContain("largest communities");
	expect(screen).toContain("PaneHost  312 nodes · 14 files");
	expect(screen).toContain("❯ openPane()  14 uses · src/launch.ts:20");
	expect(screen).toContain("⏎ explain · c callers");
	panel.term.press("down");
	panel.term.press("c");
	expect(r.calls).toEqual(["callers Guard"]);
	expect(panel.closed()).toBe(1);
	panel.term.dispose();

	const again = rig();
	const other = open(again, { tab: "graph" });
	other.term.press("enter");
	expect(again.calls).toEqual(["explain openPane()"]);
	other.term.dispose();
});

test("help lists the commands and scrolls; every tab fits a narrow terminal", () => {
	const r = rig();
	const panel = open(r, { tab: "help" });
	expect(panel.screen()).toContain("/graphify init [--hooks]");
	expect(panel.screen()).toContain("↑↓ scroll");
	panel.term.dispose();
	for (const tab of ["settings", "graph", "help"] as const) open(rig(), { tab, columns: 36 }).screen();
	expect(tabLabels("overview", 20).labels.map(t => t.label)).toEqual(["Overview", "Set", "Gra", "?"]);
	expect(tabLabels("overview", 80).labels.map(t => t.label)).toEqual(["Overview", "Settings", "Graph", "Help"]);
});

test("the widget is a box with the facts in its top edge and the border in the warning tone while stale", () => {
	for (const columns of [100, 60, 30]) {
		const widget = createWidget();
		widget.update({
			...view,
			freshness: "stale",
			reason: "1 file edited since the last update",
			dirty: ["src/a.ts"],
		});
		const rows = paint(widget.factory(), columns);
		expect(rows).toHaveLength(4);
		expect(rows[0]).toStartWith("╭─ graphify");
		expect(rows[3]).toStartWith("╰");
	}
	const widget = createWidget();
	widget.update(view);
	expect(paint(widget.factory(), 100).join("\n")).toContain("✓ up to date · built at 0b9af5c · 112 code files");
});

test("status and text reports are cards titled graphify; unknown details fall back to omp's own card", () => {
	const card = paint(renderOutputMessage({ kind: "status", data: status })!, 90).join("\n");
	expect(card).toContain("╭─ graphify · up to date · 2,115 nodes");
	expect(card).toContain("graphify  0.9.131");
	const text = paint(
		renderOutputMessage({ kind: "text", title: "update", text: "graphify: Rebuilt: 19 nodes\nsecond line" })!,
		90,
	);
	expect(text[0]).toContain("graphify · update");
	expect(text[1]).toContain("Rebuilt: 19 nodes");
	expect(text[1]).not.toContain("graphify:");
	expect(renderOutputMessage(undefined)).toBeUndefined();
	expect(renderOutputMessage({ kind: "other" })).toBeUndefined();
});
