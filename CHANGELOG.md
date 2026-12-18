# Changelog

## Unreleased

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
