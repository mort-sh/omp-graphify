#!/usr/bin/env bun
// term-svg: terminal cells to a framed, GitHub-safe SVG. Vendor this file into a project's `scripts/` and import it
// from `scripts/screenshots.ts`; it has no dependencies beyond Bun.
//
// Generalised from the screenshot scripts of mort-sh/omp-sidebar-extension (grid of cells, one <text> per word,
// background runs as <rect>, vertical frame rules as lines, Nerd Font icons as outlines) and mort-sh/omp-worktrunk-
// extension (ANSI to SVG). Geometry and colours are theirs: 8.4 px cells, 20 px rows, 14 px text, 18 px padding,
// 34 px title bar, omp's `dark` theme. A grid of 92 columns comes out 809 px wide.
//
// Module:  import { ansiGrid, gridSvg, put, box, once, expectOnRow } from "./term-svg";
// CLI:     bun term-svg.ts [--in file] [--out file.svg] [--title text] [--cols 92] [--rows n] [--no-wrap]
//          (reads ANSI from stdin without --in; writes the SVG to stdout without --out)

// ---------------------------------------------------------------------------------------------- geometry and palette

export const CELL_WIDTH = 8.4;
export const LINE_HEIGHT = 20;
export const FONT_SIZE = 14;
export const PADDING = 18;
export const TITLE_BAR = 34;
export const TITLE_SIZE = 12;
export const FONT_FAMILY =
	"ui-monospace, SFMono-Regular, 'Cascadia Mono', 'JetBrains Mono', Menlo, Consolas, monospace";
/** Columns of a full-width picture: ceil(92 * 8.4 + 2 * 18) = 809 px, the width READMEs show pictures at. */
export const FULL_COLUMNS = 92;

/** Colours of omp's `dark` theme that the frame and script-drawn chrome need; cells carry their own. */
export const FRAME = {
	page: "#18181e",
	titleBar: "#121212",
	border: "#3d424a",
	text: "#d7dae0",
	dim: "#8f97a5",
	accent: "#febc38",
	toolOk: "#161a1f",
	toolError: "#291d1d",
	userMessage: "#1f2329",
};
export type Frame = typeof FRAME;

/** The window buttons in the title bar: close, minimise, zoom. */
export const DOTS = ["#ff5f57", "#febc2e", "#28c840"];

/** xterm's default 16 colours, for SGR 30-37, 90-97 and 256-colour indexes 0-15. */
export const BASIC = [
	"#000000",
	"#cd0000",
	"#00cd00",
	"#cdcd00",
	"#0000ee",
	"#cd00cd",
	"#00cdcd",
	"#e5e5e5",
	"#7f7f7f",
	"#ff0000",
	"#00ff00",
	"#ffff00",
	"#5c5cff",
	"#ff00ff",
	"#00ffff",
	"#ffffff",
];
const LEVELS = [0, 95, 135, 175, 215, 255];

export const round = (n: number): number => Math.round(n * 10) / 10;
export const hex = (r: number, g: number, b: number): string =>
	`#${[r, g, b]
		.map(v =>
			Math.max(0, Math.min(255, v | 0))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
/** A packed 0xRRGGBB number (what @xterm/headless returns for RGB cells) as `#rrggbb`. */
export const rgb = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;

/** The xterm 256-colour palette entry `n`. */
export function palette(n: number): string {
	if (n < 16) return BASIC[n] ?? "#000000";
	if (n < 232) {
		const i = n - 16;
		return hex(LEVELS[Math.floor(i / 36)] ?? 0, LEVELS[Math.floor(i / 6) % 6] ?? 0, LEVELS[i % 6] ?? 0);
	}
	const v = 8 + (n - 232) * 10;
	return hex(v, v, v);
}

// ---------------------------------------------------------------------------------------------- grid

