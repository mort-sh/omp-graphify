#!/bin/sh
set -eu
# Merges a pull request once every CI job passes on this machine, on the pull request merged with the main branch.
# Nothing on GitHub stops a merge from the website, so this is the gate. `make ship PR=12` runs it.
#
# Usage: ship.sh <number>     DRY=1 checks everything and merges nothing
#                             FORK=1 allows a pull request from a fork: its code runs here, so read it first

pr="${1:-}"
case "$pr" in '' | *[!0-9]*) echo "ship: give the pull request's number, such as make ship PR=12" >&2; exit 2 ;; esac
command -v gh > /dev/null 2>&1 || { echo "ship: install gh first (brew install gh), then gh auth login" >&2; exit 1; }
refuse() { echo "Not merging #$pr: $1" >&2; exit 1; }
field() { gh api "repos/{owner}/{repo}/pulls/$pr" --jq "$1"; }

main="$(field .base.repo.default_branch)"
[ "$(field .state)" = open ] || refuse "it is not open"
[ "$(field .draft)" = false ] || refuse "it is a draft"
[ "$(field .base.ref)" = "$main" ] || refuse "it is not for $main"
[ "$(field '.head.repo.full_name == .base.repo.full_name')" = true ] || [ -n "${FORK:-}" ] ||
  refuse "it comes from a fork, and the checks would run its code here; read it, then add FORK=1"
HEAD="$(field .head.sha)"
TITLE="$(field .title)"
export HEAD TITLE

# GitHub keeps the result of the merge at refs/pull/<n>/merge: exactly the files the squash commit will hold.
git fetch -q origin "+refs/heads/$main:refs/remotes/origin/$main" "+refs/pull/$pr/head:refs/ci/pr-head" \
  "+refs/pull/$pr/merge:refs/ci/pr" 2> /dev/null ||
  refuse "GitHub has no merge for it; bring it up to date with $main if it conflicts, or try again in a minute"
base="$(git rev-parse "refs/remotes/origin/$main")"
[ "$(git rev-parse refs/ci/pr^1 refs/ci/pr^2)" = "$(printf '%s\n%s' "$base" "$HEAD")" ] ||
  refuse "GitHub's merge of it is out of date; try again in a minute"

echo "#$pr: $TITLE"
BASE="$base" make --no-print-directory ci COMMIT="$(git rev-parse refs/ci/pr)" || refuse "the checks failed (above)"
git fetch -q origin "+refs/heads/$main:refs/remotes/origin/$main"
[ "$(git rev-parse "refs/remotes/origin/$main")" = "$base" ] || refuse "$main moved meanwhile; run this again"
[ -z "${DRY:-}" ] || { echo "Dry run: every check passed; #$pr is not merged."; exit 0; }

# The status shows on the pull request that the checks passed, and where. The merge takes only the commit checked.
gh api --silent "repos/{owner}/{repo}/statuses/$HEAD" -f state=success -f context="make ship" \
  -f description="Every check passed on a $(uname -s) $(uname -m) machine, merged with $main" ||
  echo "ship: could not record the result on the pull request; going on" >&2
gh api --silent -X PUT "repos/{owner}/{repo}/pulls/$pr/merge" -f merge_method=squash -f sha="$HEAD" \
  -f commit_title="$TITLE (#$pr)" || refuse "GitHub refused the merge"
echo "Merged #$pr."
