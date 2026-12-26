import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type Run, type RunResult, run as realRun } from "../src/cli";
import {
	CODEX_COPY,
	configureOmp,
	disableCodexCopy,
	GRAPHIFY_IGNORE,
	ignoreGraph,
	installAgents,
	installHooks,
	sharing,
	writeGraphifyIgnore,
} from "../src/setup";
import { type Call, cleanup, missing, ok, tempDir } from "./helpers";

afterEach(cleanup);

const REGISTRATION =
	"# graphify\n- **graphify** (`.claude/skills/graphify/SKILL.md`) - any input to knowledge graph. Trigger: `/graphify`\n" +
	"When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.\n";
const SECTION = "## graphify\n\nRules for the graph.\n";

const read = (root: string, file: string) => fs.readFile(path.join(root, file), "utf8").catch(() => null);

async function write(root: string, files: Record<string, string>) {
	for (const [file, text] of Object.entries(files)) {
		await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
		await fs.writeFile(path.join(root, file), text);
	}
}

async function repo(files: Record<string, string> = {}): Promise<string> {
	const root = await tempDir();
	git(root, "init", "-q", "-b", "main");
	await write(root, files);
	return root;
}

function git(cwd: string, ...args: string[]): string {
	const result = Bun.spawnSync(["git", ...args], { cwd });
	expect(result.stderr.toString()).toBe("");
	return result.stdout.toString();
}

/** What graphify 0.9.x writes for `install --project` and `hook install`, in the places it writes it; git is real. */
function graphify(over: (call: Call) => RunResult | undefined = () => undefined): Run {
	return async (program, args, options) => {
		if (program === "git") return realRun(program, args, options);
		const root = options.cwd;
		const custom = over({ program, args, cwd: root });
		if (custom) return custom;
		const append = async (file: string, text: string) => {
			const current = (await read(root, file)) ?? "";
			if (!current.includes(text)) await write(root, { [file]: current ? `${current.trimEnd()}\n\n${text}` : text });
		};
		const settings = async (file: string, text: string) => {
			const current = await read(root, file);
			if (current !== null) await write(root, { [`${file}.graphify-bak`]: current });
			await write(root, { [file]: text });
		};
		if (args.at(-1) === "claude") {
			await write(root, { ".claude/skills/graphify/SKILL.md": "claude" });
			await append(".claude/CLAUDE.md", REGISTRATION);
			await append("CLAUDE.md", SECTION);
			await settings(".claude/settings.json", "{hooks}");
		} else if (args.at(-1) === "codex") {
			await write(root, { ".codex/skills/graphify/SKILL.md": "codex" });
			await append("AGENTS.md", SECTION);
			await settings(".codex/hooks.json", "{hook-check}");
		} else if (args[0] === "hook") {
			const raw = git(root, "rev-parse", "--git-path", "hooks").trim();
			const dir = path.resolve(root, raw);
			// graphify refuses a hooks directory outside the repository and falls back to git's own.
			const to =
				dir.startsWith(await fs.realpath(root)) || !path.isAbsolute(raw) ? dir : path.join(root, ".git/hooks");
			const hooks = path.basename(to) === "_" ? path.dirname(to) : to;
			for (const name of ["post-commit", "post-merge"])
				await write(hooks, {
					[name]: "#!/bin/sh\n# graphify-hook-start\n_PINNED='/Users/me/bin/python'\nrebuild\n",
				});
		}
		return ok("done");
	};
}

const install = (root: string, run = graphify()) => installAgents(root, { run, bin: "graphify" });

test("ignoreGraph adds graphify-out/ to .gitignore once, and git agrees", async () => {
	const root = await repo({ ".gitignore": "dist/" });
	expect((await ignoreGraph(root, realRun)).text).toBe(".gitignore: added graphify-out/");
	const text = await read(root, ".gitignore");
	expect(text).toStartWith("dist/\n");
	expect(git(root, "check-ignore", "graphify-out/graph.json", "dist/a").trim().split("\n")).toHaveLength(2);
	expect((await ignoreGraph(root, realRun)).text).toContain("already lists");
	expect(await read(root, ".gitignore")).toBe(text);
});

test("ignoreGraph shares an ignore only this clone had, and respects a committed graph and a plain directory", async () => {
	const local = await repo({ ".git/info/exclude": "/graphify-out/\n" });
	expect((await ignoreGraph(local, realRun)).text).toBe(".gitignore: added graphify-out/");

	const committed = await repo({ "graphify-out/graph.json": "{}" });
	git(committed, "add", ".");
	expect((await ignoreGraph(committed, realRun)).text).toContain("commits graphify-out/");
	expect(await read(committed, ".gitignore")).toBeNull();

	const plain = await tempDir();
	expect((await ignoreGraph(plain, realRun)).text).toContain("not a git repository");
	expect(await read(plain, ".gitignore")).toBeNull();
});

