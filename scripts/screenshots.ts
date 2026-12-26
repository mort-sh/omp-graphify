#!/usr/bin/env bun
// Regenerates the README pictures in docs/images/ (`bun run screenshots`); `--check` writes nothing and fails when a
// picture on disk differs from what omp draws now; `--print` also prints each screen as text. Scene names limit the run.
//
// Every picture is omp's own screen. The script starts the omp this repository is locked to (node_modules/.bin/omp)
// in a pseudo-terminal with this extension loaded, in a throwaway home, on a copy of test/fixtures/project; types one
// prompt; and converts the cells of an @xterm/headless terminal to SVG with scripts/term-svg.ts. Two things stand in
// for the outside world, as scripts/omp-integration.ts does it:
//   - the model is a scripted stand-in on 127.0.0.1 that makes the tool calls each scene lists and then says its line;
//   - graphify is test/fixtures/graphify-replay.ts, which replays what graphify printed for the same commands in the
//     same project (`bun scripts/fixtures.ts` records them, and a test compares them with the installed graphify).
// The script itself draws only the window frame. It changes three things in what omp drew, so that two runs give
// identical files, on macOS and on Linux: the elapsed time omp prints under a shell command is set to 40ms, the one it
// sometimes adds to the command's header is blanked, and the control key reads `Ctrl+` where macOS shows `⌃`. Rows
// above the prompt (omp's banner, with a tip chosen at random) are cut off.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type IBufferCell, Terminal } from "@xterm/headless";
import {
	blank,
	type Cell,
	check,
	FRAME,
	FULL_COLUMNS,
	type Grid,
	gridSvg,
	gridText,
	locate,
	once,
	palette,
	rgb,
	rowText,
	type Style,
} from "./term-svg";

const REPO = join(import.meta.dir, "..");
const OMP = join(REPO, "node_modules", ".bin", "omp");
const REPLAY = join(REPO, "test", "fixtures", "graphify-replay.ts");
/** A fixed place, so the directory omp shows in its status line is the same on every run. */
const PROJECT = "/tmp/pane-app";
const MARKER = ".omp-graphify-screenshots";
const MODEL = "stub-model";
const ROWS = 70;

interface ToolCall {
	name: string;
	arguments: Record<string, unknown>;
}

interface Scene {
	name: string;
	title: string;
	/** What is typed into omp. */
	prompt: string;
	/** Keys sent once the screen shows `until`, each followed by a pause (`\x1b[C` is →); then `after` is waited for. */
	keys?: string[];
	after?: RegExp;
	/** The scripted model's turns: tool calls, then its closing line. */
	replies?: ({ tools: ToolCall[] } | { text: string })[];
	/** Settings of the extension for this scene, beside `bin`. */
	settings?: Record<string, unknown>;
	/** Whether the project already has its graph when omp starts. */
	graph: boolean;
	/**
	 * Where the picture starts. omp shows a prompt in the transcript (default: its row and the padding row above), but
	 * not a slash command: those pictures start at the report's box and carry the command in the window title.
	 */
	from?: string;
	/** The screen is ready once it shows this. */
	until: RegExp;
	/** What the picture must show; each throws with a reason when it does not. */
	expect(grid: Grid): void;
}

// ---------------------------------------------------------------------------------------------- the stand-in model

function startModel(replies: NonNullable<Scene["replies"]>) {
	let turn = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			if (request.method === "GET") return Response.json({ object: "list", data: [{ id: MODEL, object: "model" }] });
			const body = (await request.json()) as { tools?: unknown[]; messages?: unknown[] };
			// omp also asks the model for things that are not turns: a probe without tools, and after each turn a guess
			// at the user's next message, which it shows as ghost text in the editor. Neither takes a scripted reply,
			// and the guess is left empty.
			const aside = !Array.isArray(body.tools) || body.tools.length === 0;
			const guess = JSON.stringify(body.messages?.at(-1) ?? "").includes("<composer-prediction>");
			const reply = guess ? { text: "" } : aside ? { text: "ok" } : (replies[turn++] ?? { text: "" });
			const chunk = (fields: object) =>
				`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: MODEL, ...fields })}\n\n`;
			const delta =
				"tools" in reply
					? {
							role: "assistant",
							tool_calls: reply.tools.map((tool, index) => ({
								index,
								id: `call_${turn}_${index}`,
								type: "function",
								function: { name: tool.name, arguments: JSON.stringify(tool.arguments) },
							})),
						}
					: { role: "assistant", content: reply.text };
			return new Response(
				[
					chunk({ choices: [{ index: 0, delta, finish_reason: null }] }),
					chunk({ choices: [{ index: 0, delta: {}, finish_reason: "tools" in reply ? "tool_calls" : "stop" }] }),
					chunk({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } }),
					"data: [DONE]\n\n",
				].join(""),
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});
	return { port: server.port, stop: () => server.stop(true) };
}

