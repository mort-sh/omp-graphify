# Changelog

## Unreleased

## 0.4.0 - 2026-12-26

- `/graphify setup` prepares a repository for omp, Claude Code and Codex in one go: it builds the graph and adds the graphify skills, the agents' rules, Claude Code's search hooks, the search rule, the git hooks, `.graphifyignore` and the `.gitignore` entry, then lists what to commit. Running it again is safe.

## 0.3.0 - 2026-12-20

- The graph has a box under the prompt, drawn like omp-software-factory's: its size in the top edge, whether it is up to date inside, the files it has not seen yet, and a warning border while it lags. `/graphify config widget off` puts a status line back instead, which now reads like `✓ graphify: assist · 2,115 nodes · 109 communities` in place of `graph 2.1K`.
- `/graphify` opens a panel with Overview, Settings, Graph and Help tabs: update or build the graph, install git hooks, switch the search rule and the mode, change settings, and browse the largest communities and most used symbols (Enter explains one, `c` lists its callers). Outside the TUI it reports as text, as before.
- `/graphify status` and every other report are cards titled `graphify · <subcommand>` in the transcript.

## 0.2.0 - 2026-12-18

- `/graphify config` opens a settings panel: pick a setting with the arrow keys, change it with Enter, step a choice with ←→ and reset it with `r`. Every change is saved at once. `/graphify config <key> <value>` still sets one from the prompt.

## 0.1.2 - 2026-12-17

- The mort-sh catalog is now called mort-mart: install with `omp plugin install omp-graphify@mort-mart` after `omp plugin marketplace add mort-sh/mort-mart`.

## 0.1.1 - 2026-12-17

- `code_graph` refuses a target (or `to`) that starts with `-`, which graphify would have read as one of its own options instead of the name or question.

## 0.1.0 - 2026-12-14

- `code_graph` tool: where a symbol is defined, its callers and callees, a file's outline and importers, covering tests, what a change affects, shortest paths and plain-language questions, answered from the project's graphify graph. Offered only while the project has a graph.
- A search that finds nothing (`grep`, `glob`, `read`, or `grep`/`rg`/`find` through `bash`) gets the graph's closest names appended to its result, with paths the session can open from its own directory.
- After three searches in a row that find nothing the model is told to ask the graph instead; `strict` mode holds searches until it has. Missing files, searches of one file and shell searches whose output went elsewhere do not count.
- The graph is rebuilt in the background when a session starts on a stale graph and after turns that edited code. A graph an update left unchanged is not rebuilt again.
- `/graphify`: status, `init`, `update`, `hooks`, `rule`, `config`, `run`, and direct lookups such as `/graphify query`.