/** `fg` / `bg` null means the frame's text colour / the page. Colours are lower-case `#rrggbb`. */
export type Style = {
	fg: string | null;
	bg: string | null;
	bold: boolean;
	dim: boolean;
	italic: boolean;
	underline: boolean;
};
/** `ch` is one grapheme; "" is the right half of a wide character (the column stays, nothing is drawn). */
export type Cell = Style & { ch: string };
export type Grid = Cell[][];

export const PLAIN: Style = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false };
export const style = (over: Partial<Style> = {}): Style => ({ ...PLAIN, ...over });
export const blank = (): Cell => ({ ...PLAIN, ch: " " });
export const emptyGrid = (cols: number, rows: number): Grid =>
	Array.from({ length: rows }, () => Array.from({ length: cols }, blank));

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Terminal width of one grapheme: 0 (combining), 1, or 2 (CJK, emoji). */
export const cellWidth = (grapheme: string): number => Math.min(2, Bun.stringWidth(grapheme));

/** Writes `text` at column `x` of row `y`; wide characters take two cells. Text past the row's end is dropped. */
export function put(g: Grid, x: number, y: number, text: string, over: Partial<Style> = {}): void {
	const row = g[y];
	if (!row) return;
	const s = style(over);
	let col = x;
	for (const { segment } of segmenter.segment(text)) {
		const w = cellWidth(segment);
		if (w === 0 || col + w > row.length) {
			col += w;
			continue;
		}
		row[col] = { ...s, ch: segment };
		if (w === 2) row[col + 1] = { ...s, ch: "" };
		col += w;
	}
}

/** A rounded box-drawing frame. */
export function box(g: Grid, x: number, y: number, width: number, height: number, colour: string): void {
	put(g, x, y, `╭${"─".repeat(width - 2)}╮`, { fg: colour });
	put(g, x, y + height - 1, `╰${"─".repeat(width - 2)}╯`, { fg: colour });
	for (let i = 1; i < height - 1; i++) {
		put(g, x, y + i, "│", { fg: colour });
		put(g, x + width - 1, y + i, "│", { fg: colour });
	}
}

/** Sets the background of a rectangle of cells, keeping their characters and foregrounds. */
export function fill(g: Grid, x: number, y: number, width: number, height: number, bg: string): void {
	for (let r = y; r < y + height; r++)
		for (let c = x; c < x + width; c++) {
			const cell = g[r]?.[c];
			if (cell) cell.bg = bg;
		}
}

/** Stand-in for omp's prompt editor: a rounded box with an accent `›` and dim text. */
export function promptBox(g: Grid, x: number, y: number, width: number, text: string, frame: Frame = FRAME): void {
	box(g, x, y, width, 3, frame.border);
	put(g, x + 2, y + 1, "›", { fg: frame.accent });
	put(g, x + 4, y + 1, text, { fg: frame.dim });
}

/** Word wrap at `width` columns (words longer than `width` stay whole). */
export function wrap(text: string, width: number): string[] {
	const out: string[] = [];
	for (const word of text.split(" ")) {
		const last = out.at(-1);
		if (last !== undefined && Bun.stringWidth(last) + 1 + Bun.stringWidth(word) <= width)
			out[out.length - 1] = `${last} ${word}`;
		else out.push(word);
	}
	return out;
}

/** `left`, a one-column vertical rule in the frame's border colour, then `right` (as the hero's host + product). */
export function beside(left: Grid, right: Grid, frame: Frame = FRAME): Grid {
	const rows = Math.max(left.length, right.length);
	const lw = left[0]?.length ?? 0;
	const rw = right[0]?.length ?? 0;
	return Array.from({ length: rows }, (_, y) => [
		...(left[y] ?? Array.from({ length: lw }, blank)),
		{ ...blank(), ch: "│", fg: frame.border },
		...(right[y] ?? Array.from({ length: rw }, blank)),
	]);
}

/** `top` above `bottom`, padded to the wider of the two. */
export function stack(top: Grid, bottom: Grid): Grid {
	const cols = Math.max(top[0]?.length ?? 0, bottom[0]?.length ?? 0);
	return [...top, ...bottom].map(row => [...row, ...Array.from({ length: cols - row.length }, blank)]);
}

