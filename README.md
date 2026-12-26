<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/logos/SOLID/SOLID_MORT_2.png" alt="Mort sigil" width="140">
</p>

<h1 align="center">graphify for omp</h1>

<p align="center">
  <a href="https://github.com/Graphify-Labs/graphify">graphify</a>'s code knowledge graph inside
  <a href="https://omp.sh">omp</a>: a tool that answers where things are and how they connect, searches that recover
  when they find nothing, and a graph that keeps itself current.
</p>

<p align="center">
  <img src="docs/images/hero.svg" alt="An omp session asked where the pane gets opened. A shell rg for open_pane exits 1 with no output, and under it the extension's note lists the graph's close names: src/launch.ts:20 openPane() with 4 uses, and tests/launch.ts:3 checkOpenPane(). The model then calls the Code graph tool with op callers and target openPane, gets src/app.ts:5 startApp() and tests/launch.ts:4 checkOpenPane(), and answers. Under the prompt, a box titled graphify reads assist, 19 nodes, 33 edges, 5 communities, and inside it: up to date, built outside git, 4 code files." width="809">
</p>

In the session above the model guessed `open_pane`. The search found nothing, the graph knew the name as `openPane`,
and the next call went straight to its callers.

graphify turns a repository into a graph of its files, symbols, calls and imports. This extension puts that graph where
the agent already works, instead of leaving it as a CLI the model has to remember.

| Piece | What it does |
|---|---|
| **`code_graph` tool** | One tool over graphify's lookups: where a symbol is defined, its callers and callees, a file's outline and importers, covering tests, what a change affects, and questions in plain words. Offered only while the project has a graph. |
| **Search recovery** | When omp's `grep`, `glob`, `read`, or a `grep`/`rg`/`find` run through `bash` finds nothing, the graph's closest names are appended to the result. After three misses in a row the model is told to describe what it wants to the graph instead of guessing again. |
| **Background updates** | The graph is rebuilt in the background when a session starts on a stale graph and after turns that edited code. No model is involved and no turn waits for it. |
| **The graph box** | A box under the prompt, drawn like omp-software-factory's: the graph's size in its top edge, whether it is up to date inside, the files it has not seen yet, and a warning border while it lags. |
| **`/graphify`** | A panel with Overview, Settings, Graph and Help tabs: update the graph, install hooks, switch the search rule and mode, change settings and browse the graph's hubs, all from the keyboard. Subcommands do the same from the prompt. |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Install