test("writeGraphifyIgnore writes a starting file and never replaces one", async () => {
	const root = await repo();
	await writeGraphifyIgnore(root);
	expect(await read(root, ".graphifyignore")).toBe(GRAPHIFY_IGNORE);
	await write(root, { ".graphifyignore": "mine\n" });
	expect((await writeGraphifyIgnore(root)).text).toContain("left as it is");
	expect(await read(root, ".graphifyignore")).toBe("mine\n");
});

test("installAgents writes the rules once, in AGENTS.md, and leaves nothing that hides it from omp", async () => {
	const root = await repo({ "AGENTS.md": "# Guide\n" });
	expect((await install(root)).every(step => step.ok)).toBe(true);
	expect(await read(root, "AGENTS.md")).toBe(`# Guide\n\n${SECTION}`);
	expect(await read(root, "CLAUDE.md")).toBe("@AGENTS.md\n");
	expect(await read(root, ".claude/CLAUDE.md")).toBeNull();
	expect(await read(root, ".claude/settings.json")).toBe("{hooks}");
	expect(await read(root, ".codex/hooks.json")).toBeNull();
	expect(await read(root, ".codex/skills/graphify/SKILL.md")).toBe("codex");

	// Again: the same files, and no backup of settings that were already right.
	await install(root);
	expect(await read(root, "AGENTS.md")).toBe(`# Guide\n\n${SECTION}`);
	expect(await read(root, "CLAUDE.md")).toBe("@AGENTS.md\n");
	expect(await read(root, ".claude/settings.json.graphify-bak")).toBeNull();
});

test("installAgents keeps what was in CLAUDE.md, .claude/CLAUDE.md and .codex/hooks.json", async () => {
	const imports = await repo({
		"AGENTS.md": "# Guide\n",
		"CLAUDE.md": "@AGENTS.md\n\n## Mine\n",
		".claude/CLAUDE.md": "# My notes\n",
		".codex/hooks.json": "{mine}",
	});
	await install(imports);
	expect(await read(imports, "CLAUDE.md")).toBe("@AGENTS.md\n\n## Mine\n");
	expect(await read(imports, ".claude/CLAUDE.md")).toStartWith("# My notes\n");
	expect(await read(imports, ".codex/hooks.json")).toBe("{mine}");

	// Without the import Claude Code would never see AGENTS.md, so it gets the rules in its own file.
	const own = await repo({ "CLAUDE.md": "# Claude\nSee `@AGENTS.md`.\n" });
	await install(own);
	expect(await read(own, "CLAUDE.md")).toBe(`# Claude\nSee \`@AGENTS.md\`.\n\n${SECTION}`);

	const linked = await repo({ "AGENTS.md": "# Guide\n" });
	await fs.symlink("AGENTS.md", path.join(linked, "CLAUDE.md"));
	await install(linked);
	expect((await fs.lstat(path.join(linked, "CLAUDE.md"))).isSymbolicLink()).toBe(true);
	expect(await read(linked, "AGENTS.md")).toBe(`# Guide\n\n${SECTION}`);
});

test("installAgents removes a .claude/CLAUDE.md an earlier graphify install left", async () => {
	const root = await repo({ ".claude/CLAUDE.md": REGISTRATION });
	await install(root);
	expect(await read(root, ".claude/CLAUDE.md")).toBeNull();
});

test("installAgents reports the installer that failed and still finishes the other", async () => {
	const root = await repo({ "CLAUDE.md": "# Claude\n" });
	const steps = await install(
		root,
		graphify(call => (call.args.at(-1) === "codex" ? ok("reading\nerror: hooks.json is not JSON", 1) : undefined)),
	);
	expect(steps.map(step => step.ok)).toEqual([true, false]);
	expect(steps[1]?.text).toContain("error: hooks.json is not JSON");
	expect(await read(root, "CLAUDE.md")).toContain(SECTION);
	const gone = await install(
		await repo(),
		graphify(() => missing),
	);
	expect(gone.every(step => !step.ok)).toBe(true);
});

test("disableCodexCopy adds one entry to any list it can read, and keeps the rest of the file", () => {
	const entries = (text: string | null) => {
		const config: unknown = Bun.YAML.parse(text ?? "");
		return config && typeof config === "object" && "disabledExtensions" in config ? config.disabledExtensions : null;
	};
	expect(entries(disableCodexCopy(""))).toEqual([CODEX_COPY]);
	expect(disableCodexCopy("# mine\nmodel: a")).toStartWith("# mine\nmodel: a\n");
	const block = "a: 1\ndisabledExtensions: # off\n    - skill:pdf\nb: 2 # kept\n";
	expect(entries(disableCodexCopy(block))).toEqual([CODEX_COPY, "skill:pdf"]);
	expect(disableCodexCopy(block)).toEndWith("b: 2 # kept\n");
	expect(entries(disableCodexCopy("disabledExtensions:\n- skill:pdf\n"))).toEqual([CODEX_COPY, "skill:pdf"]);
	expect(entries(disableCodexCopy('disabledExtensions: ["skill:pdf", x]\n'))).toEqual([CODEX_COPY, "skill:pdf", "x"]);
	expect(entries(disableCodexCopy("disabledExtensions: []\n"))).toEqual([CODEX_COPY]);
	const done = disableCodexCopy(block)!;
	expect(disableCodexCopy(done)).toBe(done);
	for (const unreadable of ["disabledExtensions: pdf\n", "disabledExtensions:\n", "a: [\n", "- a\n"])
		expect(disableCodexCopy(unreadable)).toBeNull();
});

