# AGENTS.md

Harness-neutral guide: Claude Code, Oh My Pi (omp), Codex and Hermes all read this file. `CLAUDE.md` imports it and
adds only Claude Code specifics.

An [omp](https://omp.sh) extension that integrates [graphify](https://github.com/Graphify-Labs/graphify), the code
knowledge graph: a `code_graph` tool over graphify's lookups, graph-backed recovery when omp's own searches find
nothing, background graph updates, and `/graphify`. graphify itself is an external CLI (`uv tool install graphifyy`);
the extension runs it and reads `graphify-out/graph.json`. Bun + TypeScript; Biome for lint and format. `README.md` has
setup and usage; `docs/findings.md` holds the measurements the design follows and what is still unmeasured.

## Layout

```
src/terms.ts        pure: terms of a regex, glob, path or shell search command; stemming
src/graph.ts        GraphIndex over graph.json (defs, similar), root discovery, GraphCache keyed by mtime and size
src/guard.ts        pure policy around omp's lookups: lookupOf, outcomeOf, Guard (notes, threshold, strict pause)
src/cli.ts          Run: spawn graphify and git without a shell; graphify's exit codes; output cleaning
src/updater.ts      Updater (single-flight `graphify update`, dirty files, adaptive gap), the record of successful
                    updates, staleness against git
src/tool.ts         code_graph: ops, toolArgs (op -> graphify argv), answer (shaping, not-found suggestions)
src/settings.ts     settings as JSON in omp's agent dir: mode, threshold, auto, surface, bin, widget
src/setup.ts        what /graphify setup writes: ignore files, graphify's installers for Claude Code and Codex and what is
                    put back after them, omp's config, git hooks
src/commands.ts     /graphify subcommands over an injected App; the project search rule; .ignore handling; the
                    status facts (statusData) and what the panel does (panelData, panelActions)
src/ui.ts           pure: the status line, the box under the prompt and the status card, as theme-token spans
src/panel.ts        pure: the /graphify panel's tabs (Overview, Settings, Graph, Help), rows and hint row
src/render.ts       pi-tui nodes over ui.ts and panel.ts: the box, the panel overlay, the transcript cards
src/settings-panel.ts the settings panel shared by the mort-sh extensions (CONTRIBUTING.md); its views and line
                    editor back the panel's Settings tab
src/extension.ts    the omp glue: createExtension(deps) registers the tool, hooks and command
scripts/bench.ts    index timings and wrong-name recall against a project with a graph (docs/findings.md)
scripts/screenshots.ts regenerates the README pictures from omp's own screen; `--check` fails on stale pictures
scripts/test.ts     `bun run test`: `bun test`, with `--isolate=modules` on Bun 1.5 and later
scripts/term-svg.ts terminal cells to framed SVG (vendored from the make-readme skill, as in the sibling extensions)
scripts/fixtures.ts records test/fixtures/graph.json and cli.json from the installed graphify; `--check` compares
scripts/release.ts, scripts/omp-integration.ts   shared with the other mort-sh extensions (CONTRIBUTING.md)
test/               bun:test suites; helpers.ts = fixture graph, temp projects, scripted Run
test/fixtures/      project/ is a tiny codebase; graph.json is what graphify 0.9.129 builds from it; cli.json is
                    what it prints for a few commands there; graphify-replay.ts replays those as a stand-in CLI
docs/images/        generated README pictures (hero, strict, init, status, panel, panel-graph): never hand-edit
docs/findings.md    measurements, the omp mechanisms tried, decisions, and what was not measured
.config/            release.json, omp-integration.json (what the real-omp checks do), wt.toml
```

## Commands

| Command | Purpose |
|---|---|
| `bun install` | Install (use `bun add <pkg>`; never hand-edit dependencies in `package.json`) |
| `bun run check` | `tsc --noEmit` |
| `bun run lint` / `bun run fix` | `biome check` / `biome check --write` |
| `bun run test` | `bun test` through `scripts/test.ts`, which isolates test files on Bun 1.5+ (omp's shim breaks a second import there) |
| `bun run verify` | check + lint + test. **"Done" means you ran this and it passed.** |
| `bun scripts/omp-integration.ts [--docker]` | Real omp sessions with the installed extension (needs graphify on `PATH`; `--docker` installs it) |
| `bun scripts/bench.ts <project> [--cli]` | Re-measure the index on a project that has `graphify-out/graph.json` |
| `bun run screenshots` | Regenerate `docs/images/*.svg` from the real omp TUI (deterministic on Linux; commit the result) |
| `bun run fixtures` | Re-record the fixture graph and graphify's answers (needs graphify on `PATH`) |
| `bun scripts/release.ts check` | The release gate: verify, then the picture check |
| `make ci` | Every CI job on the last commit; `git push` runs most of them first (CONTRIBUTING.md, "Checks") |

## Conventions

- Bun >=1.3.7, TypeScript strict, Biome 2.x. Tabs (width 3), 120 columns, LF, double quotes, trailing commas,
  semicolons. Run `bun run fix` before `bun run verify`.
- Peer dependency: `@oh-my-pi/pi-coding-agent ^19` (pinned in devDependencies). Import host values and types only
  from the package root. `@oh-my-pi/pi-tui` (omp's own TUI, which it provides) is imported only by
  `settings-panel.ts` and `render.ts`, the files that draw; everything they draw comes from the pure `ui.ts` and
  `panel.ts`, which tests check without a terminal.
- The UI follows omp-software-factory's: rounded `card` boxes with the facts in the top edge, glyphs from the live
  theme's symbol preset (`status.success`, `status.warning`, ...), a hint row of `key label` pairs, and a status line
  that carries meaning in words and glyphs because omp strips its styling.
- Registration happens in the factory body; anything that acts (`pi.sendMessage`, `pi.setActiveTools`, `ctx.ui`) runs
  inside `pi.on(...)`, `execute(...)` or command callbacks.
- `terms.ts`, `guard.ts` and the index in `graph.ts` do no I/O. Everything that touches the outside goes through
  `Deps` (`run`, `settingsFile`, `now`) so tests inject it.
- Nothing on the path of a search may call the graphify CLI: it reloads the whole graph per call (up to 3 s on a
  large one). Hooks use `GraphIndex`; the CLI is for explicit lookups and updates.
- Graph-derived data goes into the tool result (`content`); instructions to the model go in `additionalContext`.
- Every behaviour change ships with `bun test` coverage. Prefer real behaviour over mocking: real temp files and git
  repositories, the fixture graph built by graphify, `createExtension(deps)` driven through a hand-written fake
  `ExtensionAPI`. A new tool, command or hook behaviour also gets a step in `.config/omp-integration.json`.
- The fixture: after changing `test/fixtures/project`, run `bun run fixtures`, then `bun run screenshots`. A test
  compares the fixture with what the installed graphify builds and prints (skipped when graphify is not installed).
- README pictures are generated by `scripts/screenshots.ts` from omp's own screen, with a scripted model and the
  replayed graphify: regenerate them (`bun run screenshots`) whenever what omp shows, or text they quote, changes,
  and never edit the SVGs by hand. The script may not draw anything omp did not; what it normalises is listed in its
  header and in the README.
- A changed threshold, score or default needs a number behind it: run `scripts/bench.ts` and update
  `docs/findings.md` in the same change.
- Commits, pull requests, the changelog and releases follow `CONTRIBUTING.md`: one-line Conventional Commits with no
  trailers, squash-merged pull requests with Conventional titles, a `## Unreleased` changelog line for every
  user-visible change. Never `--no-verify`.

## GitHub Actions

GitHub Actions minutes are limited, so GitHub runs the heavy checks only for a release. Yours run on this machine.

- Run `make ci` before you push. The pre-push hook (`make setup` turns it on) runs the checks too; never skip it.
- Merge with `make ship PR=<number>`, only when asked to. It checks the pull request here first.
- Never add a workflow that starts on a push, a pull request or a schedule. Add new checks to `make ci`.
- Start a hosted run only to cut a release.

## Release

[mort-mart](https://github.com/mort-sh/mort-mart) is the omp catalog the mort-sh extensions are installed from; it
pins each release's commit. This extension is not listed there until its first release. `bun scripts/release.ts prepare
<patch|minor|major|x.y.z>` opens the release pull request; merging it makes CI tag `vX.Y.Z` and publish the GitHub
release. Never tag or bump the version by hand.
