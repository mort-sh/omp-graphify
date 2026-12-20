/**
 * An in-process index over graphify's `graphify-out/graph.json`.
 *
 * The graphify CLI loads the whole graph on every call (0.1 s on a small repository, 0.8 to 3 s on a 64 MB graph), which
 * is fine for a question the model asks but not for a hook on every search. This index is built once per graph file
 * (keyed by mtime and size), keeps only names, places and use counts, and answers in microseconds.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { subwords } from "./terms";

export const GRAPH_DIR = "graphify-out";
export const GRAPH_FILE = "graph.json";

export type HitKind = "symbol" | "file" | "doc";

export interface GraphHit {
	/** The bare name: `openPane` for the labels `openPane()` and `.openPane()`. */
	name: string;
	/** graphify's label, as its CLI prints and accepts it. */
	label: string;
	/** Path relative to the graph root, with forward slashes. */
	file: string;
	line: number;
	kind: HitKind;
	/** Incoming calls, references, imports and inheritance edges. */
	uses: number;
}

export interface GraphStats {
	nodes: number;
	edges: number;
	communities: number;
	files: number;
	/** The commit graphify built the graph at, when it recorded one. */
	builtAtCommit: string | null;
	graphifyVersion: string | null;
}

/** One community of the graph as the panel lists it: graphify's name for it and how many nodes it holds. */
export interface Community {
	name: string;
	nodes: number;
	/** Code files with a node in it. */
	files: number;
}

/** Edges that say "this is part of that", not "this uses that". */
const STRUCTURAL = new Set(["contains", "method", "defines", "rationale_for", "cites", "case_of"]);
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `.openPane()` and `openPane()` name `openPane`; other labels name themselves. */
export function bareName(label: string): string {
	return label.replace(/^\./, "").replace(/\(\)$/, "");
}

/** Subwords plus each adjacent pair joined, so `auto_size` meets `autosize` and the other way round. */
function keysOf(words: readonly string[]): string[] {
	const keys = [...words];
	for (let i = 0; i + 1 < words.length; i++) keys.push(`${words[i]}${words[i + 1]}`);
	return keys;
}

interface Entry extends GraphHit {
	id: string;
	words: string[];
}

export class GraphIndex {
	readonly stats: GraphStats;
	private readonly entries: Entry[] = [];
	private readonly byName = new Map<string, number[]>();
	private readonly byLowerName = new Map<string, number[]>();
	private readonly byKey = new Map<string, number[]>();
	private readonly fileSet = new Set<string>();
	private readonly groups = new Map<string, { name: string; nodes: number; files: Set<string> }>();
	/** Built on the first query the subword index cannot answer: most sessions never need it. */
	private byTrigram: Map<string, number[]> | null = null;

	constructor(raw: unknown) {
		const graph = isRecord(raw) ? raw : {};
		const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
		const links = Array.isArray(graph.links) ? graph.links : Array.isArray(graph.edges) ? graph.edges : [];
		const uses = new Map<string, number>();
		for (const link of links) {
			if (!isRecord(link) || typeof link.target !== "string" || STRUCTURAL.has(String(link.relation))) continue;
			uses.set(link.target, (uses.get(link.target) ?? 0) + 1);
		}
		const communities = new Set<unknown>();
		for (const node of nodes) {
			if (!isRecord(node) || typeof node.id !== "string" || typeof node.label !== "string") continue;
			communities.add(node.community);
			const group = String(node.community ?? "");
			if (node.community !== undefined && node.community !== null) {
				const known = this.groups.get(group);
				const named = typeof node.community_name === "string" && node.community_name ? node.community_name : null;
				if (known) {
					known.nodes++;
					if (!known.name && named) known.name = named;
				} else this.groups.set(group, { name: named ?? "", nodes: 1, files: new Set() });
				if (typeof node.source_file === "string" && node.file_type === "code")
					this.groups.get(group)!.files.add(node.source_file);
			}
			if (typeof node.source_file !== "string" || node.external === true) continue;
			const file = node.source_file.replaceAll("\\", "/");
			const line = Number.parseInt(String(node.source_location ?? "").replace(/^L/, ""), 10);
			const isCode = node.file_type === "code";
			// A file's node is labelled with its name, or with as much of its path as tells it from its namesakes.
			const isFile = line === 1 && (file === node.label || file.endsWith(`/${node.label}`));
			if (isCode) this.fileSet.add(file);
			const name = isFile ? path.posix.basename(file) : bareName(node.label);
			const entry: Entry = {
				id: node.id,
				name,
				label: node.label,
				file,
				line: Number.isFinite(line) ? line : 1,
				kind: isFile ? "file" : isCode ? "symbol" : "doc",
				uses: uses.get(node.id) ?? 0,
				words: subwords(isFile ? name.replace(/\.[A-Za-z0-9]+$/, "") : name),
			};
			const at = this.entries.push(entry) - 1;
			push(this.byName, name, at);
			push(this.byLowerName, name.toLowerCase(), at);
			for (const key of new Set(keysOf(entry.words))) push(this.byKey, key, at);
		}
		const meta = isRecord(graph.graph) ? graph.graph : {};
		this.stats = {
			nodes: nodes.length,
			edges: links.length,
			communities: communities.size,
			files: this.fileSet.size,
			builtAtCommit: typeof graph.built_at_commit === "string" ? graph.built_at_commit : null,
			graphifyVersion: typeof meta.graphify_version === "string" ? meta.graphify_version : null,
		};
	}

