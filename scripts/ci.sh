#!/bin/sh
set -eu
# Runs CI's jobs on this machine, on a clean copy of one commit, so uncommitted changes are never part of what passes.
# Each job is a make target, and the hosted workflow runs the same targets when a release is cut. `make ci` and the
# pre-push hook run it.
#
# Usage: ci.sh <commit> <make target>...
#   BASE       where the change starts (default: the main branch on origin)
#   HEAD, TITLE   the pull request's own head and title, when it is one (scripts/ship.sh sets them)
#   FORCE=1    run a job again although it passed on the same files in the last day

# Git sets some of these for hooks and make the rest for its children. Left in, they would point the copy's git
# elsewhere, or narrow what the jobs run and still record a pass.
# shellcheck disable=SC2046 # one name per word
unset $(git rev-parse --local-env-vars) MAKEFLAGS MFLAGS MAKELEVEL DRY ARGS QUICK COMMIT
commit="$(git rev-parse --verify --quiet "$1^{commit}")" || { echo "ci: no commit '$1' here" >&2; exit 2; }
shift
main="$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD || echo origin/main)"
base="$(git rev-parse --verify --quiet "${BASE:-$main}^{commit}")" ||
  { echo "ci: no ${BASE:-$main} here to compare with; run git fetch origin" >&2; exit 2; }
[ "$(git rev-parse --is-shallow-repository)" = false ] ||
  { echo "ci: this clone is shallow; run git fetch --unshallow first" >&2; exit 2; }
[ -z "$(git status --porcelain)" ] || echo "ci: uncommitted changes are not checked, only $(git rev-parse --short "$commit")"

repo="$(git rev-parse --show-toplevel)"
passed="$(cd "$(git rev-parse --git-common-dir)" && pwd)/local-ci"
tree="$(git rev-parse "$commit^{tree}")"
mkdir -p "$passed"
find "$passed" -type f -mtime +0 -exec rm -f {} +

# Anything still to run? The commit and title check is quick and depends on more than the files, so it always runs.
todo=''
for job in "$@"; do
  if [ "$job" != ci-conventions ] && [ -z "${FORCE:-}" ] && [ -e "$passed/$tree-$job" ]; then
    echo "ci: $job already passed on these files"
  else
    todo="$todo $job"
  fi
done
[ -n "$todo" ] || exit 0

scratch="$(mktemp -d "${TMPDIR:-/tmp}/local-ci.XXXXXX")"
trap 'rm -rf "${scratch:?}"' EXIT
trap 'exit 130' INT TERM
copy="$scratch/$(basename "$repo")"
git init -q "$copy"
git -C "$copy" fetch -q --no-tags "$repo" "+$commit:refs/heads/ci" "+${HEAD:-$commit}:refs/ci/head" \
  "+$base:refs/remotes/origin/main"
git -C "$copy" checkout -q ci

export BASE=origin/main HEAD=refs/ci/head
start="$(date +%s)"
for job in $todo; do
  echo "ci: $job"
  make --no-print-directory -C "$copy" "$job" || { echo "ci: $job FAILED at $(git rev-parse --short "$commit")" >&2; exit 1; }
  touch "$passed/$tree-$job"
done
echo "ci: passed at $(git rev-parse --short "$commit") in $(($(date +%s) - start))s:$todo"
