import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { DEFAULT_SETTINGS, loadSettings, normalize, saveSettings, setSetting } from "../src/settings";
import { cleanup, tempDir } from "./helpers";

afterEach(cleanup);

test("a missing or malformed file gives the defaults", async () => {
	const dir = await tempDir();
	expect(loadSettings(path.join(dir, "none.json"))).toEqual(DEFAULT_SETTINGS);
	fs.writeFileSync(path.join(dir, "bad.json"), "{ not json");
	expect(loadSettings(path.join(dir, "bad.json"))).toEqual(DEFAULT_SETTINGS);
	expect(DEFAULT_SETTINGS).toEqual({
		mode: "assist",
		threshold: 3,
		auto: "turn",
		surface: "top",
		bin: "graphify",
		widget: true,
	});
});

test("normalize keeps each valid field and defaults the rest", () => {
	expect(
		normalize({ mode: "strict", threshold: 99, auto: "never", surface: "shell", bin: "  /opt/graphify " }),
	).toEqual({
		mode: "strict",
		threshold: 20,
		auto: "turn",
		surface: "shell",
		bin: "/opt/graphify",
		widget: true,
	});
	expect(normalize({ threshold: 2.5, bin: "" })).toEqual(DEFAULT_SETTINGS);
	expect(normalize({ threshold: 0 }).threshold).toBe(1);
	expect(normalize("strict")).toEqual(DEFAULT_SETTINGS);
	expect(normalize(null)).toEqual(DEFAULT_SETTINGS);
});

test("settings round-trip through a real file, creating its directory", async () => {
	const file = path.join(await tempDir(), "agent", "omp-graphify.json");
	const settings = { ...DEFAULT_SETTINGS, mode: "strict" as const, threshold: 5 };
	saveSettings(settings, file);
	expect(loadSettings(file)).toEqual(settings);
	expect(fs.readFileSync(file, "utf8")).toContain('\n\t"mode": "strict",\n');
	expect(fs.readdirSync(path.dirname(file))).toEqual(["omp-graphify.json"]);
});

test("setSetting changes a key only for a valid value", () => {
	const settings = { ...DEFAULT_SETTINGS };
	expect(setSetting(settings, "mode", " strict ")).toEqual({ ok: true });
	expect(setSetting(settings, "threshold", "5")).toEqual({ ok: true });
	expect(setSetting(settings, "auto", "session")).toEqual({ ok: true });
	expect(setSetting(settings, "surface", "shell")).toEqual({ ok: true });
	expect(setSetting(settings, "bin", "/opt/bin/graphify")).toEqual({ ok: true });
	expect(settings).toEqual({
		mode: "strict",
		threshold: 5,
		auto: "session",
		surface: "shell",
		bin: "/opt/bin/graphify",
		widget: true,
	});

	expect(setSetting(settings, "mode", "loud")).toEqual({
		ok: false,
		error: "mode must be one of: off, assist, strict",
	});
	expect(setSetting(settings, "threshold", "0").ok).toBe(false);
	expect(setSetting(settings, "threshold", "2.5").ok).toBe(false);
	expect(setSetting(settings, "threshold", "many").ok).toBe(false);
	expect(setSetting(settings, "bin", "  ").ok).toBe(false);
	expect(settings.mode).toBe("strict");
	expect(settings.threshold).toBe(5);
});
