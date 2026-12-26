/**
 * What `/graphify setup` writes into a repository so that omp, Claude Code and Codex use its graph: ignore files, the
 * agents' skills and rules, git hooks. graphify's own installers do most of it; this runs them and takes back the
 * parts that work against the repository (docs/findings.md, "Setting a repository up"). commands.ts builds the graph
 * and reports.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { cleanOutput, type Run, type RunResult } from "./cli";

/** One line of the report; `ok: false` when it needs the user's attention. */
export interface Step {
	ok: boolean;
	text: string;
}

export interface SetupTools {
	run: Run;
	/** The graphify executable. */
	bin: string;
}

const INSTALL_TIMEOUT_MS = 60_000;
const GIT_TIMEOUT_MS = 10_000;

const CLAUDE_MD = "CLAUDE.md";
const AGENTS_MD = "AGENTS.md";
const NESTED_CLAUDE_MD = path.join(".claude", "CLAUDE.md");
const CLAUDE_SETTINGS = path.join(".claude", "settings.json");
const CODEX_HOOKS = path.join(".codex", "hooks.json");
const OMP_CONFIG = path.join(".omp", "config.yml");
const BACKUP = ".graphify-bak";

export const GRAPHIFY_IGNORE = `# What graphify leaves out of the code graph, in .gitignore syntax. It already skips what .gitignore lists, dependency
# and build directories (node_modules, dist, target, ...), lockfiles and its own output.

# Agent settings, and the worktrees some agents keep under them
/.agents/
/.claude/
/.codex/
/.omp/

# Other people's code kept in this repository
/third_party/
/vendor/

# Minified code
*.min.css
*.min.js
`;

/** The omp name of Codex's copy of the graphify skill, as `disabledExtensions` spells it. */
export const CODEX_COPY = "skill:codex/graphify";

