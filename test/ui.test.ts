/** What the status line, the widget and the status card say (src/ui.ts), with and without the theme's glyphs. */
import { expect, test } from "bun:test";
import { GraphIndex } from "../src/graph";
import {
	type GraphView,
	plural,
	type StatusData,
	statusHead,
	statusRows,
	statusText,
	statusTone,
	widgetContent,
	widgetLines,
} from "../src/ui";
import { fixtureRaw } from "./helpers";

const glyphs = (key: string) =>
	(
		({
			"status.success": "✓",
			"status.warning": "▲",
			"status.error": "✘",
			"status.running": "⟳",
			"status.pending": "○",
			"status.disabled": "⊘",
			"sep.dot": " · ",
			ellipsis: "…",
		}) as Record<string, string>
	)[key] ?? "";

const text = (row: readonly { t: string }[]) => row.map(span => span.t).join("");

const view = (over: Partial<GraphView> = {}): GraphView => ({
	size: { nodes: 2115, edges: 6527, communities: 109, files: 112, builtAt: "0b9af5c0123456789" },
	freshness: "fresh",
	dirty: [],
	mode: "assist",
	threshold: 3,
	auto: "turn",
	...over,
});

test("the status line names the mode, the size and how the graph stands, with a glyph when the theme has one", () => {
	expect(statusText(view())).toBe("graphify: assist · 2,115 nodes · 109 communities");
	expect(statusText(view(), glyphs)).toBe("✓ graphify: assist · 2,115 nodes · 109 communities");
	expect(statusText(view({ freshness: "stale", dirty: ["a.ts", "b.ts"] }), glyphs)).toBe(
		"▲ graphify: assist · 2,115 nodes · stale, 2 edited files",
	);
	expect(statusText(view({ freshness: "stale" }))).toBe("graphify: assist · 2,115 nodes · stale");
	expect(statusText(view({ freshness: "updating" }), glyphs)).toBe("⟳ graphify: assist · 2,115 nodes · updating…");
	expect(statusText(view({ freshness: "failed", reason: "boom" }), glyphs)).toBe(
		"✘ graphify: assist · 2,115 nodes · update failed",
	);
	expect(statusText(view({ mode: "off" }), glyphs)).toStartWith("⊘ graphify: off");
	expect(plural(1, "community", "communities")).toBe("1 community");
});

test("the widget's top edge carries the facts; its rows say how the graph stands and what it has not seen", () => {
	const fresh = widgetContent(view(), glyphs);
	expect(text(fresh.header)).toBe("graphify · assist · 2,115 nodes · 6,527 edges · 109 communities");
	expect(fresh.rows.map(text)).toEqual(["✓ up to date · built at 0b9af5c · 112 code files"]);
	expect(fresh.tone).toBeUndefined();

	const stale = widgetContent(
		view({
			freshness: "stale",
			reason: "2 files edited since the last update",
			dirty: ["a.ts", "b.ts", "c.ts", "d.ts"],
		}),
		glyphs,
	);
	expect(text(stale.header)).toEndWith(" · stale");
	expect(stale.rows.map(text)).toEqual([
		"▲ 2 files edited since the last update · updates after this turn",
		"  edited a.ts, b.ts, c.ts +1",
	]);
	expect(stale.tone).toBe("warning");
	expect(text(widgetContent(view({ freshness: "stale", auto: "off" })).rows[0]!)).toEndWith(
		"/graphify update rebuilds it",
	);

	const failed = widgetContent(view({ freshness: "failed", reason: "graphify update timed out" }), glyphs);
	expect(failed.rows.map(text)).toEqual(["✘ the last update failed: graphify update timed out"]);
	expect(failed.tone).toBe("error");
	expect(widgetContent(view({ freshness: "updating" }), glyphs).rows.map(text)).toEqual(["⟳ rebuilding the graph…"]);
	expect(widgetLines(view())).toEqual([
		"graphify · assist · 2,115 nodes · 6,527 edges · 109 communities",
		"  up to date · built at 0b9af5c · 112 code files",
	]);
});

test("the status card lists the graph, hooks, rule, mode, tool, version and files", () => {
	const data: StatusData = {
		version: "graphify 0.9.131",
		view: view(),
		output: "~/p/graphify-out",
		hooks: false,
		rule: true,
		surface: "top",
		settingsFile: "~/.omp/agent/omp-graphify.json",
	};
	expect(statusRows(data, glyphs).map(text)).toEqual([
		"graph     ✓ up to date",
		"size      2,115 nodes · 6,527 edges · 109 communities · 112 code files",
		"built     at 0b9af5c",
		"hooks     not installed · /graphify hooks install",
		"rule      on",
		"mode      assist · threshold 3 · auto turn",
		"tool      code_graph as a top-level tool",
		"graphify  0.9.131",
		"output    ~/p/graphify-out",
		"settings  ~/.omp/agent/omp-graphify.json",
	]);
	expect(text(statusHead(data, glyphs))).toBe("up to date · 2,115 nodes");
	expect(statusTone(data)).toBeUndefined();

	const missing: StatusData = { rule: false, surface: "shell", settingsFile: "s.json" };
	expect(statusRows(missing, glyphs).map(text)).toContain("graphify  ✘ not installed · uv tool install graphifyy");
	expect(statusRows(missing, glyphs).map(text)[0]).toBe("graph     ○ none yet · /graphify init builds it");
	expect(text(statusHead(missing))).toBe("graphify is not installed");
	expect(statusTone(missing)).toBe("error");
	expect(statusTone({ ...data, view: view({ freshness: "stale" }) })).toBe("warning");
});

test("the index names its largest communities and the symbols the code uses most", async () => {
	const index = new GraphIndex(await fixtureRaw());
	const communities = index.communities();
	expect(communities.length).toBe(5);
	expect(communities[0]!.nodes).toBeGreaterThanOrEqual(communities.at(-1)!.nodes);
	expect(communities.map(c => c.name)).toContain("PaneHost");
	const hubs = index.hubs(3);
	expect(hubs[0]).toMatchObject({ label: "openPane()", file: "src/launch.ts", uses: 4 });
	expect(hubs.every(hub => hub.kind === "symbol" && hub.uses > 0)).toBe(true);
	expect(index.hubs(2)).toHaveLength(2);
});