	/** The largest communities first: graphify's name for each (`community N` when it has none), nodes and files. */
	communities(limit = 8): Community[] {
		return [...this.groups]
			.map(([id, group]) => ({ name: group.name || `community ${id}`, nodes: group.nodes, files: group.files.size }))
			.sort((a, b) => b.nodes - a.nodes || a.name.localeCompare(b.name))
			.slice(0, limit);
	}

	/** The most used symbols, outside tests first: what the rest of the code leans on. */
	hubs(limit = 8): GraphHit[] {
		return this.entries
			.filter(entry => entry.kind === "symbol" && entry.uses > 0)
			.sort(rank)
			.slice(0, limit)
			.map(toHit);
	}

	/** Whether the graph has code from this file (path relative to the graph root). */
	hasFile(file: string): boolean {
		return this.fileSet.has(file.replaceAll("\\", "/"));
	}

	/**
	 * Where `name` is defined: exact name first, else the same name in another case. `Class.method` narrows to the
	 * methods whose node belongs to that class. Code outside tests comes first, then the most used.
	 */
	defs(name: string): GraphHit[] {
		const dot = name.lastIndexOf(".");
		const owner = dot > 0 ? name.slice(0, dot).toLowerCase() : null;
		const bare = bareName(dot > 0 ? name.slice(dot + 1) : name);
		let found = this.byName.get(bare) ?? this.byLowerName.get(bare.toLowerCase()) ?? [];
		if (owner) {
			const owned = found.filter(at => this.entries[at]!.id.includes(owner.replace(/[^a-z0-9]/g, "")));
			if (owned.length > 0) found = owned;
		}
		return found
			.map(at => this.entries[at]!)
			.filter(entry => entry.kind !== "doc")
			.sort(rank)
			.map(toHit);
	}

	/**
	 * The graph's closest names to a set of search terms, by shared subwords: how much of the query a name covers,
	 * then how much of the name the query covers. An exact name the query contains ranks first.
	 */
	similar(terms: readonly string[], limit = 5): GraphHit[] {
		const query: string[] = [];
		for (const term of terms) for (const word of subwords(term)) if (!query.includes(word)) query.push(word);
		if (query.length === 0) return [];
		const queryKeys = new Set(keysOf(query));
		const scores = new Map<number, number>();
		let whole = false;
		for (const key of queryKeys) {
			for (const at of this.byKey.get(key) ?? []) {
				if (scores.has(at)) continue;
				const entry = this.entries[at]!;
				const nodeKeys = new Set(keysOf(entry.words));
				// A query word is covered when the name has it, or has it fused with its neighbour.
				let covered = 0;
				for (let i = 0; i < query.length; i++) {
					const word = query[i]!;
					const fused =
						(i + 1 < query.length && entry.words.includes(`${word}${query[i + 1]}`)) ||
						(i > 0 && entry.words.includes(`${query[i - 1]}${word}`));
					if (nodeKeys.has(word) || fused) covered++;
				}
				let matched = 0;
				for (const word of entry.words) if (queryKeys.has(word)) matched++;
				if (covered === query.length) whole = true;
				scores.set(at, 0.7 * (covered / query.length) + 0.3 * (matched / Math.max(entry.words.length, 1)));
			}
		}
		// A name no entry covers whole may be run together (`openpane`) or misspelt (`opnPane`): compare trigrams too.
		if (!whole || scores.size < limit) {
			for (const { at, dice } of this.byTrigrams(terms)) scores.set(at, Math.max(scores.get(at) ?? 0, 0.9 * dice));
		}
		const scored: { entry: Entry; score: number }[] = [];
		for (const [at, base] of scores) {
			const entry = this.entries[at]!;
			let score = base;
			if (entry.kind === "doc") score -= 0.15;
			if (TEST_FILE.test(entry.file)) score -= 0.1;
			scored.push({ entry, score });
		}
		scored.sort((a, b) => b.score - a.score || rank(a.entry, b.entry));
		// Next to a name that fits, names sharing one word with the query are noise.
		const floor = (scored[0]?.score ?? 0) * RELATIVE_FLOOR;
		const out: GraphHit[] = [];
		const places = new Set<string>();
		for (const { entry, score } of scored) {
			if (score < floor) break;
			const place = `${entry.name}\0${entry.file}`;
			if (places.has(place)) continue;
			places.add(place);
			out.push(toHit(entry));
			if (out.length >= limit) break;
		}
		return out;
	}

