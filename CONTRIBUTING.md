# Contributing to omp-graphify

omp-graphify is one of the mort-sh omp extensions, with
[omp-portkey-integration](https://github.com/mort-sh/omp-portkey-integration),
[omp-sidebar-extension](https://github.com/mort-sh/omp-sidebar-extension),
[omp-software-factory](https://github.com/mort-sh/omp-software-factory) and
[omp-worktrunk-extension](https://github.com/mort-sh/omp-worktrunk-extension). Users install them from the
[mort-mart](https://github.com/mort-sh/mort-mart) catalog. All four follow the conventions below, share the
`Makefile`, `scripts/release.ts`, `scripts/omp-integration.ts`, the local checks (`.githooks/`, `scripts/*.sh` and
`scripts/local-ci.test.ts`), the workflows, `.github/omp-integration.Dockerfile` and
the issue and pull request templates word for word, and keep their own settings in `.config/release.json` and
`.config/omp-integration.json`. Change a shared file in all four repositories at once.

The settings panel, `src/settings-panel.ts` with its test `test/settings-panel.test.ts`, is shared the same way by
every extension but omp-software-factory, whose `/factory` panel it is modelled on. Each extension opens it from its
settings command and hands it a model of its own settings. omp-graphify draws its own tabbed `/graphify` panel instead,
modelled on `/factory` as well, and builds its Settings tab from the shared panel's views.

## Commits

One logical change per commit, with a one-line [Conventional Commits](https://www.conventionalcommits.org/) subject:

```text
type(scope): what the change does, in the imperative
```

| Type | For |
|---|---|
| `feat` | a new capability users can see |
| `fix` | a bug fix users can see |
| `perf` | faster or lighter, same behaviour |
| `refactor` | restructuring with no change in behaviour |
| `docs` | README, CONTRIBUTING, comments |
| `test` | tests only |
| `build`, `ci` | dependencies, scripts, workflows |
| `chore` | everything else, including `chore(release): vX.Y.Z` |
| `revert` | undoing an earlier commit |

The scope is optional and names the area (`guard`, `graph`, `tool`). `!` after the type or scope (`feat!:`) marks a
breaking change. Keep the subject under 72 characters; add a body only when the reason is not obvious from the diff.
Never add `Co-Authored-By` or other trailers: mort-mart's identity-scrub hooks rewrite author identities, and a
trailer would survive them. The checks before a push and a merge reject a title or subject that does not follow this.

## Pull requests

- Branch from `main`. Worktrees go through worktrunk: `wt switch --create <branch>`.
- The title is a Conventional Commit subject: pull requests are squash-merged and the title becomes the commit on `main`.
- Fill in the template. The checks run on your machine, not on GitHub (below). `make help` lists the other shortcuts.
- A change users can see adds a line under `## Unreleased` in `CHANGELOG.md`, written for users: what changed for them,
  not how.
- Regenerate the README pictures with `bun run screenshots` when what omp shows, or text the pictures quote, changes.

## Checks

GitHub Actions minutes are limited, so nothing runs there on a push or a pull request. The checks run on your machine,
and GitHub runs them once more when a release is cut. `make setup` switches this on in each clone.

| When | What runs |
|---|---|
| `git push` | the commit subjects and the release gate (`bun scripts/release.ts check`, the checks in `.config/release.json`) |
| `make ci` | the same, then the omp integration below |
| `make ship PR=12` | everything, on the pull request merged with `main`, then the squash merge |
| a release pull request reaches `main` | GitHub: the release gate and the omp integration, then the release |

Each run checks a clean copy of the commit, so commit first. What passed is remembered for a day, so a push after
`make ci` takes about a second. GitHub shows no checks on a pull request, so merge with `make ship`, not on the website.
It refuses a pull request from a fork until you have read it, because its code runs on your machine.

## Integration with omp

`bun scripts/omp-integration.ts` installs the extension into a throwaway omp home the way mort-mart does
(`omp plugin marketplace add`, then `omp plugin install`) and drives real omp sessions with it against a stub model on
127.0.0.1. It checks that omp offers the extension's tools and lists its slash commands, that each step in
`.config/omp-integration.json` works (a tool call, a prompt, or a command typed into omp's TUI), and that omp logged no
extension error. It tests the `omp` on your PATH and never touches your own omp home.

`--docker` builds `.github/omp-integration.Dockerfile` with the newest omp (`--omp <version or tag>` for another) and
the config's `setup` (the tools the extension wraps), then runs the same checks in it. `make ci` and `make ship` do that,
or test the omp installed on your machine when Docker is not running, and the **omp integration** workflow does it
before each release. Between releases, mort-mart's daily **Catalog integration** run loads every published extension in the
newest omp, and opens an issue when that fails. Fix the extension in a pull request, or report the regression to omp.

A new tool, command or behaviour gets a step in `.config/omp-integration.json`.

## Versions and the changelog

Versions follow [SemVer](https://semver.org/): `fix` → patch, `feat` → minor, a breaking change → major (minor while the
version is `0.x`). The version lives in `package.json`. The release script keeps them in step; never edit a version by hand.

`CHANGELOG.md` lists `## Unreleased` first, then one `## X.Y.Z - YYYY-MM-DD` section per release, newest first. A
release's section is its GitHub release notes.

## Releasing

```bash
bun scripts/release.ts prepare minor --dry-run   # what would be released: version, files, notes
bun scripts/release.ts prepare minor             # or patch, major, X.Y.Z
make deploy VERSION=minor                        # the same prepare; VERSION defaults to patch
```

1. `prepare` starts `release/vX.Y.Z` from `origin/main`, moves the `## Unreleased` notes under `## X.Y.Z - <today>`,
   sets the version, runs the checks, commits `chore(release): vX.Y.Z`, pushes the branch and opens the release pull
   request. It refuses an empty `## Unreleased` section, a version that does not move forward and a tag that exists.
2. Merge the pull request (`make ship PR=<n>`). GitHub runs the release gate and the omp integration, then
   `bun scripts/release.ts publish`: it tags the commit that bumped the
   version, the merged release pull request, `vX.Y.Z` (annotated) and publishes the GitHub release with the changelog
   section as notes. A repository's first version, never bumped, is not tagged; its next release is the first.
3. mort-mart pins the release: its **Sync releases** workflow moves the catalog entry (`sha` and `version`), the
   submodule, the README row and the pictures to the tag, runs its checks and pushes. It runs every day; `publish`
   starts it at once when it can (with your `gh` login when run locally, or the optional `MORT_MARKET_TOKEN` secret, a
   token that may run workflows in mort-mart).

Every release is a `vX.Y.Z` tag with a GitHub release, made by `publish` and nothing else: do not tag by hand. If the
release job fails, fix the cause and re-run it, or run `bun scripts/release.ts publish` from an up-to-date `main`: it
finishes whatever is missing and does nothing once the tag and the release exist.

## Issues

Use the bug report or feature request form. Problems installing from the catalog, or a catalog that lists the wrong
version, belong in [mort-mart](https://github.com/mort-sh/mort-mart/issues).
