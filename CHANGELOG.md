# Changelog

## Unreleased

- `code_graph` tool: where a symbol is defined, its callers and callees, a file's outline and importers, covering tests, what a change affects, shortest paths and plain-language questions, answered from the project's graphify graph. Offered only while the project has a graph.
- A search that finds nothing (`grep`, `glob`, `read`, or `grep`/`rg`/`find` through `bash`) gets the graph's closest names appended to its result.
- After three misses in a row the model is told to ask the graph instead; `strict` mode holds searches until it has.
- The graph is rebuilt in the background when a session starts on a stale graph and after turns that edited code.
- `/graphify`: status, `init`, `update`, `hooks`, `rule`, `config`, `run`, and direct lookups such as `/graphify query`.