	private byTrigrams(terms: readonly string[]): { at: number; dice: number }[] {
		if (!this.byTrigram) {
			this.byTrigram = new Map();
			for (let at = 0; at < this.entries.length; at++) {
				const entry = this.entries[at]!;
				if (entry.kind === "doc") continue;
				for (const gram of trigrams(squash(entry.name))) push(this.byTrigram, gram, at);
			}
		}
		const best = new Map<number, number>();
		for (const term of terms) {
			const grams = trigrams(squash(term));
			if (grams.size < 3) continue;
			const common = new Map<number, number>();
			for (const gram of grams)
				for (const at of this.byTrigram.get(gram) ?? []) common.set(at, (common.get(at) ?? 0) + 1);
			for (const [at, shared] of common) {
				const size = Math.max(squash(this.entries[at]!.name).length - 2, 1);
				const dice = (2 * shared) / (grams.size + size);
				if (dice >= TRIGRAM_FLOOR && dice > (best.get(at) ?? 0)) best.set(at, dice);
			}
		}
		return [...best].map(([at, dice]) => ({ at, dice }));
	}
}

/** Lowercase letters and digits only: `open_pane`, `openPane` and `OPEN-PANE` are all `openpane`. */
function squash(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function trigrams(text: string): Set<string> {
	const out = new Set<string>();
	for (let i = 0; i + 3 <= text.length; i++) out.add(text.slice(i, i + 3));
	return out;
}

/** A suggestion must score at least this share of the best one's score. */
const RELATIVE_FLOOR = 0.7;

/** Names at least this similar (Dice coefficient over trigrams) count as the same name misspelt. */
const TRIGRAM_FLOOR = 0.5;

function push(map: Map<string, number[]>, key: string, at: number) {
	const list = map.get(key);
	if (list) list.push(at);
	else map.set(key, [at]);
}

function rank(a: Entry, b: Entry): number {
	const tests = Number(TEST_FILE.test(a.file)) - Number(TEST_FILE.test(b.file));
	return tests || b.uses - a.uses || a.file.localeCompare(b.file) || a.line - b.line;
}

function toHit(entry: Entry): GraphHit {
	return {
		name: entry.name,
		label: entry.label,
		file: entry.file,
		line: entry.line,
		kind: entry.kind,
		uses: entry.uses,
	};
}

/** One line per hit, as the guard prints them: `src/launch.ts:52 wtArgv() (4 uses)`. */
export function formatHit(hit: GraphHit): string {
	const uses = hit.kind === "symbol" && hit.uses > 0 ? ` (${hit.uses} ${hit.uses === 1 ? "use" : "uses"})` : "";
	return hit.kind === "file" ? hit.file : `${hit.file}:${hit.line} ${hit.label}${uses}`;
}

/** The nearest directory at or above `cwd` that holds `graphify-out/graph.json`, not looking past the repository root. */
export async function findGraphRoot(cwd: string): Promise<string | null> {
	let dir = path.resolve(cwd);
	for (;;) {
		if (await exists(path.join(dir, GRAPH_DIR, GRAPH_FILE))) return dir;
		if (await exists(path.join(dir, ".git"))) return null;
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

/** The directory graphify should build in when there is no graph yet: the repository root, else `cwd`. */
export async function findProjectRoot(cwd: string): Promise<string> {
	let dir = path.resolve(cwd);
	for (;;) {
		if (await exists(path.join(dir, ".git"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return path.resolve(cwd);
		dir = parent;
	}
}

async function exists(file: string): Promise<boolean> {
	try {
		await fs.access(file);
		return true;
	} catch {
		return false;
	}
}

export interface LoadedGraph {
	root: string;
	file: string;
	mtimeMs: number;
	size: number;
	index: GraphIndex;
}

/** Loads and caches one index per graph file; a changed mtime or size rebuilds it. */
export class GraphCache {
	private readonly loaded = new Map<string, LoadedGraph>();
	private readonly loading = new Map<string, Promise<LoadedGraph | null>>();

	/** The index of the graph rooted at `root`, or null when it has no readable graph. */
	async get(root: string): Promise<LoadedGraph | null> {
		const file = path.join(root, GRAPH_DIR, GRAPH_FILE);
		let stat: { mtimeMs: number; size: number };
		try {
			stat = await fs.stat(file);
		} catch {
			this.loaded.delete(file);
			return null;
		}
		const cached = this.loaded.get(file);
		if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
		const pending = this.loading.get(file);
		if (pending) return pending;
		const load = (async (): Promise<LoadedGraph | null> => {
			try {
				const index = new GraphIndex(JSON.parse(await fs.readFile(file, "utf8")));
				const graph: LoadedGraph = { root, file, mtimeMs: stat.mtimeMs, size: stat.size, index };
				this.loaded.set(file, graph);
				return graph;
			} catch {
				// A graph that is being rewritten or is not JSON: no index until it is whole again.
				return this.loaded.get(file) ?? null;
			} finally {
				this.loading.delete(file);
			}
		})();
		this.loading.set(file, load);
		return load;
	}

	/** The index already in memory for `root`, without touching the disk. */
	peek(root: string): LoadedGraph | null {
		return this.loaded.get(path.join(root, GRAPH_DIR, GRAPH_FILE)) ?? null;
	}

	clear() {
		this.loaded.clear();
	}
}