Requires omp 19, [Bun](https://bun.sh) 1.3.7 or newer, and graphify on `PATH`:

```bash
uv tool install graphifyy        # or: pipx install graphifyy
```

From a checkout:

```bash
git clone https://github.com/mort-sh/omp-graphify
(cd omp-graphify && bun install)
cd your-project
omp --extension ../omp-graphify/src/extension.ts      # this session only
```

To load it in every session, add the checkout's path to the `extensions:` list in `~/.omp/agent/config.yml`. Once a
release is listed in the [mort-mart](https://github.com/mort-sh/mort-mart) catalog, it also installs with
`omp plugin install omp-graphify@mort-mart`.

Then, in a project:

```text
/graphify init
```

<p align="center">
  <img src="docs/images/init.svg" alt="omp after /graphify init: a card titled graphify · init that reads 19 nodes, 33 edges, 5 communities, the code_graph tool is on, and keep it current outside omp too with /graphify hooks install. Under the prompt the graph box now shows 19 nodes, up to date." width="809">
</p>

This builds `graphify-out/graph.json` from the code (about a second per 50 files; no model, no API key) and turns the
tool on. Add `--hooks` to install graphify's git hooks as well, so the graph also follows commits and checkouts made
outside omp.

> [!NOTE]
> If git does not ignore `graphify-out/`, `init` adds it to `.ignore`, so omp's searches do not match inside the
> graph's own files. git is unaffected: commit the graph or ignore it as you prefer.

### Set a repository up for every agent

```text
/graphify setup
```

This does what `init` does, then writes what omp, Claude Code and Codex need to use the graph in this repository, and
ends with the list of files to commit. It commits nothing itself, and running it again is safe.

| For | What it writes |
|---|---|
| git | `graphify-out/` in `.gitignore`, unless the repository commits its graph, and graphify's git hooks |
| graphify | a starting `.graphifyignore`, if there is none: agent settings, vendored and minified code stay out of the graph |
| Claude Code | the graphify skill, search hooks in `.claude/settings.json`, and the rules through `CLAUDE.md` |
| Codex | the graphify skill, and the rules in `AGENTS.md`, which omp reads too |
| omp | the search rule (below), and an entry in `.omp/config.yml` so that it loads one copy of the skill, not two |

The skills, hooks and rules come from graphify's own installers. A `CLAUDE.md` that imports `AGENTS.md` is left as it
is; without a `CLAUDE.md`, one is written that imports it. The graph is not committed and git hooks usually are not
either, so each clone runs `/graphify setup` once.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## The `code_graph` tool

| `op` | `target` | Answers |
|---|---|---|
| `query` | a question or keywords | the part of the graph that is about it (`budget` caps the answer's tokens, `depth` the traversal) |
| `def` | a symbol | where it is defined |
| `callers`, `callees` | a symbol | who calls it, what it calls (`depth` for transitive callers) |
| `tests` | a symbol | the tests that reach it |
| `explain` | a symbol or file | the node and its neighbours in plain language |
| `affected` | a symbol | what a change to it can reach |
| `outline` | a file | its symbols |
| `importers` | a file | the files that import it |
| `path` | a node, with `to` | the shortest connection between two nodes |
| `hubs` | optionally a count | the most connected nodes |

Answers are a few `file:line` lines. A name graphify does not know comes back with the closest names in the graph
instead of an error, and an answer given while edited files wait for the next update says so. When omp runs in a
directory below the one that holds the graph, a file `target` is read from where omp is, and the answer says which
directory its paths start from.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## What happens around searches

`/graphify config mode` chooses how far the extension goes:

| Mode | A search finds nothing | Three misses in a row (`threshold`) |
|---|---|---|
| `off` | nothing | nothing |
| `assist` (default) | the graph's closest names are appended to the result | the model is told once to ask `code_graph` with op `query` |
| `strict` | as `assist` | as `assist`, and `grep`, `glob` and shell searches are refused until the model has asked the graph |

<p align="center">
  <img src="docs/images/strict.svg" alt="omp in strict mode with threshold 2, asked to find the code that launches the pane. Grep for PaneLauncher: 0 matches. Grep for spawnPane: 0 matches. A third grep, for startPane, is refused in red: 2 lookups in a row found nothing, so searches are paused; call the code_graph tool first. The model calls Code graph with op query and target what opens the pane, gets nodes from src/launch.ts, and answers." width="809">
</p>

Above: `strict` with `threshold 2`. The third search is refused, the model asks the graph in plain words, and
searching is open again.

Only a search of the tree for a name counts as a miss. A file that is not there, or a `grep` of one file, still gets
the graph's close names but does not count, and neither does a shell search whose output went somewhere else
(`-q`, `> file`, `| xargs ...`). A search that finds something is left alone, and so is everything in a project
without a graph. Reading files and running other commands are never refused. A new prompt, a search that hits, or
any use of the graph ends a streak of misses.

Names from a file edited earlier in the same turn are not offered: the graph is rebuilt after the turn, so what it
says about that file may be the thing the edit removed. A subagent that was not given `code_graph` gets the close
names and nothing else: it is never told to call the tool, and never refused a search.

The first time a session greps for a single symbol and gets a long list back, it is told once that `code_graph`
answers "where is this" in a few lines.

For a harder push, `/graphify rule on` writes `.omp/rules/graphify-search.md`, a project rule that makes omp stop a
shell `grep -r`/`rg` once per session and point the model at the graph. `/graphify rule off` removes it. Neither
touches a file of that name that the extension did not write.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Keeping the graph current

| `auto` | The graph is rebuilt |
|---|---|
| `turn` (default) | when a session starts on a stale graph, and after each turn that edited code |
| `session` | when a session starts on a stale graph |
| `off` | only by `/graphify update` and graphify's git hooks |

A graph is stale when `HEAD` has moved since it was built and last updated, or when files git reports as changed are
newer than both. graphify leaves `graph.json` untouched when a change did not alter the graph, so the extension keeps
its own record of each successful update (`omp-graphify-state.json` in omp's agent directory). Updates run
`graphify update .` in the background, one at a time; after a slow update the next automatic one waits ten times as
long as it took. The box under the prompt says when the graph is stale and why, which edited files it has not seen yet,
and when it is being rebuilt; its border turns to the warning colour while the graph lags and to the error colour
after a failed update. With `widget` off, the status line says the same in one row:
`✓ graphify: assist · 19 nodes · 5 communities`, or `stale, 2 edited files` in place of the communities.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Commands

| Command | |
|---|---|
| `/graphify` | the panel (below); outside the TUI, the status as text |
| `/graphify status` | graphify's version, the graph's size and freshness, hooks, rule and settings, as a card |
| `/graphify init [--hooks]` | build the graph for this project |
| `/graphify setup` | `init`, plus the skills, rules, hooks and ignore files that omp, Claude Code and Codex need |
| `/graphify update [--force]` | rebuild it now |
| `/graphify hooks [install\|uninstall\|status]` | graphify's git hooks |
| `/graphify rule [on\|off\|status]` | the project rule that redirects shell searches |
| `/graphify config` | the panel's Settings tab: ↑↓ pick a setting, Enter changes it, Space steps a choice, `r` resets it |
| `/graphify config [key] [value]` | show or change one setting |
| `/graphify query <question>` | ask the graph; the answer joins the conversation. Also `def`, `callers`, `callees`, `explain`, `path <a> <b>` and the other ops |
| `/graphify run <args>` | run the graphify CLI at the graph root: `export obsidian`, `extract`, `cluster-only`, `benchmark`, ... |

<p align="center">
  <img src="docs/images/panel.svg" alt="omp after /graphify: a panel titled Graphify with the tabs Overview, Settings, Graph and Help. The Overview tab lists graph up to date (selected), size 19 nodes, 33 edges, 5 communities, 4 code files, built outside git, hooks not installed, rule off, mode assist with threshold 3 and auto turn, the tool, graphify 0.9.133, the output directory and the settings file. The hint row reads: enter update now, up and down move, left and right tabs, escape close." width="809">
</p>

The panel opens on the Overview tab. ←→ switch tabs and ↑↓ pick a row; Enter acts on it: update the graph (or build
it), install or remove graphify's git hooks, turn the search rule on or off, step the mode. Settings is the settings
panel; Graph lists the largest communities and the symbols the code uses most, where Enter explains one and `c` lists
its callers, both as answers in the conversation; Help lists the commands and keys. Builds and updates run with the
panel open, and Escape closes it.

<p align="center">
  <img src="docs/images/panel-graph.svg" alt="The Graph tab of the /graphify panel: largest communities, each with its node and file counts, then the most used symbols, openPane() with 4 uses at src/launch.ts:20 first and selected, then wtArgv(), Settings, loadSettings(), saveSettings(), PaneHost and .resizePane(). The hint row reads: enter explain, c callers, up and down move, left and right tabs, escape close." width="809">
</p>

<p align="center">
  <img src="docs/images/status.svg" alt="omp after /graphify status: a card titled graphify · up to date · 19 nodes, listing graph up to date, size 19 nodes, 33 edges, 5 communities, 4 code files, built outside git, hooks not installed, rule off, mode assist with threshold 3 and auto turn, code_graph as a top-level tool, graphify 0.9.133, the output directory and the settings file." width="809">
</p>

A one-line answer is a notification; a report like the one above is a card in the transcript that the model does not
see. The answers of `query`, `def` and the other lookups do join the conversation.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Settings

Stored in `omp-graphify.json` in omp's agent directory. `/graphify config` opens the panel's Settings tab, where every
change is saved at once; `/graphify config <key> <value>` sets one from the prompt.

| Key | Values | Default | |
|---|---|---|---|
| `mode` | `off`, `assist`, `strict` | `assist` | what happens around searches |
| `threshold` | 1 to 20 | `3` | misses in a row before the model is sent to the graph |
| `auto` | `off`, `session`, `turn` | `turn` | when the graph is rebuilt in the background |
| `surface` | `top`, `shell` | `top` | `code_graph` as a top-level tool, or as a command omp mounts inside `bash` (about 300 fewer prompt tokens; applies from the next session, also after `/graphify init`) |
| `bin` | a name or path | `graphify` | the graphify executable |
| `widget` | `on`, `off` | `on` | the graph box under the prompt; `off` shows a status line instead |

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Why it works this way

The design follows measurements on a 95-file and a 2,533-file repository, in real omp sessions; the numbers and how
they were taken are in [docs/findings.md](docs/findings.md). In short:

- omp's `grep` already shows the defining line of a symbol it finds, so results that hit are not decorated.
- When a guessed name is wrong in spelling, case, word order or number, the graph's five closest names contain the
  right one nine times in ten or better, in a few milliseconds. So help comes at the first miss.
- When three guesses in a row miss, the name is usually not the problem. That is when the model is told to describe
  what it wants instead.
- The graphify CLI takes up to 3 s per call on a large graph and an update up to 30 s, so searches consult an
  in-process index and updates never block a turn.

What has not been measured is whether real models finish tasks in fewer turns with it: the test sessions used a
scripted model. `strict` mode exists for trying exactly that.

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Development

```bash
bun run verify                       # tsc --noEmit, biome check, bun test
bun run fix                          # biome check --write
bun run screenshots                  # regenerate docs/images/*.svg from omp's own screen
bun run fixtures                     # re-record the fixture graph and graphify's answers (needs graphify)
bun scripts/omp-integration.ts       # the installed omp with this extension, against a stub model
bun scripts/bench.ts <project>       # index timings and wrong-name recall on a project with a graph
```

```text
src/
  extension.ts   omp entry point: the tool, the hooks around lookups, background updates, the box, /graphify
  guard.ts       policy around omp's lookups: what counts as a miss, what to add, when to escalate
  graph.ts       in-process index over graphify-out/graph.json: definitions and closest names
  terms.ts       what a search is about: terms of a regex, a glob, a path or a shell command
  tool.ts        code_graph: ops to graphify argv, answers shaped for the model
  updater.ts     single-flight background `graphify update`, staleness against git
  commands.ts    /graphify subcommands and what the panel does
  setup.ts       what /graphify setup writes into a repository for omp, Claude Code and Codex
  ui.ts          what the status line, the box and the status card say (pure)
  panel.ts       the panel's tabs, rows and hints (pure)
  render.ts      the box, the panel and the transcript cards as omp TUI nodes
  settings-panel.ts  the settings panel's views and line editor, shared by the mort-sh extensions
  settings.ts    settings persisted as JSON in omp's agent directory
  cli.ts         running graphify and git without a shell
scripts/         screenshots.ts and term-svg.ts (the pictures), fixtures.ts, bench.ts, and the release and
                 omp-integration scripts shared by the mort-sh extensions
test/            bun:test suites; fixtures/ holds a tiny project, the graph graphify builds from it and what
                 graphify prints for a few commands in it
docs/            findings.md, images/ (generated)
```

The pictures in this README are not hand-drawn. `scripts/screenshots.ts` starts the omp this repository is locked to
in a pseudo-terminal with the extension loaded, types one prompt per picture, and converts the terminal's cells to
SVG with `scripts/term-svg.ts`. Two things stand in for the outside world: the model is a scripted stand-in that
makes the tool calls each scene lists, and graphify is a replay of what graphify 0.9.133 printed for the same
commands in the same project (`bun run fixtures` records it, and a test compares the recording with the installed
graphify). The script draws only the window frame, cuts off omp's banner above the prompt, sets the elapsed time
omp prints under a shell command to `40ms`, blanks the one it sometimes adds to the command's header, and spells the
control key `Ctrl+` where omp on macOS shows `⌃`; everything else is what omp drew. Two runs give identical files, on
macOS and on Linux, and `bun scripts/screenshots.ts --check`, part of the release gate, fails when a picture differs
from what omp draws now.

Contributor and agent guidelines are in [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md); the
measurements behind the design, and what is still unmeasured, are in [docs/findings.md](docs/findings.md).

<p align="center">
  <img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Icons/icon_med@0.25x.png" alt="" width="24">
</p>

## Attribution

Built on [graphify](https://github.com/Graphify-Labs/graphify), which this extension runs as an external program and
does not bundle. Licensed under [MIT](LICENSE).

<p align="center">
  <a href="https://github.com/mort-sh"><img src="https://raw.githubusercontent.com/mort-sh/branding/refs/heads/main/Set/0.25x/mort-divider-horizontal-thin@0.25x.png" alt="m0rt.sh" width="150"></a>
</p>
