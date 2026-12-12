/**
 * What a lookup is about: the identifier-like terms in a grep pattern, a glob, a file path or a shell search command.
 * Pure. The guard feeds these to the graph index when a lookup finds nothing.
 */

/** Words that appear in search patterns as syntax, not as the thing searched for. */
const NOISE = new Set([
	"abstract",
	"async",
	"await",
	"class",
	"const",
	"constructor",
	"def",
	"default",
	"enum",
	"export",
	"extends",
	"final",
	"fn",
	"from",
	"func",
	"function",
	"impl",
	"implements",
	"import",
	"interface",
	"let",
	"module",
	"new",
	"private",
	"protected",
	"pub",
	"public",
	"readonly",
	"require",
	"return",
	"static",
	"struct",
	"this",
	"trait",
	"type",
	"var",
	"void",
]);

/** File extensions and path words that say nothing about the topic. */
const PATH_NOISE = new Set([
	"src",
	"lib",
	"test",
	"tests",
	"spec",
	"index",
	"main",
	"ts",
	"tsx",
	"js",
	"jsx",
	"py",
	"rs",
	"go",
]);

const IDENTIFIER = /[A-Za-z_$][A-Za-z0-9_$]*/g;

/** Lowercased subwords of an identifier or phrase: `openPane_v2` gives `open`, `pane`, `v2`. Stems are light. */
export function subwords(text: string): string[] {
	const out: string[] = [];
	const parts = text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.split(/[^A-Za-z0-9]+/);
	for (const part of parts) {
		if (part.length < 2) continue;
		const word = stem(part.toLowerCase());
		if (!out.includes(word)) out.push(word);
	}
	return out;
}

/**
 * Strip a plural, then a verb ending, then a final `e`, so `resize`, `resizes`, `resized` and `resizing` are one word.
 * The steps always run in this order: a word and its plural must meet whatever the later steps do to them.
 */
export function stem(word: string): string {
	let out = word;
	if (out.length > 3 && out.endsWith("s") && !out.endsWith("ss") && !out.endsWith("us")) out = out.slice(0, -1);
	if (out.length > 5 && out.endsWith("ing")) out = out.slice(0, -3);
	else if (out.length > 4 && out.endsWith("ed")) out = out.slice(0, -2);
	if (out.length > 3 && out.endsWith("e")) out = out.slice(0, -1);
	return out;
}

/** Identifier-like terms of a regex or literal search pattern, in order, without language keywords. */
export function patternTerms(pattern: string): string[] {
	const cleaned = pattern
		// Escapes that are character classes or anchors, not text.
		.replace(/\\[bBdDsSwWnrtAzZ]/g, " ")
		.replace(/\\(.)/g, "$1")
		// Inline flag groups and quantifier braces.
		.replace(/\(\?[a-z:=!<]*/g, " ")
		.replace(/\{\d+(,\d*)?\}/g, " ");
	const out: string[] = [];
	for (const match of cleaned.matchAll(IDENTIFIER)) {
		const word = match[0];
		if (word.length < 3 || NOISE.has(word.toLowerCase())) continue;
		if (!out.includes(word)) out.push(word);
	}
	return out;
}

/** Terms of a glob or file path: the name words of its last segments, without wildcards or extensions. */
export function pathTerms(target: string): string[] {
	const out: string[] = [];
	for (const segment of target.split(/[\\/;]+/)) {
		if (!segment || segment === "." || segment === ".." || segment === "**") continue;
		const name = segment.replace(/\{[^}]*\}/g, " ").replace(/[*?[\]!]/g, " ");
		for (const word of name.split(/[^A-Za-z0-9_$]+/)) {
			if (word.length < 3 || PATH_NOISE.has(word.toLowerCase())) continue;
			if (!out.includes(word)) out.push(word);
		}
	}
	return out;
}

