# What the design rests on

Measured 2026-12-12 on Linux with omp 19.5.1 (`@oh-my-pi/pi-coding-agent`), graphify 0.9.129 (PyPI `graphifyy`) and
Bun 1.4.4. "run" = executed and observed; "omp run" = observed in a real omp session (`omp --mode rpc`) driven by a
scripted stand-in model on 127.0.0.1, with the request omp sent to the model captured. Re-measure after an omp or
graphify upgrade: `bun scripts/bench.ts <project>` repeats the index measurements, `bun scripts/omp-integration.ts` the
omp ones that became checks.

Two repositories stand for the ends of the range:

| | small | large |
|---|---|---|
| What | omp-sidebar-extension | omp's own `src` |
| Code files | 95 | 2,533 (827k lines) |
| Graph | 1.4 MB, 1,651 nodes, 3,886 edges | 64 MB, 53,507 nodes, 160,893 edges |

[What was not measured](#not-measured) is at the end.

## graphify's cost

| | small | large | Verified by |
|---|---|---|---|
| First `graphify update .` (AST only, no model) | 3.5 s | 50 s | run |
| `update` with nothing changed | 0.8 s | 1.3 s | run |
| `update` after one file changed | 0.8 s | 32.6 s | run |
| CLI `def` / `callers` | 113 / 126 ms | 769 / 812 ms | run (`bench.ts --cli`) |
| CLI `query` | 249 ms | 3.1 s | run (`bench.ts --cli`) |
| Read + `JSON.parse` of `graph.json` in Bun | 4 ms | 159 ms (143 MB RSS) | run (`bench.ts`) |
| Building this extension's index | 11 ms | 283 ms | run (`bench.ts`) |
| One `similar()` lookup in the index | 0.05 ms | 4 ms | run (`bench.ts`) |

What follows from it:

- **The CLI is fine for a question, not for a hook.** It reloads the whole graph on every call. A hook that runs on
  every search cannot spend 0.8 to 3 s, so everything on the search path uses an in-process index (`src/graph.ts`),
  built once per graph file and rebuilt when the file's mtime or size changes.
- **Updates cannot block a turn.** Thirty seconds for one changed file on a large repository rules out updating
  synchronously after each edit. Updates run in the background, one at a time per graph, and automatic ones wait ten
  times as long as the last one took (at least 5 s).
- **A lagging graph must say so.** Between an edit and the next update, line numbers in edited files can be off; the
  tool appends a note naming how many files were edited since.

## What omp's own search already gives the model

20 symbols per group, searched with omp's `grep` tool by exact name; the graph's `def` answer for the same symbol
beside it. omp run.

| Repository, symbols | Bytes per `grep` result | Matches | List cut by omp | Defining line shown | graphify `def` answer |
|---|---|---|---|---|---|
| large, most used | 3,072 | 34 | 35% | 100% | 65 to 80 bytes |
| large, moderately used | 1,908 | — | 30% | 95% | 65 to 80 bytes |
| large, rarely used | 564 | — | — | 100% | 65 to 80 bytes |
| small | 1,900 to 6,400 | — | — | 100% | about 45 bytes |

- **A grep that hits already shows the definition.** Appending "defined at file:line" to successful searches would add
  bytes and no information. The extension leaves hits alone.
- **The graph's advantage on a hit is size**, 25 to 100 times fewer bytes for "where is X". That is worth one hint, not
  a note on every result: the first time a session greps for a single identifier and gets 2 KB or more back, it is told
  once that `code_graph` answers the same question in a few lines.
- omp's `read` already collapses function bodies (`{ … }`) when it reads a whole file, so replacing `read` with a
  graph outline would save little. `read` is only touched when the path does not exist.

## Recovering from a search that finds nothing

The case the graph is uniquely good at: the model guesses a name, the guess is wrong, and text search returns nothing
at all. `scripts/bench.ts` samples 300 multi-word symbols per repository, rewrites each the way a model misremembers a
name, keeps only the rewrites that occur nowhere in the repository (so a text search really finds nothing), and asks
the index for its five closest names.

| Wrong guess | Example for `openPaneHost` | recall@1 small / large | recall@5 small / large |
|---|---|---|---|
| other case | `OPEN_PANE_HOST` | 97% / 95% | 100% / 100% |
| words reordered | `paneOpenHost` | 96% / 95% | 100% / 100% |
| snake case | `open_pane_host` | 97% / 95% | 100% / 100% |
| run together | `openpanehost` | 99% / 95% | 100% / 100% |
| extra word | `openPaneHostHandler` | 83% / 92% | 100% / 98% |
| plural | `openPaneHosts` | 98% / 96% | 100% / 100% |
| typo (one letter dropped) | `openPaeHost` | 67% / 76% | 95% / 89% |
| last word missing or replaced | `openPane`, `openImpl` | 30% / 44% | 68% / 63% |

Verified by: run (`bun scripts/bench.ts <project>`, fixed sample order).

- **Help at the first miss, not the third.** For seven of the eight kinds of wrong guess, the right name is in the
  five suggestions nine times in ten or better, at a cost of a few milliseconds and about 60 bytes per suggestion.
  Waiting for three misses would waste two turns in exactly the cases the index resolves outright.
- **Three misses in a row mean the name is not the problem.** When the model is missing a word or has the concept
  under another name (the last row), spelling help runs out. That is where the idea of a miss threshold fits: after
  `threshold` consecutive misses (default 3) the model is told once to stop guessing and describe what it wants to
  `code_graph` with op `query`, which searches by meaning and structure. `strict` mode also refuses further searches
  until it has.
- The index scores a name by the share of the query's subwords it covers (with light stemming, and adjacent subwords
  fused so `autosize` meets `auto_size`), blended with trigram similarity for names run together or misspelt.
  Suggestions scoring under 70% of the best one are dropped: recall is unchanged and a one-word overlap no longer
  rides along with an exact rewrite.

