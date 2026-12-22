import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The local checks (.githooks/pre-push, scripts/ci.sh, scripts/check-commits.sh, scripts/setup-hooks.sh) in a throwaway
// repository whose gate is a stand-in: only the commit counts, and a failure stops the push.
const ROOT = resolve(import.meta.dir, "..");
const GITHUB = "https://github.com/a/b";
const ZERO = "0".repeat(40);
const work = mkdtempSync(join(tmpdir(), "local-ci-test-"));
const repo = join(work, "repo");
const env: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env))
	if (value !== undefined && !key.startsWith("GIT_") && !["BASE", "HEAD", "TITLE", "FORCE"].includes(key))
		env[key] = value;
Object.assign(env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", TMPDIR: work });

function sh(argv: string[], options: { input?: string; env?: Record<string, string> } = {}) {
	const proc = Bun.spawnSync(argv, {
		cwd: repo,
		env: { ...env, ...options.env },
		stdin: Buffer.from(options.input ?? ""),
		stdout: "pipe",
		stderr: "pipe",
	});
	return { code: proc.exitCode, out: `${proc.stdout}${proc.stderr}` };
}
const git = (...args: string[]): string => {
	const { code, out } = sh(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", ...args]);
	if (code !== 0) throw new Error(out);
	return out.trim();
};
const commit = (subject: string): string => {
	git("add", "-A");
	git("commit", "-q", "--allow-empty", "-m", subject);
	return git("rev-parse", "HEAD");
};
const push = (sha: string, ref = "refs/heads/x", url = GITHUB) =>
	sh(["sh", ".githooks/pre-push", "origin", url], { input: `refs/heads/x ${sha} ${ref} ${ZERO}\n` });

beforeAll(() => {
	mkdirSync(join(repo, "scripts"), { recursive: true });
	cpSync(join(ROOT, ".githooks"), join(repo, ".githooks"), { recursive: true });
	for (const file of ["ci.sh", "check-commits.sh", "setup-hooks.sh"])
		cpSync(join(ROOT, "scripts", file), join(repo, "scripts", file));
	writeFileSync(
		join(repo, "Makefile"),
		"COMMIT ?= HEAD\nci:\n\t@sh scripts/ci.sh $(COMMIT) ci-conventions ci-gate\n" +
			"ci-conventions:\n\t@sh scripts/check-commits.sh\nci-gate:\n\t@test ! -e broken\n",
	);
	git("init", "-q", "-b", "main");
	commit("feat: start");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

test("a push is checked on its commit, never on uncommitted changes, and a pass is remembered", () => {
	const good = commit("feat: good");
	writeFileSync(join(repo, "broken"), "");
	const first = push(good);
	expect(first.out).toContain("uncommitted changes are not checked");
	expect(first.out).toContain("ci: passed");
	expect(first.code).toBe(0);
	expect(push(good).out).toContain("ci-gate already passed on these files");
	const bad = commit("fix: break it");
	expect(push(bad).code).not.toBe(0);
	expect(push(bad).out).toContain("ci-gate FAILED");
	expect(push(good).code).toBe(0);
});

test("a bad commit subject or pull request title stops it", () => {
	git("rm", "-q", "--ignore-unmatch", "broken");
	expect(commit("fix: mend it")).toBeTruthy();
	expect(sh(["make", "ci"], { env: { TITLE: "Add things" } }).out).toContain("Not a one-line Conventional Commit");
	expect(sh(["make", "ci"]).code).toBe(0);
	expect(push(commit("oops")).code).not.toBe(0);
});

test("tags, deletions and pushes to a folder on this machine are not checked", () => {
	const head = git("rev-parse", "HEAD"); // its subject would fail
	expect(push(head, "refs/tags/v1").code).toBe(0);
	expect(push(ZERO).code).toBe(0);
	expect(push(head, "refs/heads/x", "/tmp/elsewhere").code).toBe(0);
});

test("setup keeps hooks that were already there running", () => {
	const old = join(work, "old");
	mkdirSync(old);
	writeFileSync(join(old, "pre-push"), "#!/bin/sh\necho old hook ran\nexit 3\n");
	chmodSync(join(old, "pre-push"), 0o755);
	git("config", "core.hooksPath", old);
	for (const _ of [1, 2]) expect(sh(["sh", "scripts/setup-hooks.sh"]).code).toBe(0);
	expect(git("config", "core.hooksPath")).toBe(".githooks");
	const pushed = push(git("rev-parse", "HEAD~1"));
	expect(pushed.out).toContain("old hook ran");
	expect(pushed.code).toBe(3);
});