// ---------------------------------------------------------------------------------------------- ANSI to grid

export type AnsiOptions = {
	/** Terminal width in columns. Default {@link FULL_COLUMNS}. */
	cols?: number;
	/** Exact height. More output than this is an error, so a picture never drops content silently. */
	rows?: number;
	/** Continue an over-long line on the next row as a terminal does (default), or drop the rest. */
	wrap?: boolean;
	tabSize?: number;
	/** Colours that inverse video swaps in for a default foreground or background. */
	frame?: Frame;
};

/**
 * Lays ANSI text out on a grid the way a terminal with autowrap would: SGR colours and attributes (16, 256 and
 * truecolor, `;` and `:` forms; bold, dim, italic, underline, inverse, their resets), `\n`, `\r`, `\t`, `\b`.
 * Other CSI and OSC sequences (cursor moves, erase, OSC 8 links) are consumed and draw nothing. Wide characters take
 * two cells; combining marks join the previous cell.
 */
export function ansiGrid(text: string, options: AnsiOptions = {}): Grid {
	const cols = options.cols ?? FULL_COLUMNS;
	const autowrap = options.wrap ?? true;
	const tabSize = options.tabSize ?? 8;
	const frame = options.frame ?? FRAME;
	const lines: Cell[][] = [];
	const rowAt = (y: number): Cell[] => {
		while (lines.length <= y) lines.push(Array.from({ length: cols }, blank));
		return lines[y] as Cell[];
	};
	let sgr = { ...PLAIN, inverse: false };
	let x = 0;
	let y = 0;
	let pendingRow = false;

	const resolved = (): Style => {
		const { inverse, ...s } = sgr;
		return inverse ? { ...s, fg: s.bg ?? frame.page, bg: s.fg ?? frame.text } : s;
	};
	const writeText = (chunk: string): void => {
		for (const { segment } of segmenter.segment(chunk)) {
			const w = cellWidth(segment);
			if (w === 0) {
				const prev = x > 0 ? rowAt(y)[x - 1] : undefined;
				if (prev && prev.ch !== "") prev.ch += segment;
				continue;
			}
			if (x + w > cols) {
				if (!autowrap) continue;
				y++;
				x = 0;
			}
			const row = rowAt(y);
			const s = resolved();
			row[x] = { ...s, ch: segment };
			if (w === 2) row[x + 1] = { ...s, ch: "" };
			x += w;
			pendingRow = true;
		}
	};

	let i = 0;
	let textStart = 0;
	const flush = (end: number) => {
		if (end > textStart) writeText(text.slice(textStart, end));
	};
	while (i < text.length) {
		const code = text.charCodeAt(i);
		if (code >= 0x20 && code !== 0x7f && code !== 0x9b) {
			i++;
			continue;
		}
		flush(i);
		if (code === 0x1b || code === 0x9b) {
			const csi = code === 0x9b || text[i + 1] === "[";
			if (csi) {
				let j = i + (code === 0x9b ? 1 : 2);
				while (j < text.length && !/[\x40-\x7e]/.test(text[j] as string)) j++;
				if (text[j] === "m") sgr = applySgr(sgr, text.slice(i + (code === 0x9b ? 1 : 2), j));
				i = j + 1;
			} else if (text[i + 1] === "]" || text[i + 1] === "P" || text[i + 1] === "_" || text[i + 1] === "^") {
				// OSC / DCS / APC / PM: up to BEL or ST (ESC \).
				let j = i + 2;
				while (j < text.length && text[j] !== "\x07" && !(text[j] === "\x1b" && text[j + 1] === "\\")) j++;
				i = text[j] === "\x07" ? j + 1 : j + 2;
			} else if (text[i + 1] !== undefined && "()*+".includes(text[i + 1] as string)) i += 3;
			else i += 2;
		} else {
			if (code === 0x0a) {
				y++;
				x = 0;
				pendingRow = false;
			} else if (code === 0x0d) x = 0;
			else if (code === 0x09) x = Math.min(cols - 1, (Math.floor(x / tabSize) + 1) * tabSize);
			else if (code === 0x08) x = Math.max(0, x - 1);
			i++;
		}
		textStart = i;
	}
	flush(text.length);

	const used = Math.max(lines.length, pendingRow || x > 0 ? y + 1 : y, 1);
	const rows = options.rows ?? used;
	if (used > rows) throw new Error(`the output has ${used} rows, more than the ${rows} asked for`);
	rowAt(rows - 1);
	return lines.slice(0, rows);
}

