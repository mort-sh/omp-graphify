#!/bin/sh
set -eu
# Switches on the git hooks in .githooks. Hooks already set up through core.hooksPath are remembered, and the ones in
# .githooks call them, so nothing that ran before stops running. `make setup` runs it.

current="$(git config --get core.hooksPath || true)"
if [ "$current" != .githooks ]; then
  if [ -n "$current" ]; then
    git config ci.previousHooksPath "$current"
    for hook in "$current"/*; do
      name="$(basename "$hook")"
      case "$name" in *.sample | *.*) continue ;; esac
      if [ -x "$hook" ] && [ -f "$hook" ] && [ ! -e ".githooks/$name" ]; then
        echo "setup: $hook no longer runs by itself; add .githooks/$name to call it" >&2
      fi
    done
  fi
  git config core.hooksPath .githooks
fi
echo "setup: git hooks are on; each push runs the checks here first"
