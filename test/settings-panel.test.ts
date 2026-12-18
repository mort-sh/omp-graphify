/**
 * The shared settings panel (src/settings-panel.ts), painted by pi-tui's test terminal. Shared, byte for byte, like the
 * panel itself; each extension's own wiring is tested with its command.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { UiNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import {
	applyEdit,
	editOf,
	fitView,
	formatValue,
	hintPairs,
	moveIndex,
	type PanelLine,
	type PanelSetting,
	plainKeys,
	type SettingValue,
	type SettingsModel,
	scrollWindow,
	settingsPanelNode,
	settingsView,
	stepChoice,
} from "../src/settings-panel";

const original = currentTheme();
beforeEach(() => setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" })));
afterEach(() => setCurrentTheme(original));

/** A model over a plain object, with the same checks an extension makes. */
function fakeModel(over: Partial<Record<string, SettingValue>> = {}) {
	const defaults: Record<string, SettingValue> = {
		mode: "assist",
		enabled: true,
		threshold: 3,
		bin: "graphify",
		providers: [],
	};
	const values: Record<string, SettingValue> = { ...defaults, ...over };
	const calls: string[] = [];
	const model: SettingsModel = {
		title: "Test settings",
		file: "~/.omp/agent/test.json",
		settings: (): PanelSetting[] => [
			{
				key: "mode",
				kind: "choice",
				choices: ["off", "assist", "strict"],
				value: values.mode!,
				fallback: defaults.mode!,
				summary: "What happens on a miss.",
			},
			{
				key: "enabled",
				kind: "toggle",
				value: values.enabled!,
				fallback: defaults.enabled!,
				summary: "Whether it runs.",
			},
			{
				key: "threshold",
				kind: "number",
				value: values.threshold!,
				fallback: defaults.threshold!,
				summary: "Misses in a row.",
				accepts: "1 to 20",
				restart: true,
			},
			{ key: "bin", kind: "text", value: values.bin!, fallback: defaults.bin!, summary: "The executable." },
			{
				key: "providers",
				kind: "list",
				value: values.providers!,
				fallback: defaults.providers!,
				summary: "Providers to price.",
				addLabel: "add a provider…",
			},
		],
		set(key, value) {
			calls.push(`set ${key} ${JSON.stringify(value)}`);
			if (key === "threshold") {
				const n = Number(value);
				if (!Number.isInteger(n) || n < 1 || n > 20)
					throw new Error("threshold must be a whole number from 1 to 20");
				values[key] = n;
			} else values[key] = value;
			return `${key} set to ${formatValue(values[key]!)}`;
		},
		reset(key) {
			calls.push(`reset ${key}`);
			values[key] = defaults[key]!;
			return `${key} reset`;
		},
	};
	return { model, values, calls };
}

function open(model: SettingsModel, columns = 80, rows = 40) {
	let closed = 0;
	const node = settingsPanelNode(model, { size: () => ({ columns, rows }) }, () => closed++) as UiNode;
	const term = createTestTerminal(() => ({ dock: node }), { columns, rows, theme: currentTheme() });
	term.focus(node);
	const lines = () => {
		term.render();
		return term
			.screen()
			.filter(row => row.trim().length > 0)
			.map(row => row.replaceAll("\u00a0", " "));
	};
	return { term, lines, screen: () => lines().join("\n"), closed: () => closed };
}

/** Async changes settle on the next microtasks. */
const settle = () => Bun.sleep(1);

test("every setting is a row with its value; the selected one's summary, default and file are under them", () => {
	const { model } = fakeModel({ mode: "strict" });
	const panel = open(model);
	const screen = panel.screen();
	expect(screen).toContain("Test settings");
	for (const key of ["mode", "enabled", "threshold", "bin", "providers"]) expect(screen).toContain(key);
	expect(screen).toContain("strict");
	expect(screen).toContain("What happens on a miss.");
	expect(screen).toContain("default assist");
	expect(screen).toContain("~/.omp/agent/test.json");
	expect(screen).toMatch(/r reset/);
	panel.term.dispose();
});

test("enter steps a choice, left and right step it either way, space flips a toggle", async () => {
	const { model, values } = fakeModel();
	const panel = open(model);
	panel.term.press("enter");
	await settle();
	expect(values.mode).toBe("strict");
	panel.term.press("right");
	await settle();
	expect(values.mode).toBe("off");
	panel.term.press("left");
	await settle();
	expect(values.mode).toBe("strict");
	expect(panel.screen()).toContain("mode set to strict");
	panel.term.press("down");
	panel.term.press("space");
	await settle();
	expect(values.enabled).toBe(false);
	panel.term.dispose();
});