type Sgr = Style & { inverse: boolean };

/** One SGR parameter string (between `ESC [` and `m`) applied to `s`. */
function applySgr(s: Sgr, params: string): Sgr {
	const groups =
		params === "" ? [[0]] : params.split(";").map(p => p.split(":").map(v => (v === "" ? -1 : Number(v))));
	let out = { ...s };
	for (let i = 0; i < groups.length; i++) {
		const [raw = 0, ...sub] = groups[i] as number[];
		const code = raw < 0 ? 0 : raw;
		if (code === 38 || code === 48 || code === 58) {
			let colour: string | null = null;
			if (sub.length > 0) {
				if (sub[0] === 5) colour = palette(sub[1] ?? 0);
				else if (sub[0] === 2) {
					const [r, g, b] = sub.length >= 5 ? sub.slice(2, 5) : sub.slice(1, 4);
					colour = hex(r ?? 0, g ?? 0, b ?? 0);
				}
			} else {
				const mode = groups[i + 1]?.[0];
				if (mode === 5) {
					colour = palette(groups[i + 2]?.[0] ?? 0);
					i += 2;
				} else if (mode === 2) {
					colour = hex(groups[i + 2]?.[0] ?? 0, groups[i + 3]?.[0] ?? 0, groups[i + 4]?.[0] ?? 0);
					i += 4;
				}
			}
			if (code === 38) out.fg = colour;
			else if (code === 48) out.bg = colour;
		} else if (code === 0) out = { ...PLAIN, inverse: false };
		else if (code === 1) out.bold = true;
		else if (code === 2) out.dim = true;
		else if (code === 3) out.italic = true;
		else if (code === 4) out.underline = sub[0] !== 0;
		else if (code === 7) out.inverse = true;
		else if (code === 21) out.underline = true;
		else if (code === 22) out = { ...out, bold: false, dim: false };
		else if (code === 23) out.italic = false;
		else if (code === 24) out.underline = false;
		else if (code === 27) out.inverse = false;
		else if (code >= 30 && code <= 37) out.fg = BASIC[code - 30] ?? null;
		else if (code === 39) out.fg = null;
		else if (code >= 40 && code <= 47) out.bg = BASIC[code - 40] ?? null;
		else if (code === 49) out.bg = null;
		else if (code >= 90 && code <= 97) out.fg = BASIC[code - 90 + 8] ?? null;
		else if (code >= 100 && code <= 107) out.bg = BASIC[code - 100 + 8] ?? null;
	}
	return out;
}

// ---------------------------------------------------------------------------------------------- assertions

export function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`screenshots: ${message}`);
}

/** The text of a grid row and the column of each of its UTF-16 code units. */
export function rowText(g: Grid, y: number): { s: string; cols: number[] } {
	let s = "";
	const cols: number[] = [];
	g[y]?.forEach((c, x) => {
		for (let k = 0; k < c.ch.length; k++) cols.push(x);
		s += c.ch;
	});
	return { s, cols };
}

/** The grid as plain text, one line per row, trailing spaces trimmed: for debugging a scene. */
export const gridText = (g: Grid): string => g.map((_, y) => rowText(g, y).s.trimEnd()).join("\n");