// ---------------------------------------------------------------------------------------------- one omp session

/** The terminal as omp drew it: every cell of the xterm buffer, colours resolved. */
function cells(term: Terminal): Grid {
	const buffer = term.buffer.active;
	return Array.from({ length: term.rows }, (_, y) => {
		const line = buffer.getLine(y);
		return Array.from({ length: term.cols }, (_, x): Cell => {
			const c: IBufferCell | undefined = line?.getCell(x);
			if (!c) return blank();
			let s: Style = {
				fg: c.isFgRGB() ? rgb(c.getFgColor()) : c.isFgPalette() ? palette(c.getFgColor()) : null,
				bg: c.isBgRGB() ? rgb(c.getBgColor()) : c.isBgPalette() ? palette(c.getBgColor()) : null,
				bold: c.isBold() !== 0,
				dim: c.isDim() !== 0,
				italic: c.isItalic() !== 0,
				underline: c.isUnderline() !== 0,
			};
			if (c.isInverse()) s = { ...s, fg: s.bg ?? FRAME.page, bg: s.fg ?? FRAME.text };
			// Width 0 is the right half of a wide character: keep the column, draw nothing.
			return { ...s, ch: c.getWidth() === 0 ? "" : c.getChars() || " " };
		});
	});
}

async function capture(scene: Scene): Promise<Grid> {
	const home = mkdtempSync(join(tmpdir(), "omp-graphify-shots-"));
	const agentDir = join(home, ".omp", "agent");
	const model = startModel(scene.replies ?? []);
	const env = {
		PATH: process.env.PATH ?? "",
		HOME: home,
		USERPROFILE: home,
		PI_CODING_AGENT_DIR: agentDir,
		TERM: "xterm-256color",
		COLORTERM: "truecolor",
		LANG: "C.UTF-8",
		TZ: "UTC",
		DO_NOT_TRACK: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "screenshots",
		GIT_AUTHOR_EMAIL: "screenshots@localhost",
		GIT_COMMITTER_NAME: "screenshots",
		GIT_COMMITTER_EMAIL: "screenshots@localhost",
	};
	let proc: ReturnType<typeof Bun.spawn> | undefined;
	try {
		// The project: the fixture code as a repository with one commit, with or without its graph.
		check(!existsSync(PROJECT) || existsSync(join(PROJECT, MARKER)), `${PROJECT} exists and is not this script's`);
		rmSync(PROJECT, { recursive: true, force: true });
		cpSync(join(REPO, "test", "fixtures", "project"), PROJECT, { recursive: true });
		writeFileSync(join(PROJECT, MARKER), "");
		writeFileSync(join(PROJECT, ".gitignore"), `graphify-out/\n${MARKER}\n`);
		if (scene.graph) {
			mkdirSync(join(PROJECT, "graphify-out"));
			cpSync(join(REPO, "test", "fixtures", "graph.json"), join(PROJECT, "graphify-out", "graph.json"));
		}
		for (const args of [
			["init", "-q", "-b", "main"],
			["add", "."],
			["commit", "-q", "-m", "init"],
		]) {
			const git = Bun.spawnSync(["git", ...args], { cwd: PROJECT, env });
			check(git.exitCode === 0, `git ${args[0]} failed: ${git.stderr.toString()}`);
		}

		mkdirSync(agentDir, { recursive: true });
		writeFileSync(
			join(agentDir, "models.yml"),
			JSON.stringify({
				providers: {
					stub: {
						baseUrl: `http://127.0.0.1:${model.port}/v1`,
						apiKey: "stub",
						api: "openai-completions",
						models: [{ id: MODEL, name: MODEL, contextWindow: 200_000, maxTokens: 8_000 }],
					},
				},
			}),
		);
		writeFileSync(join(agentDir, "config.yml"), JSON.stringify({ startup: { setupWizard: false } }));
		writeFileSync(join(agentDir, "omp-graphify.json"), JSON.stringify({ ...scene.settings, bin: REPLAY }));

		const term = new Terminal({ cols: FULL_COLUMNS, rows: ROWS, allowProposedApi: true });
		let seen = 0;
		proc = Bun.spawn(
			[
				OMP,
				"--model",
				`stub/${MODEL}`,
				"--no-session",
				"--no-title",
				"--auto-approve",
				"-e",
				join(REPO, "src", "extension.ts"),
			],
			{
				cwd: PROJECT,
				env,
				terminal: {
					cols: FULL_COLUMNS,
					rows: ROWS,
					data(_terminal: unknown, data: Uint8Array) {
						seen += data.length;
						term.write(data);
					},
				},
			} as Parameters<typeof Bun.spawn>[1],
		);
		const pty = (proc as unknown as { terminal: { write(data: string): void; close?(): void } }).terminal;
		const drawn = async () => {
			await new Promise<void>(resolve => term.write("", resolve));
			return gridText(cells(term));
		};
		/** Wait until `done` holds and omp has drawn nothing for `quiet` ms. */
		const settle = async (done: (screen: string) => boolean, quiet: number, limit: number) => {
			const end = Date.now() + limit;
			let last = -1;
			let since = Date.now();
			while (Date.now() < end) {
				if (seen !== last) {
					last = seen;
					since = Date.now();
				} else if (Date.now() - since >= quiet && done(await drawn())) return;
				await Bun.sleep(50);
			}
			throw new Error(`${scene.name}: omp never showed ${scene.until}:\n${await drawn()}`);
		};
		await settle(screen => screen.includes(MODEL), 1_000, 30_000);
		for (const char of scene.prompt) {
			pty.write(char);
			await Bun.sleep(10);
		}
		await Bun.sleep(300);
		pty.write("\r");
		await settle(screen => scene.until.test(screen), 1_500, 60_000);
		for (const key of scene.keys ?? []) {
			pty.write(key);
			await Bun.sleep(300);
		}
		if (scene.after) await settle(screen => scene.after!.test(screen), 1_000, 30_000);
		check(term.buffer.active.baseY === 0, `${scene.name}: the screen scrolled; raise ROWS`);
		const grid = cells(term);
		pty.close?.();
		return grid;
	} finally {
		proc?.kill();
		await proc?.exited;
		model.stop();
		rmSync(home, { recursive: true, force: true });
		rmSync(PROJECT, { recursive: true, force: true });
	}
}

