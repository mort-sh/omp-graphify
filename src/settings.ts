/**
 * Settings, stored as tab-indented JSON in omp's agent dir. A missing, unreadable or malformed file falls back to the
 * defaults field by field.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@oh-my-pi/pi-coding-agent";
import { MODES, type Mode } from "./guard";

export const AUTOS = ["off", "session", "turn"] as const;
export type Auto = (typeof AUTOS)[number];

export const SURFACES = ["top", "shell"] as const;
export type Surface = (typeof SURFACES)[number];

export interface Settings {
	/** What happens around omp's own searches: nothing, graph-backed help on misses, or that plus a pause after repeated misses. */
	mode: Mode;
	/** Misses in a row before the model is told to stop guessing names. */
	threshold: number;
	/** When the graph is rebuilt in the background: never, when a session starts on a stale graph, or also after turns that edited code. */
	auto: Auto;
	/** `top`: `code_graph` is a top-level tool; `shell`: omp mounts it as a command inside `bash` (needs a restart). */
	surface: Surface;
	/** The graphify executable: a name on PATH or a path. */
	bin: string;
	/** The box under the prompt that shows the graph and how it stands; off leaves the status line. */
	widget: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
	mode: "assist",
	threshold: 3,
	auto: "turn",
	surface: "top",
	bin: "graphify",
	widget: true,
};

export type SettingKey = keyof Settings;
export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as SettingKey[];

export const ENUM_VALUES = { mode: MODES, auto: AUTOS, surface: SURFACES } as const;

export const SETTING_HELP: Record<SettingKey, string> = {
	mode: "off | assist | strict: help when a search finds nothing; strict also pauses searching after repeated misses",
	threshold: "misses in a row (1-20) before the model is told to ask the graph instead",
	auto: "off | session | turn: when the graph is rebuilt in the background",
	surface: "top | shell: code_graph as a top-level tool or as a bash command (applies on restart)",
	bin: "the graphify executable (name on PATH or a path)",
	widget: "on | off: the box under the prompt with the graph and how it stands (off: a status line instead)",
};

/** How a toggle reads in the prompt: `on` or `off`. */
export const TOGGLE_VALUES = ["on", "off"] as const;

export const THRESHOLD_MIN = 1;
export const THRESHOLD_MAX = 20;

export function defaultSettingsPath(): string {
	return path.join(getAgentDir(), "omp-graphify.json");
}

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
	return typeof value === "string" && (values as readonly string[]).includes(value);
}

/** Settings from parsed JSON: every valid field is kept, the rest take their defaults. */
export function normalize(raw: unknown): Settings {
	const settings = { ...DEFAULT_SETTINGS };
	if (typeof raw !== "object" || raw === null) return settings;
	const input = raw as Record<string, unknown>;
	if (oneOf(MODES, input.mode)) settings.mode = input.mode;
	if (oneOf(AUTOS, input.auto)) settings.auto = input.auto;
	if (oneOf(SURFACES, input.surface)) settings.surface = input.surface;
	if (typeof input.threshold === "number" && Number.isInteger(input.threshold)) {
		settings.threshold = Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, input.threshold));
	}
	if (typeof input.bin === "string" && input.bin.trim()) settings.bin = input.bin.trim();
	if (typeof input.widget === "boolean") settings.widget = input.widget;
	return settings;
}

/** Read synchronously: the tool's surface must be known while the extension factory runs. */
export function loadSettings(file: string): Settings {
	try {
		return normalize(JSON.parse(fs.readFileSync(file, "utf8")));
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
}

export function saveSettings(settings: Settings, file: string) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(temp, `${JSON.stringify(settings, null, "\t")}\n`);
	fs.renameSync(temp, file);
}

/** Set one key from the text a user typed; the settings object is changed only when the value is valid. */
export function setSetting(
	settings: Settings,
	key: SettingKey,
	value: string,
): { ok: true } | { ok: false; error: string } {
	const text = value.trim();
	if (key === "threshold") {
		const number = Number(text);
		if (!Number.isInteger(number) || number < THRESHOLD_MIN || number > THRESHOLD_MAX) {
			return { ok: false, error: `threshold must be a whole number from ${THRESHOLD_MIN} to ${THRESHOLD_MAX}` };
		}
		settings.threshold = number;
		return { ok: true };
	}
	if (key === "widget") {
		const on = ["on", "true", "yes"].includes(text.toLowerCase());
		if (!on && !["off", "false", "no"].includes(text.toLowerCase()))
			return { ok: false, error: "widget must be on or off" };
		settings.widget = on;
		return { ok: true };
	}
	if (key === "bin") {
		if (!text) return { ok: false, error: "bin must name the graphify executable" };
		settings.bin = text;
		return { ok: true };
	}
	const values: readonly string[] = ENUM_VALUES[key];
	if (!values.includes(text)) return { ok: false, error: `${key} must be one of: ${values.join(", ")}` };
	(settings as unknown as Record<string, string>)[key] = text;
	return { ok: true };
}