/** Every place `needle` occurs in the grid, as the column of its first character and the row. */
export function locate(g: Grid, needle: string): { x: number; y: number }[] {
	const hits: { x: number; y: number }[] = [];
	for (let y = 0; y < g.length; y++) {
		const { s, cols } = rowText(g, y);
		for (let i = s.indexOf(needle); i >= 0; i = s.indexOf(needle, i + 1)) hits.push({ x: cols[i] ?? 0, y });
	}
	return hits;
}

/** Where `needle` occurs; fails unless it occurs exactly once. */
export function once(g: Grid, needle: string): { x: number; y: number } {
	const hits = locate(g, needle);
	check(hits.length === 1, `expected "${needle}" exactly once in the grid, found ${hits.length}`);
	return hits[0] as { x: number; y: number };
}

/** The row of `text` (found once) also contains `also`. */
export function expectOnRow(g: Grid, text: string, also: string): void {
	const { y } = once(g, text);
	check(rowText(g, y).s.includes(also), `the "${text}" row lacks "${also}": ${rowText(g, y).s.trimEnd()}`);
}

/** Every cell of `text` (found once) has a foreground from `colors` (any case). */
export function expectColors(g: Grid, text: string, colors: Iterable<string>, what = "colour"): void {
	const allowed = new Set([...colors].map(c => c.toLowerCase()));
	const { x, y } = once(g, text);
	const row = g[y] ?? [];
	let col = x;
	for (const { segment } of segmenter.segment(text)) {
		const fg = row[col]?.fg;
		check(
			fg && allowed.has(fg.toLowerCase()),
			`${what}: "${segment}" of "${text}" has fg ${fg}, outside its palette`,
		);
		col += Math.max(1, cellWidth(segment));
	}
}

// ---------------------------------------------------------------------------------------------- SVG

/** Icon outlines for Private Use Area characters, in font units with y down and the baseline at 0. */
export type GlyphSource = {
	unitsPerEm: number;
	ascender: number;
	descender: number;
	outline(cp: number): { d: string; advance: number } | undefined;
};

/** A {@link GlyphSource} over the JSON layout of omp-sidebar-extension's `scripts/nerd-glyphs.json`. */
export function glyphsFromJson(file: {
	unitsPerEm: number;
	ascender: number;
	descender: number;
	glyphs: Record<string, { d: string; advance: number }>;
}): GlyphSource {
	return { ...file, outline: cp => file.glyphs[cp.toString(16)] };
}

/** The Private Use Area planes icon fonts (Nerd Fonts, Powerline) draw in. */
export const isPua = (cp: number): boolean => (cp >= 0xe000 && cp <= 0xf8ff) || cp >= 0xf0000;

/** A rounded background behind whole rows, as omp-worktrunk-extension draws its tool blocks: inset 10 px from the
 * window's sides, reaching 6 px above the first row and below the last. Leave a blank row between two panels. */
export type Panel = { row: number; rows: number; fill: string };

export type SvgOptions = {
	frame?: Frame;
	/** Outlines for icon-font characters. Without it, a grid holding one is an error: GitHub would show tofu. */
	glyphs?: GlyphSource;
	panels?: Panel[];
};

/**
 * How wide an icon followed by a blank cell is drawn, in cells: terminals with a Nerd Font let the icon overflow into
 * that blank cell (kitty, Ghostty, WezTerm, Windows Terminal), so the pictures do the same.
 */
export const ICON_GROW = 1.3;

export const escapeXml = (s: string): string =>
	s
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

function attrs(s: Style, frame: Frame): string {
	const a: string[] = [`fill="${s.fg ?? frame.text}"`];
	if (s.dim) a.push('opacity="0.6"');
	if (s.bold) a.push('font-weight="700"');
	if (s.italic) a.push('font-style="italic"');
	if (s.underline) a.push('text-decoration="underline"');
	return a.join(" ");
}