test("a typed value is saved on enter; a rejected one keeps the field open with the error", async () => {
	const { model, values } = fakeModel();
	const panel = open(model);
	panel.term.press("down");
	panel.term.press("down");
	panel.term.press("enter");
	expect(panel.screen()).toContain("threshold:");
	panel.term.press("backspace");
	panel.term.type("99");
	panel.term.press("enter");
	await settle();
	expect(values.threshold).toBe(3);
	expect(panel.screen()).toContain("threshold must be a whole number from 1 to 20");
	expect(panel.screen()).toContain("typing goes to the field");
	for (let i = 0; i < 2; i++) panel.term.press("backspace");
	panel.term.type("7");
	panel.term.press("enter");
	await settle();
	expect(values.threshold).toBe(7);
	expect(panel.screen()).not.toContain("typing goes to the field");
	expect(panel.screen()).toContain("Takes effect after omp restarts.");
	panel.term.dispose();
});

test("escape leaves a field without saving, then closes the panel", async () => {
	const { model, calls } = fakeModel();
	const panel = open(model);
	panel.term.press("end");
	panel.term.press("up");
	panel.term.press("enter");
	panel.term.type("x");
	panel.term.press("escape");
	await settle();
	expect(calls).toEqual([]);
	expect(panel.closed()).toBe(0);
	panel.term.press("escape");
	expect(panel.closed()).toBe(1);
	panel.term.dispose();
});

test("a list opens on enter: its last row adds an item, enter on an item asks before removing it", async () => {
	const { model, values } = fakeModel({ providers: ["a"] });
	const panel = open(model);
	panel.term.press("end");
	panel.term.press("enter");
	expect(panel.screen()).toContain("add a provider…");
	panel.term.press("down");
	panel.term.press("enter");
	panel.term.type("b");
	panel.term.press("enter");
	await settle();
	expect(values.providers).toEqual(["a", "b"]);
	panel.term.press("home");
	panel.term.press("enter");
	expect(panel.screen()).toContain("Remove a from providers?");
	panel.term.type("y");
	await settle();
	expect(values.providers).toEqual(["b"]);
	panel.term.press("escape");
	expect(panel.closed()).toBe(0);
	expect(panel.screen()).toContain("threshold");
	panel.term.dispose();
});

test("r resets a changed setting and does nothing on one at its default", async () => {
	const { model, values, calls } = fakeModel({ bin: "/opt/graphify" });
	const panel = open(model);
	panel.term.type("r");
	await settle();
	expect(calls).toEqual([]);
	panel.term.press("end");
	panel.term.press("up");
	panel.term.type("r");
	await settle();
	expect(values.bin).toBe("graphify");
	expect(calls).toEqual(["reset bin"]);
	panel.term.dispose();
});

test("the panel fits narrow and short terminals without overflowing a row", () => {
	const { model } = fakeModel({ providers: ["one", "two", "three"] });
	for (const [columns, rows] of [
		[120, 40],
		[40, 12],
		[24, 9],
	] as const) {
		const panel = open(model, columns, rows);
		panel.term.render();
		for (const row of panel.term.rows()) expect(visibleWidth(row)).toBeLessThanOrEqual(columns);
		expect(panel.lines().length).toBeLessThanOrEqual(rows);
		panel.term.dispose();
	}
});

test("pure helpers: values, choices, cursor moves, editing and hints", () => {
	expect(formatValue(true)).toBe("on");
	expect(formatValue([])).toBe("(none)");
	expect(formatValue(["a", "b"])).toBe("a, b");
	expect(formatValue("")).toBe("(none)");
	expect(stepChoice(["a", "b", "c"], "c", 1)).toBe("a");
	expect(stepChoice(["a", "b", "c"], "a", -1)).toBe("c");
	expect(stepChoice(["a", "b"], "zzz", 1)).toBe("a");
	expect(moveIndex(0, 5, -1, 3)).toBe(0);
	expect(moveIndex(0, 5, "pageDown", 3)).toBe(3);
	expect(moveIndex(2, 5, "end", 3)).toBe(4);
	expect(applyEdit(editOf("hello world"), "deleteWordBackward")).toEqual({ text: "hello ", caret: 6 });
	expect(applyEdit({ text: "ac", caret: 1 }, { insert: "b" })).toEqual({ text: "abc", caret: 2 });
	expect(hintPairs("settings", plainKeys).map(p => p[1])).toEqual(["move", "edit", "close"]);
	expect(scrollWindow([1, 1, 1, 1, 1, 1], 4, 5, 0)).toEqual({ start: 3, end: 6, above: 3, below: 0 });
	const view = settingsView({}, fakeModel().model.settings(), 0);
	const fitted = fitView(view, 6, 0, (_: PanelLine) => 1);
	expect(fitted.lines).toHaveLength(6);
});