What a miss looks like to an extension (omp run; these shapes are what `outcomeOf` in `src/guard.ts` matches):

| Lookup | Result on a miss |
|---|---|
| `grep` tool | not an error; `details.matchCount` is 0 |
| `glob` tool | not an error; `details.fileCount` is 0 |
| `read` tool, missing path | error; text `Path '…' not found` |
| `grep` tool, missing path | error; text `Path not found: …` |
| `bash` running `grep`/`rg` | error; text `(no output)` then `[exit code 1]`; `details.exitCode` is 1 |
| `bash` running `find` | not an error; text `(no output, exit code 0)`; no `details.exitCode` |

An empty result is not always a miss. These cases were found in review and reproduced against the fixture graph; each
now reads as "says nothing about the name":

| Result | Why it is not a miss |
|---|---|
| `grep -q`, `rg ... > file`, `rg -l ... \| xargs ...`, `find ... -delete` print nothing | The search found something and the output went elsewhere. A pipe into `head`, `tail`, `sort` and the like still counts. |
| `grep` tool: `No more results (… skip=N is past the end)` | A page past the end of results that exist. |
| any tool with `details.timedOut` | The search did not finish. |

And a miss is not always a wrong guess. Only a search of the tree for a name counts toward `threshold`:

| Lookup that finds nothing | Close names appended | Counts |
|---|---|---|
| `grep`, `glob`, shell search with a name in it | yes | yes |
| `read` of a path that is not there | yes | no: three optional config files are not three wrong guesses |
| `grep` of one file | yes | no: an answer about that file |
| a pattern with no name in it (`**/*.test.ts`) | nothing to suggest | no |
| a name the graph has only from a file edited since the last update | no | no: the edit may have removed it, and "no matches" is then correct |

A subagent omp restricts to other tools keeps the extension's hooks but cannot call `code_graph` (read: omp's
`sdk.ts` and `task/structured-subagent.ts`; not run). It gets the close names, never the instruction or the pause.

## The ways into omp that were tried

| Mechanism | What was observed | Used for |
|---|---|---|
| `tool_result` handler returning `content` | The patched text is what the model receives as the tool result. It fires for failed calls too. omp run. | The closest names after a miss: data about the search, so it belongs in the result. |
| `tool_result` handler returning `additionalContext` | Arrives as a separate user-role message right after the tool result. omp run. | Instructions (the threshold message, the one-time hint): kept apart from tool output. |
| `tool_call` handler returning `{ block, reason }` | The call does not run; the reason is the tool's error result. omp run. | `strict` mode's pause. |
| Extension tool, `loadMode: "essential"` | A top-level tool: +1,234 characters of tool definitions (about 310 tokens) per request. omp run. | Default (`surface top`). |
| Extension tool, `loadMode: "discoverable"` | omp mounts the tool as a command inside `bash` and lists it in one line of the system prompt: about 60 characters. omp run. | `surface shell`, for sessions where prompt size matters more than discoverability. |
| `setActiveTools` | Valid from `session_start`; removes a tool from the session without unregistering it. omp run. | The tool is offered only while the project has a graph. |
| Rule with `condition` and `scope: "tool:bash"` (TTSR) | omp aborts a matching `bash` call while the model is still streaming it, drops it from history and injects the rule body as a system interrupt, once. omp run. | `/graphify rule on`. A rule is static: it fires whether or not a graph exists, so it is opt-in and per project, never shipped as a plugin rule. |
| `bashInterceptor` setting | Disabled by default; its rules redirect `grep`/`cat`/`find` to omp's native tools, not to an extension. Read (omp docs). | Not used. |
| graphify's own omp guard (`graphify pi guard`) | Nudges once per session with fixed text; does not look at the result of the search. Run. | Not used: this extension's guard replaces it. |

The tool is named `code_graph`, not `graphify`: a discoverable tool becomes a `bash` command, and a tool named
`graphify` would shadow the real CLI there.

## graphify-out in search results

Unless `graphify-out/` is git-ignored, omp's `grep` and `glob` search it: a symbol search returns matches inside
`GRAPH_REPORT.md` and `graph.html` (3 extra result lines for one symbol on the small repository). A `.ignore` file
listing `graphify-out/` removes them (0 lines) and git still sees the directory, so the choice between committing the
graph and ignoring it stays the user's. `/graphify init` adds that line when git does not ignore the directory.
Verified by: omp run, both ways.

