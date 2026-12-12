@AGENTS.md

## Claude Code specifics

- `.claude/settings.json` pre-approves `bun run check|lint|fix|test|verify`, read-only `cbm` and
  git commands, and denies force-push, `reset --hard`, `--no-verify` and destructive `cbm`
  subcommands. A `PostToolUse` hook runs `bun run fix` after `Write|Edit|MultiEdit`.
- Personal overrides go in `CLAUDE.local.md` and `.claude/settings.local.json` (both gitignored).
- Other sessions may be working in this repo or its siblings; run `ListAgents` before changing
  shared config.
