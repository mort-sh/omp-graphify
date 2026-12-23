#!/usr/bin/env bun
/**
 * Release tooling shared by the mort-sh omp extensions. This file is identical in omp-portkey-integration,
 * omp-sidebar-extension, omp-software-factory and omp-worktrunk-extension: change it in all four. Per-repository settings
 * live in `.config/release.json`; CONTRIBUTING.md describes the flow.
 *
 *   bun scripts/release.ts check
 *       Runs the configured checks: the gate every push runs on your machine, `prepare` runs first and CI runs again
 *       before it publishes.
 *   bun scripts/release.ts prepare <x.y.z | major | minor | patch> [--dry-run]
 *       From origin/main: moves CHANGELOG.md's `## Unreleased` notes under `## <version> - <date>`, sets the version in
 *       every manifest, runs the checks, commits `chore(release): v<version>` on `release/v<version>`, pushes it and opens
 *       the release pull request. Merging it releases.
 *   bun scripts/release.ts publish [--dry-run]
 *       For the version in package.json at HEAD (CI runs it when a release pull request reaches main): tags the commit that bumped the
 *       version to it `v<version>` (annotated) unless that tag exists, creates the GitHub release from the changelog
 *       notes unless it exists, and asks mort-mart to pin the release. Does nothing when both exist, or when the
 *       version was never bumped (a repository's first version is released by the next bump). Needs full history.
 *   bun scripts/release.ts notes [<version>]
 *       Prints a version's changelog notes (default: the version in package.json).
 *
 * mort-mart (github.com/mort-sh/mort-mart) pins every extension's newest `v*` tag on its own: its sync-releases
 * workflow runs daily, and `publish` starts it at once with `gh workflow run` (in CI only when the MORT_MARKET_TOKEN
 * secret is set; a token that may run workflows in mort-mart).
 */
import { readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";

const MARKET_REPO = "mort-sh/mort-mart";
const MARKET_WORKFLOW = "sync-releases.yml";
const BASE = "main";

export interface ReleaseConfig {
	/** The entry's name in mort-mart's catalog; also the repository name under mort-sh. */
	name: string;
	/** Directory with package.json and CHANGELOG.md, relative to the repository root. */
	packageDir: string;
	/** Other files that carry the version once as `"version": "<x.y.z>"`, relative to the repository root. */
	versionFiles: string[];
	/** Shell commands run in packageDir, in order: the release gate. */
	checks: string[];
}

class Failure extends Error {}

// ---------------------------------------------------------------------------------------------- versions

export type Version = readonly [number, number, number];

/** A plain `x.y.z` version (no `v`, no pre-release), or undefined. */
export function parseVersion(text: string): Version | undefined {
	const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(text);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function compareVersions(a: string, b: string): number {
	const x = parseVersion(a);
	const y = parseVersion(b);
	if (!x || !y) throw new Failure(`not an x.y.z version: ${x ? b : a}`);
	return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The version a `prepare` argument names: an explicit `x.y.z` above `current`, or a semver bump of it. */
export function nextVersion(current: string, spec: string): string {
	const [major, minor, patch] = parseVersion(current) ?? [];
	if (major === undefined || minor === undefined || patch === undefined) {
		throw new Failure(`package.json version ${current} is not x.y.z`);
	}
	if (spec === "major") return `${major + 1}.0.0`;
	if (spec === "minor") return `${major}.${minor + 1}.0`;
	if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
	const explicit = spec.replace(/^v/, "");
	if (!parseVersion(explicit)) throw new Failure(`"${spec}" is neither x.y.z nor major, minor or patch`);
	if (compareVersions(explicit, current) <= 0) throw new Failure(`${explicit} is not above the current ${current}`);
	return explicit;
}

/** The highest `vX.Y.Z` tag in `git ls-remote --tags` output (pre-release tags are ignored). */
export function latestTag(lsRemote: string): string | undefined {
	let latest: string | undefined;
	for (const line of lsRemote.split("\n")) {
		const version = /\trefs\/tags\/v(\d+\.\d+\.\d+)$/.exec(line.trim())?.[1];
		if (version && parseVersion(version) && (!latest || compareVersions(version, latest) > 0)) latest = version;
	}
	return latest;
}

// ---------------------------------------------------------------------------------------------- files

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const versionField = (version: string): RegExp => new RegExp(`("version"\\s*:\\s*")${escapeRegExp(version)}(")`, "g");

/** Replaces the one `"version": "<from>"` in a manifest, keeping its formatting. */
export function setVersion(text: string, from: string, to: string, file: string): string {
	const count = text.match(versionField(from))?.length ?? 0;
	if (count !== 1) throw new Failure(`${file} has ${count} "version": "${from}" fields, expected exactly one`);
	return text.replace(versionField(from), `$1${to}$2`);
}

/** Whether a manifest carries `"version": "<version>"` exactly once. */
export function hasVersion(text: string, version: string): boolean {
	return (text.match(versionField(version))?.length ?? 0) === 1;
}

const HEADING = /^## /;

/** Start and end line of the `## ` section whose heading matches, or undefined. */
function section(lines: string[], heading: (line: string) => boolean): { start: number; end: number } | undefined {
	const start = lines.findIndex(heading);
	if (start < 0) return undefined;
	const next = lines.findIndex((line, i) => i > start && HEADING.test(line));
	return { start, end: next < 0 ? lines.length : next };
}

const trimBlank = (lines: string[]): string[] => {
	const first = lines.findIndex(l => l.trim() !== "");
	if (first < 0) return [];
	const last = lines.findLastIndex(l => l.trim() !== "");
	return lines.slice(first, last + 1);
};

const isVersionHeading = (version: string) => (line: string) =>
	line === `## ${version}` || line.startsWith(`## ${version} `);

/** A version's notes: the body of its `## <version> - <date>` section. */
export function changelogNotes(text: string, version: string): string {
	const lines = text.split("\n");
	const found = section(lines, isVersionHeading(version));
	if (!found) throw new Failure(`CHANGELOG.md has no "## ${version} - <date>" section`);
	const body = trimBlank(lines.slice(found.start + 1, found.end));
	if (body.length === 0) throw new Failure(`CHANGELOG.md's "## ${version}" section is empty`);
	return body.join("\n");
}

/** Moves the `## Unreleased` notes under `## <version> - <date>` and leaves an empty `## Unreleased` above them. */
export function releaseChangelog(text: string, version: string, date: string): string {
	const lines = text.split("\n");
	if (section(lines, isVersionHeading(version)))
		throw new Failure(`CHANGELOG.md already has a "## ${version}" section`);
	const unreleased = section(lines, line => line.trim() === "## Unreleased");
	if (!unreleased) throw new Failure('CHANGELOG.md has no "## Unreleased" section');
	const body = trimBlank(lines.slice(unreleased.start + 1, unreleased.end));
	if (body.length === 0) {
		throw new Failure('CHANGELOG.md\'s "## Unreleased" section is empty: list the changes this release ships first');
	}
	const rest = lines.slice(unreleased.end);
	return [
		...lines.slice(0, unreleased.start),
		"## Unreleased",
		"",
		`## ${version} - ${date}`,
		"",
		...body,
		...(rest.length > 0 ? ["", ...rest] : [""]),
	].join("\n");
}

export function parseConfig(text: string): ReleaseConfig {
	const raw: unknown = JSON.parse(text);
	const fail = (what: string): never => {
		throw new Failure(`.config/release.json: ${what}`);
	};
	if (!raw || typeof raw !== "object") return fail("not an object");
	const { name, packageDir, versionFiles, checks } = raw as Record<string, unknown>;
	if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name)) fail('"name" must be the catalog entry name');
	if (typeof packageDir !== "string") fail('"packageDir" must be a path');
	const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === "string");
	if (!strings(versionFiles)) fail('"versionFiles" must be a list of paths');
	if (!strings(checks) || checks.length === 0) fail('"checks" must list at least one command');
	return { name, packageDir, versionFiles, checks } as ReleaseConfig;
}