test("configureOmp leaves a config it cannot edit alone and says what to add", async () => {
	const root = await repo({ ".omp/config.yml": "disabledExtensions: pdf\n" });
	const step = await configureOmp(root);
	expect(step.ok).toBe(false);
	expect(step.text).toContain(CODEX_COPY);
	expect(await read(root, ".omp/config.yml")).toBe("disabledExtensions: pdf\n");
});

test("installHooks: git's own directory, a committed one, Husky's, and one outside the repository", async () => {
	const tools = { run: graphify(), bin: "graphify" };
	const plain = await repo();
	expect(await installHooks(plain, tools)).toEqual({ ok: true, text: expect.stringContaining("rebuild the graph") });
	expect(await read(plain, ".git/hooks/post-commit")).toContain("_PINNED='/Users/me/bin/python'");

	const committed = await repo();
	git(committed, "config", "core.hooksPath", ".githooks");
	expect(await installHooks(committed, tools)).toMatchObject({ ok: true, tracked: ".githooks" });
	for (const name of ["post-commit", "post-merge"])
		expect(await read(committed, `.githooks/${name}`)).toContain("\n_PINNED=''\nrebuild\n");

	const husky = await repo({ ".husky/_/h": "" });
	git(husky, "config", "core.hooksPath", ".husky/_");
	expect(await installHooks(husky, tools)).toMatchObject({ ok: true, tracked: ".husky" });

	const elsewhere = await repo();
	const shared = await tempDir();
	git(elsewhere, "config", "core.hooksPath", shared);
	const step = await installHooks(elsewhere, tools);
	expect(step.ok).toBe(false);
	expect(step.text).toContain(`from ${shared} (core.hooksPath), so they will not run`);

	expect(await installHooks(await tempDir(), tools)).toMatchObject({
		ok: true,
		text: expect.stringContaining("skipped"),
	});
});

test("installHooks finds committed hooks from a project below the repository root", async () => {
	const top = await repo({ "app/a.ts": "" });
	git(top, "config", "core.hooksPath", ".githooks");
	const run: Run = (program, args, options) =>
		graphify()(program, args, program === "graphify" ? { ...options, cwd: top } : options);
	const step = await installHooks(path.join(top, "app"), { run, bin: "graphify" });
	expect(step).toMatchObject({ ok: true, tracked: path.join("..", ".githooks") });
	expect(await read(top, ".githooks/post-commit")).toContain("_PINNED=''");
});

test("sharing names what changed and what git keeps from other clones", async () => {
	const root = await repo({ ".gitignore": ".claude/\n", "AGENTS.md": "a", "src/a.ts": "" });
	await install(root);
	const { changed, ignored } = await sharing(root, realRun, []);
	expect(changed).toEqual([".gitignore", "AGENTS.md", "CLAUDE.md", ".codex/skills/graphify"]);
	expect(ignored).toContain(".claude/skills/graphify");
	expect(ignored).not.toContain("AGENTS.md");
});

test.skipIf(!Bun.which("graphify"))("the installed graphify: setup twice gives the same files", async () => {
	const root = await repo({ "AGENTS.md": "# Guide\n", "src/a.ts": "export const a = () => 1;\n" });
	git(root, "config", "core.hooksPath", ".githooks");
	const tools = { run: realRun, bin: "graphify" };
	const once = async () => {
		const steps = [...(await installAgents(root, tools)), await configureOmp(root), await installHooks(root, tools)];
		expect(steps.filter(step => !step.ok)).toEqual([]);
		const files = git(root, "ls-files", "--others", "--exclude-standard").trim().split("\n");
		return Promise.all(files.map(async file => [file, await read(root, file)] as const));
	};
	const first = await once();
	const names = first.map(([file]) => file);
	for (const file of [".claude/skills/graphify/SKILL.md", ".codex/skills/graphify/SKILL.md", ".omp/config.yml"])
		expect(names).toContain(file);
	for (const file of [".claude/CLAUDE.md", ".codex/hooks.json"]) expect(names).not.toContain(file);
	expect(names.filter(file => file.endsWith(".graphify-bak"))).toEqual([]);
	expect(await read(root, "AGENTS.md")).toContain("## graphify");
	expect(await read(root, ".claude/settings.json")).toContain("graphify hook-guard search");
	// Nothing committed names this machine.
	for (const [file, text] of first) if (!file.includes("/skills/")) expect(text).not.toContain(process.env.HOME!);
	expect(await once()).toEqual(first);
});
