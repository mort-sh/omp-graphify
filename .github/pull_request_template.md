<!--
Title: a Conventional Commit, such as `fix(widget): keep rows aligned on narrow terminals`. It becomes the squash
commit on main. Types: feat, fix, perf, refactor, docs, test, build, ci, chore, revert; `feat!:` marks a breaking change.
CONTRIBUTING.md has the rest.
-->

## What and why

<!-- One or two sentences. Link the issue it settles: `Closes #12`. -->

## How it was checked

<!-- The commands you ran and what you tried by hand. -->

- [ ] `bun scripts/release.ts check` passes
- [ ] README pictures regenerated if rendering or text they quote changed (CONTRIBUTING.md names the command)

## Changelog

- [ ] User-visible change: a line under `## Unreleased` in the CHANGELOG.md next to package.json
- [ ] No user-visible change