`init` asks git about `graphify-out/graph.json`, not the directory: `git check-ignore graphify-out` exits 1 for a
`graphify-out/` pattern while the directory does not exist yet. Verified by: run.

## Setting a repository up

`/graphify setup` runs graphify's project installers (`graphify install --project --platform claude`, then `codex`)
and `graphify hook install`, and changes four things they leave behind. Observed 2026-12-26 on macOS with graphify
0.9.95, omp 19.8.14 and Codex 0.180.0:

| What graphify does | What was observed | What setup does |
|---|---|---|
| Creates `.claude/CLAUDE.md`, three lines naming the skill | omp reads one context file per directory and prefers this one: `omp render-system` no longer contains the repository's `AGENTS.md`. Run. | Removes it when graphify's lines are all it holds. Claude Code finds skills by directory. |
| Installs a different skill text for each agent, under one name | omp loads both, warns of a name collision and lists the skill twice (`omp skill list`). With `skill:codex/graphify` in the project's `disabledExtensions` there is one skill and no warning; a project's list adds to the user's own. Run. | Adds that entry to `.omp/config.yml`. |
| Adds a `PreToolUse` hook to `.codex/hooks.json` that is, in its own words, an "intentional no-op" | It runs before every shell command and changes nothing, and Codex asks for new hooks to be trusted (Codex docs). | Leaves `.codex/hooks.json` as it was. |
| Writes this machine's Python path into the git hooks | In a hooks directory the repository commits (`core.hooksPath`), other clones get a path they do not have. The hooks then look for graphify themselves. Run, and read (`hooks.py`). | Empties the path in committed hooks only. |

Codex 0.180.0 loads `.codex/skills` as well as the `.agents/skills` its documentation names (`skills/list` of
`codex app-server`), so graphify's place for the Codex skill works. When `core.hooksPath` points outside the
repository, graphify installs into `.git/hooks`, which git then does not run: setup reports that step as not done.

## When a graph is stale

graphify 0.9.129 does not rewrite `graph.json` when an update changed nothing in the graph ("none of the N scanned
files differ from the last build"): its modification time and `built_at_commit` stay where they were, also with
`--force`. Verified by: run (a commit of a non-code file, then `graphify update .`). So the file alone cannot say that
a graph is current: judged by it, every commit that leaves the graph unchanged would start an update at every session
start, for ever. The extension records each successful update (start time and `HEAD`) in
`omp-graphify-state.json` in omp's agent directory, and a graph is stale only when `HEAD` is neither the commit in the
graph nor the recorded one, or a changed file is newer than both the graph and the recorded update.

`git status --porcelain` names files from the top of the repository whatever the working directory (run). With a
graph in a package directory the extension takes the directory's place in the repository from
`git rev-parse --show-prefix` and looks only at files below it.

## Decisions

| Question | Decision | Because |
|---|---|---|
| Replace `grep`/`read` with the graph? | No. Add to their results when they fail; offer the graph beside them. | Hits already show the definition; exact text search is still needed. |
| When to help? | At the first miss. | Recall table: the fix is usually one suggestion away. |
| What do three misses do? | One instruction to use `query`; a pause in `strict` mode. | The misses the index cannot fix are missing concepts, which `query` handles. |
| Index or CLI in hooks? | In-process index. | 0.05 to 4 ms against 0.1 to 3 s. |
| When to update? | Session start on a stale graph; after turns that edited code; never blocking. | 32 s incremental updates on a large repository. |
| What counts toward the threshold? | Searches of the tree for a name; not missing files, one-file greps or output sent elsewhere. | A correct "nothing there" is not a wrong guess. |
| Which paths does the model get? | Relative to the session's directory in notes; the tool says where its paths start. | The graph's root is not always where omp runs. |
| Default tool surface? | Top-level. | 310 tokens buys a tool the model sees without being told; `surface shell` is the 15-token alternative. |
| Hard redirect of shell searches? | Opt-in rule. | A static rule cannot know whether there is a graph. |

## Not measured

- **Whether a real model finishes tasks sooner.** The environment these measurements ran in had no model provider
  credentials, so every omp session used the scripted stand-in model. What is established is mechanical: what the
  model is shown, when, at what cost in bytes and time, and how often the suggestions contain the right name. Whether
  `assist` or `strict` saves turns on real tasks, and whether models prefer the top-level tool to the shell command,
  is open. The defaults are the conservative reading of the data: never withhold a search unless the user asks for
  `strict`.
- **Semantic graphs.** All graphs here are AST-only (`graphify update`). graphify's model-based extraction of
  documents and concepts (`graphify extract`, reachable through `/graphify run`) adds nodes the index treats like any
  other, but its effect on suggestions was not measured.
- **Windows and macOS.** Paths are normalised to forward slashes and nothing is shell-quoted (processes are spawned
  with argv), but only Linux was run.