type Run = { x: number; cells: Cell[]; s: Style };
const sameStyle = (a: Style, b: Style): boolean =>
	a.fg === b.fg &&
	a.bg === b.bg &&
	a.bold === b.bold &&
	a.dim === b.dim &&
	a.italic === b.italic &&
	a.underline === b.underline;

function runs(row: Cell[]): Run[] {
	const out: Run[] = [];
	row.forEach((c, x) => {
		const { ch: _, ...s } = c;
		const last = out.at(-1);
		if (last && sameStyle(last.s, s)) last.cells.push(c);
		else out.push({ x, cells: [c], s });
	});
	return out;
}

/** The terminal window: rounded page, title bar with window buttons and a centred title, cells, 1 px border. */
export function gridSvg(title: string, g: Grid, options: SvgOptions = {}): string {
	const frame = options.frame ?? FRAME;
	const glyphs = options.glyphs;
	const cols = g[0]?.length ?? 0;
	const width = Math.ceil(cols * CELL_WIDTH + PADDING * 2);
	const height = Math.ceil(TITLE_BAR + PADDING * 2 + g.length * LINE_HEIGHT);
	const isRule = (c: Cell): boolean => c.ch === "│" && c.fg === frame.border;
	const isIcon = (c: Cell): boolean => c.ch !== "" && isPua(c.ch.codePointAt(0) ?? 0);
	const bgs: string[] = [];
	const rules: string[] = [];
	const texts: string[] = [];
	const icons: string[] = [];
	const used = new Set<number>();

	const iconWidth = (row: Cell[], x: number, src: GlyphSource): number => {
		const next = row[x + 1];
		const room = next && next.ch === " " && next.bg === row[x]?.bg;
		const maxWidth = (LINE_HEIGHT * src.unitsPerEm) / (src.ascender - src.descender);
		return round(Math.min(room ? ICON_GROW * CELL_WIDTH : CELL_WIDTH, maxWidth));
	};

	g.forEach((row, y) => {
		const top = TITLE_BAR + PADDING + y * LINE_HEIGHT;
		row.forEach((c, x) => {
			if (isRule(c))
				rules.push(
					`<rect x="${round(PADDING + (x + 0.5) * CELL_WIDTH - 0.5)}" y="${top}" width="1" height="${LINE_HEIGHT}" fill="${frame.border}"/>`,
				);
			if (isIcon(c)) {
				const cp = c.ch.codePointAt(0) ?? 0;
				check(glyphs?.outline(cp), `U+${cp.toString(16).toUpperCase()} is an icon-font character with no outline`);
				used.add(cp);
				icons.push(
					`<use href="#nf-${cp.toString(16)}" transform="translate(${round(PADDING + x * CELL_WIDTH)} ${top + LINE_HEIGHT / 2}) scale(${iconWidth(row, x, glyphs as GlyphSource)})" fill="${c.fg ?? frame.text}"${c.dim ? ' opacity="0.6"' : ""}/>`,
				);
			}
		});
		for (const run of runs(row.map(c => (isRule(c) ? { ...c, ch: " " } : c)))) {
			if (run.s.bg)
				bgs.push(
					`<rect x="${round(PADDING + run.x * CELL_WIDTH)}" y="${top}" width="${round(run.cells.length * CELL_WIDTH)}" height="${LINE_HEIGHT}" fill="${run.s.bg}"/>`,
				);
			// Each word is its own <text>, pinned to its column with textLength: a font that draws a glyph wider than
			// the cell (arrows, box drawing) cannot push the rest of the run out of line, and spaces draw nothing.
			let word = 0;
			for (let i = 0; i <= run.cells.length; i++) {
				const cell = run.cells[i];
				if (i < run.cells.length && cell && cell.ch !== " " && !isIcon(cell)) continue;
				if (i > word) {
					const text = run.cells
						.slice(word, i)
						.map(c => c.ch)
						.join("");
					texts.push(
						`<text x="${round(PADDING + (run.x + word) * CELL_WIDTH)}" y="${top + FONT_SIZE}" textLength="${round((i - word) * CELL_WIDTH)}" ${attrs(run.s, frame)}>${escapeXml(text)}</text>`,
					);
				}
				word = i + 1;
			}
		}
	});

	const iconDef = (cp: number, src: GlyphSource): string => {
		const o = src.outline(cp) as { d: string; advance: number };
		const s = 1 / o.advance;
		return `<path id="nf-${cp.toString(16)}" transform="matrix(${s} 0 0 ${s} 0 ${((src.ascender + src.descender) / 2) * s})" d="${o.d}"/>`;
	};
	const dots = DOTS.map((c, i) => `<circle cx="${20 + i * 18}" cy="${TITLE_BAR / 2}" r="5.5" fill="${c}"/>`).join("");
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">`,
		`<rect width="${width}" height="${height}" rx="10" fill="${frame.page}"/>`,
		`<path d="M0 10a10 10 0 0 1 10-10h${width - 20}a10 10 0 0 1 10 10v${TITLE_BAR - 10}H0z" fill="${frame.titleBar}"/>`,
		dots,
		`<text x="${width / 2}" y="${TITLE_BAR / 2 + 4}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="${TITLE_SIZE}" fill="${frame.dim}">${escapeXml(title)}</text>`,
		...(used.size && glyphs
			? [
					`<defs>${[...used]
						.sort((a, b) => a - b)
						.map(cp => iconDef(cp, glyphs))
						.join("")}</defs>`,
				]
			: []),
		`<g font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">`,
		...(options.panels ?? []).map(
			p =>
				`<rect x="${PADDING - 8}" y="${TITLE_BAR + PADDING + p.row * LINE_HEIGHT - 6}" width="${width - (PADDING - 8) * 2}" height="${p.rows * LINE_HEIGHT + 12}" rx="4" fill="${p.fill}"/>`,
		),
		...bgs,
		...rules,
		...texts,
		...icons,
		"</g>",
		`<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="none" stroke="${frame.border}"/>`,
		"</svg>",
		"",
	].join("\n");
}