// ---------------------------------------------------------------------------------------------- process

const log = (message: string): void => {
	process.stderr.write(`release: ${message}\n`);
};

function run(argv: string[], cwd: string, input?: string): string {
	const proc = Bun.spawnSync(argv, {
		cwd,
		stdin: input === undefined ? "ignore" : Buffer.from(input),
		stdout: "pipe",
		stderr: "pipe",
	});
	if (proc.exitCode !== 0) {
		throw new Failure(`${argv.join(" ")} failed (exit ${proc.exitCode}):\n${proc.stderr.toString().trim()}`);
	}
	return proc.stdout.toString();
}

/** Runs a command whose output the user should see; returns whether it succeeded. */
function show(argv: string[], cwd: string, env?: Record<string, string>): boolean {
	const proc = Bun.spawnSync(argv, { cwd, env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" });
	return proc.exitCode === 0;
}

const succeeds = (argv: string[], cwd: string): boolean =>
	Bun.spawnSync(argv, { cwd, stdout: "ignore", stderr: "ignore" }).exitCode === 0;

interface Repo {
	root: string;
	config: ReleaseConfig;
	pkgDir: string;
	manifest: string;
	changelog: string;
}

function repo(): Repo {
	const root = run(["git", "rev-parse", "--show-toplevel"], import.meta.dir).trim();
	const config = parseConfig(readFileSync(path.join(root, ".config/release.json"), "utf8"));
	return {
		root,
		config,
		pkgDir: path.join(root, config.packageDir),
		manifest: path.posix.join(config.packageDir, "package.json"),
		changelog: path.posix.join(config.packageDir, "CHANGELOG.md"),
	};
}

function packageVersion(json: string, where: string): string {
	const version: unknown = (JSON.parse(json) as { version?: unknown }).version;
	if (typeof version !== "string") throw new Failure(`${where} has no version`);
	return version;
}

/**
 * The commit that set the manifest's version to `version`: the newest commit on HEAD's first-parent line whose manifest
 * says `version` while its first parent's says another. Undefined when no commit bumped it to that version (the
 * repository's first version), so publish never tags an arbitrary commit.
 */
export function releaseCommit(root: string, manifest: string, version: string): string | undefined {
	const versionAt = (rev: string): string | undefined => {
		const proc = Bun.spawnSync(["git", "show", `${rev}:${manifest}`], {
			cwd: root,
			stdout: "pipe",
			stderr: "ignore",
		});
		if (proc.exitCode !== 0) return undefined;
		try {
			return packageVersion(proc.stdout.toString(), manifest);
		} catch {
			return undefined;
		}
	};
	const commits = run(["git", "log", "--first-parent", "--format=%H", "HEAD", "--", manifest], root).split("\n");
	for (const commit of commits.filter(Boolean)) {
		if (versionAt(commit) !== version) return undefined;
		const before = versionAt(`${commit}^`);
		if (before !== version) return before === undefined ? undefined : commit;
	}
	return undefined;
}

function runChecks({ config, pkgDir }: Repo): void {
	for (const command of config.checks) {
		log(`check: ${command}`);
		if (!show(["sh", "-c", command], pkgDir)) throw new Failure(`check failed: ${command}`);
	}
	log(`all ${config.checks.length} checks passed`);
}

// ---------------------------------------------------------------------------------------------- commands

function prepare(r: Repo, spec: string, dryRun: boolean): void {
	const { root, config } = r;
	if (run(["git", "status", "--porcelain", "--untracked-files=no"], root).trim() !== "") {
		throw new Failure("the working tree has uncommitted changes; commit or stash them first");
	}
	run(["git", "fetch", "-q", "origin", BASE], root);
	const at = (file: string): string => run(["git", "show", `origin/${BASE}:${file}`], root);
	const current = packageVersion(at(r.manifest), `${r.manifest} on origin/${BASE}`);
	const version = nextVersion(current, spec);
	const tag = `v${version}`;
	const branch = `release/${tag}`;
	if (latestTag(run(["git", "ls-remote", "--tags", "origin", `refs/tags/${tag}`], root))) {
		throw new Failure(`${tag} already exists on origin`);
	}
	if (run(["git", "ls-remote", "--heads", "origin", branch], root).trim() !== "") {
		throw new Failure(`${branch} already exists on origin; finish or delete that release first`);
	}

	const date = new Date().toISOString().slice(0, 10);
	const files = new Map<string, string>([[r.changelog, releaseChangelog(at(r.changelog), version, date)]]);
	for (const file of [r.manifest, ...config.versionFiles])
		files.set(file, setVersion(at(file), current, version, file));
	const notes = changelogNotes(files.get(r.changelog) ?? "", version);

	log(`${config.name} ${current} -> ${version}`);
	log(`files: ${[...files.keys()].join(", ")}`);
	process.stdout.write(`${notes}\n`);
	if (dryRun) {
		log("dry run: nothing written, committed or pushed");
		return;
	}

	run(["git", "switch", "-q", "-c", branch, `origin/${BASE}`], root);
	try {
		if (!show(["bun", "install", "--frozen-lockfile"], r.pkgDir)) throw new Failure("bun install failed");
		runChecks(r);
	} catch (error) {
		run(["git", "switch", "-q", "-"], root);
		run(["git", "branch", "-q", "-D", branch], root);
		throw error;
	}
	for (const [file, text] of files) writeFileSync(path.join(root, file), text);
	run(["git", "add", "--", ...files.keys()], root);
	run(["git", "commit", "-q", "-m", `chore(release): ${tag}`], root);
	if (!show(["git", "push", "-q", "-u", "origin", branch], root)) throw new Failure(`pushing ${branch} failed`);
	const body = [
		`Releases ${config.name} ${tag}. Merging it tags the resulting commit on main \`${tag}\`, publishes the GitHub release with`,
		"the notes below and pins it in mort-mart.",
		"",
		notes,
	].join("\n");
	const url = run(
		["gh", "pr", "create", "--base", BASE, "--head", branch, "--title", `chore(release): ${tag}`, "--body-file", "-"],
		root,
		body,
	).trim();
	log(`opened ${url}`);
}

function publish(r: Repo, dryRun: boolean): void {
	const { root, config } = r;
	const version = packageVersion(readFileSync(path.join(root, r.manifest), "utf8"), r.manifest);
	const tag = `v${version}`;
	for (const file of config.versionFiles) {
		if (!hasVersion(readFileSync(path.join(root, file), "utf8"), version)) {
			throw new Failure(`${file} does not carry version ${version} like ${r.manifest}`);
		}
	}

	const tags = run(["git", "ls-remote", "--tags", "origin"], root);
	const tagged = new RegExp(`\\trefs/tags/${escapeRegExp(tag)}$`, "m").test(tags);
	const released = tagged && succeeds(["gh", "release", "view", tag], root);
	if (tagged && released) {
		log(`${tag} is already tagged and released; nothing to do`);
		return;
	}
	const latest = latestTag(tags);
	if (!tagged && latest && compareVersions(version, latest) <= 0) {
		throw new Failure(`${r.manifest} says ${version}, which is not above the latest tag v${latest}`);
	}
	if (!tagged && run(["git", "rev-parse", "--is-shallow-repository"], root).trim() === "true") {
		throw new Failure("publish needs the full history to find the release commit: fetch with --unshallow");
	}
	const commit = tagged ? undefined : releaseCommit(root, r.manifest, version);
	if (!tagged && !commit) {
		log(`no commit bumped ${r.manifest} to ${version} (its first version); the next release is the first tag`);
		return;
	}
	const notes = changelogNotes(readFileSync(path.join(root, r.changelog), "utf8"), version);
	log(`${config.name} ${tag}: ${commit ? `tag ${commit.slice(0, 7)}` : "tagged already"}, create the GitHub release`);
	if (dryRun) {
		process.stdout.write(`${notes}\n`);
		log("dry run: nothing tagged, released or dispatched");
		return;
	}

	if (commit) {
		run(["git", "tag", "-a", tag, "-m", tag, commit], root);
		run(["git", "push", "-q", "origin", `refs/tags/${tag}`], root);
		log(`pushed ${tag}`);
	}
	run(["gh", "release", "create", tag, "--title", tag, "--notes-file", "-", "--verify-tag"], root, notes);
	log(`released ${tag}`);
	syncMarket(config.name, root);
}

/** Starts mort-mart's sync now; its daily schedule picks the release up when this cannot. */
function syncMarket(name: string, root: string): void {
	const token = process.env.MORT_MARKET_TOKEN;
	if (process.env.CI && !token) {
		log(`no MORT_MARKET_TOKEN: mort-mart's daily sync will pin this release`);
		return;
	}
	const argv = ["gh", "workflow", "run", MARKET_WORKFLOW, "-R", MARKET_REPO, "-f", `entry=${name}`];
	if (show(argv, root, token ? { GH_TOKEN: token } : undefined)) {
		log(`started ${MARKET_REPO}'s ${MARKET_WORKFLOW} for ${name}`);
	} else {
		log(`could not start ${MARKET_WORKFLOW}; mort-mart's daily sync will pin this release`);
	}
}

// ---------------------------------------------------------------------------------------------- main

const USAGE = `usage: bun scripts/release.ts <command>

  check                                     run the release gate (configured checks)
  prepare <x.y.z|major|minor|patch> [--dry-run]
                                            open the release pull request
  publish [--dry-run]                       tag and release the version at HEAD, then pin it in mort-mart
  notes [<version>]                         print a version's changelog notes`;

function main(argv: string[]): void {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			"dry-run": { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
		},
	});
	const [command, ...rest] = positionals;
	if (values.help || !command) {
		process.stdout.write(`${USAGE}\n`);
		if (!command && !values.help) process.exitCode = 1;
		return;
	}
	const dryRun = values["dry-run"] ?? false;
	const arity = (n: number): void => {
		if (rest.length > n) throw new Failure(`too many arguments for ${command}\n${USAGE}`);
	};
	const r = repo();
	switch (command) {
		case "check":
			arity(0);
			return runChecks(r);
		case "prepare": {
			arity(1);
			const [spec] = rest;
			if (!spec) throw new Failure(`prepare needs a version: x.y.z, major, minor or patch\n${USAGE}`);
			return prepare(r, spec, dryRun);
		}
		case "publish":
			arity(0);
			return publish(r, dryRun);
		case "notes": {
			arity(1);
			const version =
				rest[0]?.replace(/^v/, "") ??
				packageVersion(readFileSync(path.join(r.root, r.manifest), "utf8"), r.manifest);
			process.stdout.write(`${changelogNotes(readFileSync(path.join(r.root, r.changelog), "utf8"), version)}\n`);
			return;
		}
		default:
			throw new Failure(`unknown command ${command}\n${USAGE}`);
	}
}

if (import.meta.main) {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		const usage = (error as { code?: unknown }).code?.toString().startsWith("ERR_PARSE_ARGS");
		if (!(error instanceof Failure) && !usage) throw error;
		log(`${(error as Error).message}${usage ? `\n${USAGE}` : ""}`);
		process.exitCode = 1;
	}
}
