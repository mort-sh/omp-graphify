/**
 * Measures the two things the guard's design rests on, against a project that already has a graphify graph:
 *
 *   1. how long the in-process index takes to load, build and answer, next to the graphify CLI;
 *   2. how often the index recovers the real name of a symbol from a wrong guess a text search finds nothing for.
 *
 * `bun scripts/bench.ts <project> [--sample 300] [--cli] [--json]`. Results for two repositories are in
 * docs/findings.md; run it again after changing `src/graph.ts` or `src/terms.ts`.
 */
import * as path from "node:path";
import { parseArgs } from "node:util";
import { GRAPH_DIR, GRAPH_FILE, GraphIndex } from "../src/graph";

interface RecallRow {
	variant: string;
	misses: number;
	recallAt1: number;
	recallAt5: number;
	empty: number;
}

/** camelCase, PascalCase, snake_case and CONSTANT_CASE into their words, case kept. */
export function splitName(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean);
}

const isConstant = (words: string[]) => words.every(word => word === word.toUpperCase());
const lowerCamel = (words: string[]) =>
	words
		.map((word, i) => (i ? word[0]!.toUpperCase() + word.slice(1) : word[0]!.toLowerCase() + word.slice(1)))
		.join("");
/** Rejoin words in the style the name had: a constant stays a constant. */
const rejoin = (words: string[]) => (isConstant(words) ? words.join("_").toUpperCase() : lowerCamel(words));

/** The wrong guesses: each is a way a model misremembers a name it has not read. */
export const VARIANTS: Record<string, (words: string[]) => string> = {
	otherCase: words =>
		isConstant(words) ? lowerCamel(words.map(word => word.toLowerCase())) : words.join("_").toUpperCase(),
	reorder: words => rejoin([words[1]!, words[0]!, ...words.slice(2)]),
	snake: words => words.map(word => word.toLowerCase()).join("_"),
	fused: words => words.join("").toLowerCase(),
	suffix: words => rejoin([...words, "Handler"]),
	plural: words => rejoin([...words.slice(0, -1), `${words.at(-1)}s`]),
	typo: words => {
		const name = rejoin(words);
		const at = Math.floor(name.length / 2);
		return name.slice(0, at) + name.slice(at + 1);
	},
	dropLast: words => (words.length > 2 ? rejoin(words.slice(0, -1)) : rejoin([words[0]!, "Impl"])),
};

/** A fixed pseudo-random order, so two runs sample the same symbols. */
function shuffled<T>(items: T[]): T[] {
	let seed = 42;
	const next = () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
	return items
		.map(item => ({ item, key: next() }))
		.sort((a, b) => a.key - b.key)
		.map(({ item }) => item);
}

/** Every identifier in the project's files: a guess that is one of these would not be a miss. */
function identifiers(root: string): Set<string> | null {
	const rg = Bun.which("rg");
	if (!rg) return null;
	const found = Bun.spawnSync(
		[rg, "-o", "--no-filename", "-I", "[A-Za-z_][A-Za-z0-9_]+", root, "-g", `!${GRAPH_DIR}`],
		{
			maxBuffer: 1 << 30,
		},
	);
	return new Set(found.stdout.toString().split("\n"));
}

function recall(raw: any, index: GraphIndex, corpus: Set<string>, sampleSize: number) {
	const names = new Set<string>();
	for (const node of raw.nodes) {
		if (node.file_type !== "code" || !node.source_file || /test|spec/.test(node.source_file)) continue;
		const name = String(node.label).replace(/^\./, "").replace(/\(\)$/, "");
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name.length >= 8 && splitName(name).length >= 2) names.add(name);
	}
	const sample = shuffled([...names].sort()).slice(0, sampleSize);
	const rows: RecallRow[] = [];
	let micros = 0;
	let calls = 0;
	for (const [variant, make] of Object.entries(VARIANTS)) {
		let misses = 0;
		let first = 0;
		let top = 0;
		let empty = 0;
		for (const name of sample) {
			const guess = make(splitName(name));
			if (guess === name || corpus.has(guess)) continue;
			misses++;
			const started = performance.now();
			const hits = index.similar([guess], 5);
			micros += (performance.now() - started) * 1000;
			calls++;
			if (hits.length === 0) empty++;
			if (hits[0]?.name === name) first++;
			if (hits.some(hit => hit.name === name)) top++;
		}
		const percent = (n: number) => (misses ? Math.round((100 * n) / misses) : 0);
		rows.push({ variant, misses, recallAt1: percent(first), recallAt5: percent(top), empty: percent(empty) });
	}
	return { sampled: sample.length, rows, similarMicros: calls ? Math.round(micros / calls) : 0 };
}