// ---------------------------------------------------------------------------------------------- CLI

const USAGE =
	"usage: bun term-svg.ts [--in file] [--out file.svg] [--title text] [--cols 92] [--rows n] [--no-wrap]\n" +
	"Reads ANSI text (stdin without --in) and writes a framed terminal-window SVG (stdout without --out).";

async function main(argv: string[]): Promise<number> {
	const opts: { in?: string; out?: string; title: string; cols: number; rows?: number; wrap: boolean } = {
		title: "",
		cols: FULL_COLUMNS,
		wrap: true,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const value = (): string => {
			const v = argv[++i];
			if (v === undefined) throw new Error(`${arg} needs a value`);
			return v;
		};
		const count = (): number => {
			const n = Number(value());
			if (!Number.isInteger(n) || n < 1) throw new Error(`${arg} needs a positive whole number`);
			return n;
		};
		if (arg === "--in") opts.in = value();
		else if (arg === "--out") opts.out = value();
		else if (arg === "--title") opts.title = value();
		else if (arg === "--cols") opts.cols = count();
		else if (arg === "--rows") opts.rows = count();
		else if (arg === "--no-wrap") opts.wrap = false;
		else if (arg === "-h" || arg === "--help") {
			console.log(USAGE);
			return 0;
		} else throw new Error(`unknown argument ${arg}\n${USAGE}`);
	}
	const input = opts.in ? await Bun.file(opts.in).text() : await Bun.stdin.text();
	const svg = gridSvg(opts.title, ansiGrid(input, { cols: opts.cols, rows: opts.rows, wrap: opts.wrap }));
	if (opts.out) await Bun.write(opts.out, svg);
	else process.stdout.write(svg);
	return 0;
}

if (import.meta.main) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (e) {
		console.error(`term-svg: ${e instanceof Error ? e.message : String(e)}`);
		process.exitCode = 2;
	}
}