/** A single bare identifier (`openPane`, `Foo.bar`), the kind of pattern the graph can answer exactly. */
export function soleIdentifier(pattern: string): string | null {
	const trimmed = pattern.trim().replace(/^\\b|\\b$/g, "");
	if (!/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)?$/.test(trimmed)) return null;
	return trimmed.length >= 3 ? trimmed : null;
}

export interface ShellSearch {
	/** `text` searches file contents (grep, rg, ag, ack); `name` searches file names (find, fd, locate). */
	kind: "text" | "name";
	terms: string[];
}

const TEXT_SEARCH = new Set(["grep", "egrep", "fgrep", "rg", "ripgrep", "ag", "ack"]);
const NAME_SEARCH = new Set(["find", "fd", "fdfind", "locate"]);
/** Flags of the text searchers that take a value, so the value is not read as the pattern. */
const VALUE_FLAGS = new Set([
	"-e",
	"-f",
	"-m",
	"-A",
	"-B",
	"-C",
	"-g",
	"-t",
	"-T",
	"--glob",
	"--type",
	"--include",
	"--exclude",
	"--exclude-dir",
	"--max-count",
	"-j",
]);

/** Split a command line into words, honouring quotes; stops at the first pipe, `;` or `&&`. */
function firstCommandWords(command: string): string[] {
	const words: string[] = [];
	let current = "";
	let quote: string | null = null;
	let started = false;
	for (let i = 0; i < command.length; i++) {
		const char = command[i]!;
		if (quote) {
			if (char === quote) quote = null;
			else if (char === "\\" && quote === '"' && i + 1 < command.length) current += command[++i];
			else current += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			started = true;
		} else if (char === "\\" && i + 1 < command.length) {
			current += command[++i];
			started = true;
		} else if (/\s/.test(char)) {
			if (started) words.push(current);
			current = "";
			started = false;
		} else if (char === "|" || char === ";" || char === "&" || char === ">" || char === "<") {
			break;
		} else {
			current += char;
			started = true;
		}
	}
	if (started) words.push(current);
	return words;
}

/**
 * The search a shell command starts with, if it is one. A leading `cd dir &&` and `NAME=value` assignments are skipped;
 * a search further down a pipeline reads stdin and is not a lookup of the codebase.
 */
export function shellSearch(command: string): ShellSearch | null {
	const rest = command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, "");
	const words = firstCommandWords(rest);
	while (words[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
	const program = words.shift()?.replace(/^.*\//, "");
	if (!program) return null;
	if (TEXT_SEARCH.has(program)) {
		let pattern: string | undefined;
		for (let i = 0; i < words.length; i++) {
			const word = words[i]!;
			if (word === "-e" || word === "--regexp") {
				pattern = words[i + 1];
				break;
			}
			if (word.startsWith("--regexp=")) {
				pattern = word.slice("--regexp=".length);
				break;
			}
			if (VALUE_FLAGS.has(word)) {
				i++;
				continue;
			}
			if (word.startsWith("-")) continue;
			pattern = word;
			break;
		}
		return pattern === undefined ? null : { kind: "text", terms: patternTerms(pattern) };
	}
	if (NAME_SEARCH.has(program)) {
		const terms: string[] = [];
		for (let i = 0; i < words.length; i++) {
			const word = words[i]!;
			if (/^-i?(name|path|regex|wholename)$/.test(word) || word === "-g" || word === "--glob") {
				for (const term of pathTerms(words[++i] ?? "")) if (!terms.includes(term)) terms.push(term);
			} else if (program !== "find" && !word.startsWith("-") && terms.length === 0) {
				for (const term of pathTerms(word)) terms.push(term);
			}
		}
		return terms.length > 0 ? { kind: "name", terms } : null;
	}
	return null;
}

/** Whether a shell command starts by running the graphify CLI (which counts as consulting the graph). */
export function isGraphifyCommand(command: string): boolean {
	const rest = command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, "");
	return /^\s*(?:\S*\/)?graphify\s+(query|explain|path|def|callers|callees|chain|importers|tests|outline|affected|god-nodes|section)\b/.test(
		rest,
	);
}