// ---------------------------------------------------------------------------------------------- shaping a picture

const isEmpty = (row: Cell[]): boolean => row.every(cell => (cell.ch === " " || cell.ch === "") && !cell.bg);

/** From the scene's first row to the last row omp drew on. */
function crop(grid: Grid, scene: Scene): Grid {
	const at = locate(grid, scene.from ?? scene.prompt)[0];
	check(at, `"${scene.from ?? scene.prompt}" is not on screen:\n${gridText(grid)}`);
	let end = grid.length;
	while (end > 0 && isEmpty(grid[end - 1] as Cell[])) end--;
	return grid.slice(Math.max(0, scene.from ? at.y : at.y - 1), end);
}

/**
 * omp prints how long a shell command took in the footer of its block. Set it to 40ms and keep the block's width, so a
 * picture does not depend on the speed of the machine that drew it.
 */
function steadyDurations(grid: Grid): void {
	for (const row of grid) {
		const clock = row.findIndex(cell => cell.ch === "⏱");
		if (clock < 0) continue;
		let end = clock + 2;
		while (end < row.length && /[0-9.ms]/.test(row[end]?.ch ?? "")) end++;
		const corner = row.findLastIndex(cell => cell.ch === "╯");
		check(end > clock + 2 && corner > end, "a shell block's footer is not shaped as expected");
		const fixed = [..."40ms"].map(ch => ({ ...(row[clock + 2] as Cell), ch }));
		const rule = row[corner - 1] as Cell;
		const change = end - (clock + 2) - fixed.length;
		row.splice(clock + 2, end - (clock + 2), ...fixed);
		const newCorner = corner - change;
		if (change > 0) row.splice(newCorner, 0, ...Array.from({ length: change }, () => ({ ...rule })));
		else if (change < 0) row.splice(newCorner + change, -change);
	}
}