async function readText(file: string): Promise<string | null> {
	try {
		return await fs.readFile(file, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
		throw error;
	}
}

const git = (cwd: string, run: Run, ...args: string[]) => run("git", args, { cwd, timeoutMs: GIT_TIMEOUT_MS });

function inside(parent: string, child: string): boolean {
	const relative = path.relative(parent, child);
	return !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Why a graphify command failed, in one line. */
function reason(result: RunResult): string {
	if (result.timedOut) return "it took too long";
	return cleanOutput(`${result.stdout}\n${result.stderr}`).split("\n").at(-1)?.trim() || `exit code ${result.code}`;
}

/** List graphify-out/ in .gitignore, unless the repository commits its graph. */
export async function ignoreGraph(root: string, run: Run): Promise<Step> {
	const tracked = await git(root, run, "ls-files", "graphify-out");
	if (tracked.code !== 0) return { ok: true, text: ".gitignore: skipped, this is not a git repository" };
	if (tracked.stdout.trim())
		return { ok: true, text: ".gitignore: left as it is, because this repository commits graphify-out/" };
	// An entry in .git/info/exclude or in the user's own ignore file does nothing for other clones.
	const ignored = await git(root, run, "check-ignore", "-v", "graphify-out/graph.json");
	if (ignored.code === 0 && /^(?!\/)[^:]*\.gitignore:/.test(ignored.stdout))
		return { ok: true, text: ".gitignore: already lists graphify-out/" };
	const file = path.join(root, ".gitignore");
	const current = (await readText(file)) ?? "";
	const gap = current === "" ? "" : current.endsWith("\n") ? "\n" : "\n\n";
	await fs.writeFile(file, `${current}${gap}# graphify's code graph, rebuilt in each clone\ngraphify-out/\n`);
	return { ok: true, text: ".gitignore: added graphify-out/" };
}

/** Write a starting .graphifyignore; one that exists is the project's own. */
export async function writeGraphifyIgnore(root: string): Promise<Step> {
	const file = path.join(root, ".graphifyignore");
	if ((await readText(file)) !== null) return { ok: true, text: ".graphifyignore: left as it is" };
	await fs.writeFile(file, GRAPHIFY_IGNORE);
	return { ok: true, text: ".graphifyignore: written (agent settings, vendored and minified code stay out)" };
}

const IMPORTS_AGENTS_MD = /(?:^|[ \t])@(?:\.\/)?AGENTS\.md\b/m;
/** `.claude/CLAUDE.md` when graphify's three lines are all it holds. */
const ONLY_REGISTRATION = /^# graphify\n- \*\*graphify\*\* [^\n]*\n[^\n]*$/;

/**
 * Claude Code's and Codex's skill, rules and hooks, through graphify's project installers. Claude comes first: where
 * CLAUDE.md is a link to AGENTS.md both write the same section, and Codex's wording is the one for every agent.
 */
export async function installAgents(root: string, { run, bin }: SetupTools): Promise<Step[]> {
	const at = (file: string) => path.join(root, file);
	const written = [CLAUDE_MD, NESTED_CLAUDE_MD, CODEX_HOOKS, CLAUDE_SETTINGS + BACKUP, CODEX_HOOKS + BACKUP];
	const before = new Map<string, string | null>();
	for (const file of written) before.set(file, await readText(at(file)));
	const install = (platform: string) =>
		run(bin, ["install", "--project", "--platform", platform], { cwd: root, timeoutMs: INSTALL_TIMEOUT_MS });
	const claude = await install("claude");
	const codex = await install("codex");

	/** Put a file back as it was before the installers ran. */
	const restore = async (file: string) => {
		const text = before.get(file) ?? null;
		if (text === null) await fs.rm(at(file), { force: true });
		else if ((await readText(at(file))) !== text) await fs.writeFile(at(file), text);
	};
	// omp reads one context file per directory and prefers this one, so it would hide AGENTS.md from omp. Claude Code
	// finds the skill without it.
	const nested = await readText(at(NESTED_CLAUDE_MD));
	if (nested !== null && (before.get(NESTED_CLAUDE_MD) === null || ONLY_REGISTRATION.test(nested.trim())))
		await fs.rm(at(NESTED_CLAUDE_MD));
	// The hook does nothing by graphify's own account, and Codex asks the user to trust it.
	await restore(CODEX_HOOKS);
	for (const file of [CLAUDE_SETTINGS + BACKUP, CODEX_HOOKS + BACKUP]) await restore(file);
	// Claude Code gets the rules through AGENTS.md where it can, so they are written once.
	const claudeMd = before.get(CLAUDE_MD) ?? null;
	if (codex.code === 0 && claudeMd === null) await fs.writeFile(at(CLAUDE_MD), `@${AGENTS_MD}\n`);
	else if (codex.code === 0 && claudeMd !== null && IMPORTS_AGENTS_MD.test(claudeMd)) await restore(CLAUDE_MD);

	return [
		claude.code === 0
			? { ok: true, text: "Claude Code: skill, rules through CLAUDE.md, search hooks in .claude/settings.json" }
			: { ok: false, text: `Claude Code: graphify's installer failed: ${reason(claude)}` },
		codex.code === 0
			? { ok: true, text: "Codex: skill, rules in AGENTS.md (which omp reads too)" }
			: { ok: false, text: `Codex: graphify's installer failed: ${reason(codex)}` },
	];
}

/** `disabledExtensions` of an omp config, or null when it cannot be read as a list. */
function disabledIn(config: string): unknown[] | null {
	try {
		const parsed: unknown = Bun.YAML.parse(config) ?? {};
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		const list = "disabledExtensions" in parsed ? parsed.disabledExtensions : [];
		return Array.isArray(list) ? list : null;
	} catch {
		return null;
	}
}

/** An omp config with Codex's copy of the skill turned off, its comments and layout kept; null when that is not safe. */
export function disableCodexCopy(config: string): string | null {
	const current = disabledIn(config);
	if (!current) return null;
	if (current.includes(CODEX_COPY)) return config;
	const edited = /^disabledExtensions:/m.test(config)
		? config
				.replace(/^(disabledExtensions:[ \t]*(?:#[^\n]*)?\n)([ \t]*)- /m, `$1$2- ${CODEX_COPY}\n$2- `)
				.replace(/^(disabledExtensions:[ \t]*\[)[ \t]*(\]?)/m, (_all, open: string, close: string) =>
					close ? `${open}${CODEX_COPY}]` : `${open}${CODEX_COPY}, `,
				)
		: `${config}${config === "" || config.endsWith("\n") ? "" : "\n"}# Claude Code and Codex each have a copy of the graphify skill; omp needs one.\ndisabledExtensions:\n  - ${CODEX_COPY}\n`;
	const after = disabledIn(edited);
	return after?.length === current.length + 1 && after.includes(CODEX_COPY) ? edited : null;
}

/** omp loads both agents' skills; the copies differ, so without this every session warns and lists the skill twice. */
export async function configureOmp(root: string): Promise<Step> {
	const file = path.join(root, OMP_CONFIG);
	const current = (await readText(file)) ?? "";
	const edited = disableCodexCopy(current);
	if (edited === null)
		return { ok: false, text: `omp: add "${CODEX_COPY}" to disabledExtensions in .omp/config.yml yourself` };
	if (edited !== current) {
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, edited);
	}
	return { ok: true, text: "omp: uses Claude Code's copy of the skill (.omp/config.yml)" };
}

const HOOKS = ["post-commit", "post-checkout", "post-merge", "post-rewrite"];

/** graphify's git hooks. `tracked` is the hooks directory when the repository commits it. */
export async function installHooks(root: string, { run, bin }: SetupTools): Promise<Step & { tracked?: string }> {
	const top = await git(root, run, "rev-parse", "--show-toplevel");
	if (top.code !== 0) return { ok: true, text: "git hooks: skipped, this is not a git repository" };
	const result = await run(bin, ["hook", "install"], { cwd: root, timeoutMs: INSTALL_TIMEOUT_MS });
	if (result.code !== 0) return { ok: false, text: `git hooks: graphify could not install them: ${reason(result)}` };

	// From the top: git prints a relative core.hooksPath as it is, whatever directory it is asked in.
	const cwd = top.stdout.trim();
	const where = await git(cwd, run, "rev-parse", "--git-common-dir", "--git-path", "hooks");
	const [common = ".git", hooks = ".git/hooks"] = where.stdout.trim().split("\n");
	const active = path.resolve(cwd, hooks);
	// Husky's own directory is `.husky/_`; it runs the hooks in the directory above, and graphify writes them there.
	const dir = path.basename(active) === "_" ? path.dirname(active) : active;
	if (!(await readText(path.join(dir, "post-commit")))?.includes("graphify")) {
		return {
			ok: false,
			text: `git hooks: installed in .git/hooks, but git runs this repository's hooks from ${dir} (core.hooksPath), so they will not run`,
		};
	}
	const says = "git hooks: rebuild the graph after commit, checkout, merge and rewrite";
	if (!inside(cwd, dir) || inside(path.resolve(cwd, common), dir)) return { ok: true, text: says };
	// These hooks are committed. graphify wrote this machine's Python path into them; without it they look for graphify.
	for (const name of HOOKS) {
		const file = path.join(dir, name);
		const text = await readText(file);
		const portable = text?.replace(/^_PINNED='[^'\n]*'$/m, "_PINNED=''");
		if (portable !== undefined && portable !== text) await fs.writeFile(file, portable);
	}
	// git names the repository by its real path; `root` may go through a link.
	const tracked = path.relative(await fs.realpath(root), dir);
	return { ok: true, text: `${says} (in ${path.relative(cwd, dir)}/)`, tracked };
}

/** Which of the files setup writes git sees as changed, and which it ignores, so that other clones never get them. */
export async function sharing(root: string, run: Run, extra: string[]) {
	const files = [
		".gitignore",
		".gitattributes",
		".graphifyignore",
		".ignore",
		AGENTS_MD,
		CLAUDE_MD,
		NESTED_CLAUDE_MD,
		CLAUDE_SETTINGS,
		path.join(".claude", "skills", "graphify"),
		path.join(".codex", "skills", "graphify"),
		OMP_CONFIG,
		path.join(".omp", "rules", "graphify-search.md"),
		...extra,
	];
	const states = await Promise.all(files.map(file => git(root, run, "status", "--porcelain", "--", file)));
	const ignored = await git(root, run, "check-ignore", "--", ...files);
	return {
		changed: files.filter((_, i) => states[i]!.code === 0 && states[i]!.stdout.trim() !== ""),
		ignored: ignored.code === 0 ? ignored.stdout.trim().split("\n") : [],
	};
}
