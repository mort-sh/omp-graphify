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
		// One pass, so an escaped backslash before an `n` is not read as `\n`: class and anchor escapes are not text.
		.replace(/\\(.)/g, (_match, char: string) => (/[bBdDsSwWnrtAzZ]/.test(char) ? " " : char))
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
			// `__tests__` is the directory convention, not a name someone is looking for.
			const bare = word.replace(/^_+|_+$/g, "");
			if (bare.length < 3 || PATH_NOISE.has(bare.toLowerCase())) continue;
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
	/**
	 * The command can print nothing and still have found something: a quiet flag, output sent to a file or into
	 * another program, or a `find` that acts on what it finds. An empty result then says nothing about the name.
	 */
	quiet: boolean;
}

const TEXT_SEARCH = new Set(["grep", "egrep", "fgrep", "rg", "ripgrep", "ag", "ack"]);
const NAME_SEARCH = new Set(["find", "fd", "fdfind", "locate"]);
/** Flags of the text searchers that take a value, so the value is not read as the pattern. */
const VALUE_FLAGS = new Set([
	"-m",
	"-A",
	"-B",
	"-C",
	"-g",
	"-t",
	"-T",
	"-M",
	"-d",
	"-E",
	"-j",
	"--glob",
	"--iglob",
	"--type",
	"--type-not",
	"--type-add",
	"--include",
	"--exclude",
	"--exclude-dir",
	"--max-count",
	"--max-depth",
	"--maxdepth",
	"--max-columns",
	"--max-filesize",
	"--context",
	"--after-context",
	"--before-context",
	"--color",
	"--colour",
	"--colors",
	"--sort",
	"--sortr",
	"--encoding",
	"--threads",
	"--pre",
	"--replace",
]);
/** The pattern comes from a file, so the command line does not hold it. */
const PATTERN_FILE_FLAGS = new Set(["-f", "--file"]);
const QUIET_FLAGS = new Set(["-q", "--quiet", "--silent", "-L", "--files-without-match"]);
/** `find` and `fd` actions: the command does something with what it finds instead of listing it. */
const ACTIONS = new Set(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-x", "--exec", "-X", "--exec-batch"]);
/** Programs that pass their input on, so an empty result after them still means the search printed nothing. */
const PASS_THROUGH = new Set(["head", "tail", "sort", "uniq", "cat", "less", "more", "column", "nl", "cut", "tac"]);

/** `-q`, `--quiet`, or a bundle of short flags holding one (`-rq`). */
const isQuietFlag = (word: string) => QUIET_FLAGS.has(word) || /^-[A-Za-z]*[qL][A-Za-z]*$/.test(word);

type Token = { word: string } | { op: string };

/** Characters a backslash escapes inside double quotes; before anything else it is a literal backslash. */
const DOUBLE_QUOTE_ESCAPES = new Set(["$", "`", '"', "\\", "\n"]);

/** Split a command line into words and operators (`|`, `||`, `&&`, `;`, `&`, redirections), honouring quotes. */
function tokens(command: string): Token[] {
	const out: Token[] = [];
	let current = "";
	let quote: string | null = null;
	let started = false;
	const flush = () => {
		if (started) out.push({ word: current });
		current = "";
		started = false;
	};
	for (let i = 0; i < command.length; i++) {
		const char = command[i]!;
		const next = command[i + 1];
		if (quote) {
			if (char === quote) quote = null;
			else if (char === "\\" && quote === '"' && next !== undefined && DOUBLE_QUOTE_ESCAPES.has(next)) {
				current += next;
				i++;
			} else current += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			started = true;
		} else if (char === "\\" && next !== undefined) {
			current += next;
			i++;
			started = true;
		} else if (/\s/.test(char)) {
			flush();
		} else if (char === ">" || char === "<") {
			// `2>`, `1>` and `&>`: the descriptor belongs to the redirection, not to the words before it.
			const fd = /^(\d+|&)$/.test(current) ? current : "";
			if (fd) {
				current = "";
				started = false;
			}
			flush();
			let op = fd + char;
			if (next === char) {
				op += char;
				i++;
			}
			if (command[i + 1] === "&") {
				op += "&";
				i++;
			}
			out.push({ op });
		} else if (char === "|" || char === "&" || char === ";") {
			if (char === "&" && next === ">") {
				current += char;
				started = true;
				continue;
			}
			flush();
			if (next === char && char !== ";") {
				out.push({ op: char + char });
				i++;
			} else out.push({ op: char });
		} else {
			current += char;
			started = true;
		}
	}
	flush();
	return out;
}

/** The words of the first command, and whether what follows it can swallow its output. */
function firstCommand(command: string): { words: string[]; swallowed: boolean } {
	const all = tokens(command);
	const words: string[] = [];
	let i = 0;
	for (; i < all.length; i++) {
		const token = all[i]!;
		if ("op" in token) break;
		words.push(token.word);
	}
	let swallowed = false;
	while (i < all.length) {
		const token = all[i]!;
		if ("word" in token) {
			// Arguments after a redirection, or of a pass-through program.
			i++;
		} else if (token.op.includes(">") || token.op.includes("<")) {
			// `2>file` and `2>&1` leave stdout alone; `>file`, `1>file` and `&>file` take it.
			if (token.op.includes(">") && !/^[2-9]/.test(token.op) && !/^1?>&$/.test(token.op)) swallowed = true;
			i += 2;
		} else if (token.op === "|") {
			const program = all[i + 1];
			if (!program || !("word" in program) || !PASS_THROUGH.has(program.word.replace(/^.*\//, ""))) {
				swallowed = true;
				break;
			}
			i += 2;
		} else break;
	}
	return { words, swallowed };
}

/**
 * The search a shell command starts with, if it is one. A leading `cd dir &&` and `NAME=value` assignments are skipped;
 * a search further down a pipeline reads stdin and is not a lookup of the codebase.
 */
export function shellSearch(command: string): ShellSearch | null {
	const rest = command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, "");
	const { words, swallowed } = firstCommand(rest);
	while (words[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
	const program = words.shift()?.replace(/^.*\//, "");
	if (!program) return null;
	if (TEXT_SEARCH.has(program)) {
		let pattern: string | undefined;
		let quiet = swallowed;
		for (let i = 0; i < words.length; i++) {
			const word = words[i]!;
			if (isQuietFlag(word)) quiet = true;
			if (pattern !== undefined) continue;
			if (PATTERN_FILE_FLAGS.has(word) || word.startsWith("--file=")) return null;
			if (word === "-e" || word === "--regexp" || word === "--") pattern = words[++i];
			else if (word.startsWith("--regexp=")) pattern = word.slice("--regexp=".length);
			else if (VALUE_FLAGS.has(word)) i++;
			else if (!word.startsWith("-")) pattern = word;
		}
		return pattern === undefined ? null : { kind: "text", terms: patternTerms(pattern), quiet };
	}
	if (NAME_SEARCH.has(program)) {
		const terms: string[] = [];
		let quiet = swallowed;
		for (let i = 0; i < words.length; i++) {
			const word = words[i]!;
			if (ACTIONS.has(word)) quiet = true;
			if (/^-i?(name|path|regex|wholename)$/.test(word) || word === "-g" || word === "--glob") {
				// `-not -path "./node_modules/*"` names what to leave out, not what is looked for.
				const excluded = words[i - 1] === "-not" || words[i - 1] === "!";
				const value = words[++i] ?? "";
				if (!excluded) for (const term of pathTerms(value)) if (!terms.includes(term)) terms.push(term);
			} else if (program !== "find" && !word.startsWith("-") && terms.length === 0) {
				for (const term of pathTerms(word)) terms.push(term);
			}
		}
		return terms.length > 0 ? { kind: "name", terms, quiet } : null;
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