/**
 * omp adds how long a shell command took to its header (`exit 1 · 16ms`) when it took long enough to notice, which
 * depends on the machine. Blank it, so the header reads `exit 1` on every run.
 */
function steadyHeaders(grid: Grid): void {
	for (const row of grid) {
		// One UTF-16 unit per cell (anything wider, and a wide character's right half, as a space): offsets are cells.
		const text = row.map(cell => (cell.ch.length === 1 ? cell.ch : " ")).join("");
		const match = /exit \d+( · \d+(?:\.\d+)?m?s)/.exec(text);
		if (!match) continue;
		const start = match.index + match[0].length - match[1]!.length;
		for (let x = start; x < start + match[1]!.length; x++) row[x] = { ...(row[x] as Cell), ch: " " };
	}
}

/** omp names the control key `⌃` on macOS and `Ctrl+` elsewhere: spell it out, taking the room from the blanks after. */
function steadyKeys(grid: Grid): void {
	for (const row of grid) {
		const at = row.findIndex(cell => cell.ch === "⌃");
		if (at < 0) continue;
		const end = row.findIndex((cell, x) => x > at && cell.ch === "⟧") + 1;
		const spelled = [..."Ctrl+"].map(ch => ({ ...(row[at] as Cell), ch }));
		const extra = spelled.length - 1;
		check(
			end > 0 && row.slice(end, end + extra).every(cell => cell.ch === " "),
			"a control key is not in a button with room after it",
		);
		row.splice(end, extra);
		row.splice(at, 1, ...spelled);
	}
}

const has = (grid: Grid, text: string) => check(locate(grid, text).length > 0, `the picture lacks "${text}"`);
const lacks = (grid: Grid, text: string) => check(locate(grid, text).length === 0, `the picture shows "${text}"`);
/** `text` and `also` appear on the same row. */
function sameRow(grid: Grid, text: string, also: string) {
	const row = rowText(grid, once(grid, text).y).s;
	check(row.includes(also), `"${also}" is not on the row of "${text}": ${row.trim()}`);
}

// ---------------------------------------------------------------------------------------------- scenes

const ANSWER = "The pane is opened by `openPane()` in `src/launch.ts:20`, called from `startApp()`.";
/** omp draws the answer's markdown: the backticks are gone. */
const ANSWER_DRAWN = "The pane is opened by openPane() in src/launch.ts:20, called from startApp().";