async function timeCli(root: string, symbol: string) {
	const out: Record<string, number> = {};
	for (const args of [
		["def", symbol],
		["callers", symbol],
		["query", splitName(symbol).join(" ")],
	]) {
		const started = performance.now();
		await Bun.spawn(["graphify", ...args], { cwd: root, stdout: "ignore", stderr: "ignore" }).exited;
		out[args[0]!] = Math.round(performance.now() - started);
	}
	return out;
}

if (import.meta.main) {
	const { values, positionals } = parseArgs({
		args: Bun.argv.slice(2),
		allowPositionals: true,
		options: {
			sample: { type: "string", default: "300" },
			cli: { type: "boolean", default: false },
			json: { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
		},
	});
	const root = positionals[0];
	if (values.help || !root) {
		console.error("Usage: bun scripts/bench.ts <project with graphify-out/graph.json> [--sample N] [--cli] [--json]");
		process.exit(values.help ? 0 : 1);
	}
	const file = path.join(root, GRAPH_DIR, GRAPH_FILE);
	if (!(await Bun.file(file).exists())) {
		console.error(`${file} does not exist: run \`graphify update .\` in ${root} first.`);
		process.exit(1);
	}
	const corpus = identifiers(root);
	if (!corpus) {
		console.error("ripgrep (rg) is needed to tell wrong guesses from names that exist.");
		process.exit(1);
	}

	let started = performance.now();
	const text = await Bun.file(file).text();
	const readMs = performance.now() - started;
	started = performance.now();
	const raw = JSON.parse(text);
	const parseMs = performance.now() - started;
	started = performance.now();
	const index = new GraphIndex(raw);
	const indexMs = performance.now() - started;

	const result = {
		root: path.resolve(root),
		graphBytes: text.length,
		stats: index.stats,
		loadMs: { read: Math.round(readMs), parse: Math.round(parseMs), index: Math.round(indexMs) },
		...recall(raw, index, corpus, Number(values.sample)),
		cliMs: values.cli ? await timeCli(root, index.similar(["update"], 1)[0]?.name ?? "main") : undefined,
	};

	if (values.json) {
		console.log(JSON.stringify(result, null, "\t"));
	} else {
		const { stats, loadMs } = result;
		console.log(
			`${result.root}: ${(result.graphBytes / 1e6).toFixed(1)} MB graph, ${stats.nodes} nodes, ${stats.edges} edges, ${stats.files} code files`,
		);
		console.log(`load: read ${loadMs.read} ms, parse ${loadMs.parse} ms, index ${loadMs.index} ms`);
		console.log(`similar(): ${result.similarMicros} µs mean; ${result.sampled} symbols sampled`);
		if (result.cliMs)
			console.log(
				`graphify CLI: ${Object.entries(result.cliMs)
					.map(([op, ms]) => `${op} ${ms} ms`)
					.join(", ")}`,
			);
		console.log("variant    misses  recall@1  recall@5  empty");
		for (const row of result.rows) {
			console.log(
				`${row.variant.padEnd(10)} ${String(row.misses).padStart(6)}  ${`${row.recallAt1}%`.padStart(8)}  ${`${row.recallAt5}%`.padStart(8)}  ${`${row.empty}%`.padStart(5)}`,
			);
		}
	}
}