const SCENES: Scene[] = [
	{
		name: "hero",
		title: "omp — pane-app",
		prompt: "where does the pane get opened?",
		graph: true,
		replies: [
			{ tools: [{ name: "bash", arguments: { command: 'rg -n "open_pane" src' } }] },
			{ tools: [{ name: "code_graph", arguments: { op: "callers", target: "openPane" } }] },
			{ text: ANSWER },
		],
		until: /called from startApp\(\)\./,
		expect(grid) {
			// The search found nothing, and the graph's suggestion is inside its result.
			has(grid, "(no output)");
			once(grid, "[graphify] Nothing matched, but the code graph has close names:");
			once(grid, "src/launch.ts:20 openPane() (4 uses)");
			// The model then asked the graph, with the name it was given.
			once(grid, "Code graph");
			sameRow(grid, 'op="callers"', 'target="openPane"');
			once(grid, "src/app.ts:5  startApp()");
			once(grid, ANSWER_DRAWN);
			// The box under the prompt shows the graph.
			once(grid, "graphify · assist · 19 nodes · 33 edges · 5 communities");
			once(grid, "up to date · built outside git · 4 code files");
		},
	},
	{
		name: "strict",
		title: "omp — pane-app",
		prompt: "find the code that launches the pane",
		graph: true,
		settings: { mode: "strict", threshold: 2 },
		replies: [
			{ tools: [{ name: "grep", arguments: { pattern: "PaneLauncher" } }] },
			{ tools: [{ name: "grep", arguments: { pattern: "spawnPane" } }] },
			{ tools: [{ name: "grep", arguments: { pattern: "startPane" } }] },
			{ tools: [{ name: "code_graph", arguments: { op: "query", target: "what opens the pane" } }] },
			{ text: ANSWER },
		],
		until: /called from startApp\(\)\./,
		expect(grid) {
			sameRow(grid, "PaneLauncher", "0 matches");
			sameRow(grid, "spawnPane", "0 matches");
			// The third search did not run.
			once(grid, "2 lookups in a row found nothing, so searches are paused.");
			lacks(grid, "startPane 0 matches");
			sameRow(grid, 'op="query"', 'target="what opens the pane"');
			once(grid, "NODE PaneHost [src=src/launch.ts loc=L4 community=PaneHost]");
			once(grid, ANSWER_DRAWN);
		},
	},
	{
		name: "init",
		title: "omp — /graphify init",
		prompt: "/graphify init",
		from: "╭─ graphify · init",
		graph: false,
		until: /hooks install/,
		expect(grid) {
			once(grid, "19 nodes, 33 edges, 5 communities. The code_graph tool is on.");
			once(grid, "Keep it current outside omp too with /graphify hooks install.");
			// The box under the prompt picked the new graph up.
			once(grid, "graphify · assist · 19 nodes · 33 edges · 5 communities");
		},
	},
	{
		name: "status",
		title: "omp — /graphify status",
		prompt: "/graphify status",
		from: "╭─ graphify · up to date",
		graph: true,
		until: /settings\s+~\/\.omp/,
		expect(grid) {
			once(grid, "19 nodes · 33 edges · 5 communities · 4 code files");
			sameRow(grid, "built     ", "outside git");
			once(grid, "not installed · /graphify hooks install");
			once(grid, "assist · threshold 3 · auto turn");
			once(grid, "code_graph as a top-level tool");
			once(grid, "0.9.133");
		},
	},
	{
		name: "panel",
		title: "omp — /graphify",
		prompt: "/graphify",
		from: "╭─ Graphify",
		graph: true,
		until: /update.now/,
		expect(grid) {
			for (const tab of ["Overview", "Settings", "Graph", "Help"]) has(grid, tab);
			once(grid, "up to date");
			once(grid, "19 nodes · 33 edges · 5 communities · 4 code files");
			// The hint row joins each key to its word with a no-break space.
			once(grid, "update\u00a0now");
		},
	},
	{
		name: "panel-graph",
		title: "omp — /graphify, Graph tab",
		prompt: "/graphify",
		from: "╭─ Graphify",
		graph: true,
		until: /update.now/,
		keys: ["\x1b[C", "\x1b[C"],
		after: /most used/,
		expect(grid) {
			once(grid, "largest communities");
			once(grid, "most used");
			has(grid, "openPane()");
			once(grid, "explain");
			once(grid, "callers");
		},
	},
];

// ---------------------------------------------------------------------------------------------- write or check

if (import.meta.main) {
	check(existsSync(OMP), "node_modules/.bin/omp is missing: run bun install");
	const outDir = join(REPO, "docs", "images");
	const checkOnly = process.argv.includes("--check");
	const only = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
	const stale: string[] = [];
	mkdirSync(outDir, { recursive: true });
	for (const scene of SCENES) {
		if (only.length > 0 && !only.includes(scene.name)) continue;
		const captured = await capture(scene);
		if (process.argv.includes("--print")) console.log(`--- ${scene.name}\n${gridText(captured)}`);
		const grid = crop(captured, scene);
		steadyDurations(grid);
		steadyHeaders(grid);
		steadyKeys(grid);
		scene.expect(grid);
		const svg = gridSvg(scene.title, grid);
		const file = join(outDir, `${scene.name}.svg`);
		if (checkOnly) {
			if (!existsSync(file) || readFileSync(file, "utf8") !== svg) stale.push(`docs/images/${scene.name}.svg`);
		} else {
			writeFileSync(file, svg);
			console.log(`wrote docs/images/${scene.name}.svg (${grid.length} rows)`);
		}
	}
	if (stale.length > 0) {
		console.error(`out of date (run \`bun run screenshots\`): ${stale.join(", ")}`);
		process.exit(1);
	}
	if (checkOnly) console.log("pictures are up to date");
	process.exit(0);
}
