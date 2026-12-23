#!/bin/sh
set -eu
# The commits BASE..HEAD, and the pull request's TITLE when it is set, must be one-line Conventional Commits of at most
# 100 characters. `make ci-conventions` runs it.

pattern='^(feat|fix|perf|refactor|docs|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?!?: [^ ]'
subjects="$(mktemp)"
trap 'rm -f "$subjects"' EXIT
[ -z "${TITLE:-}" ] || printf 'title %s\n' "$TITLE" > "$subjects"
git log --no-merges --format='%H %s' "${BASE:-origin/main}..${HEAD:-HEAD}" >> "$subjects"
bad=0
while IFS=' ' read -r commit subject; do
  case "$subject" in
    'Revert "'*) continue ;;
    # GitHub's Copilot opens its pull requests with an empty commit of this name.
    'Initial plan') [ "$commit" = title ] || ! git diff-tree --quiet "$commit^" "$commit" || continue ;;
  esac
  if [ "${#subject}" -gt 100 ] || ! printf '%s' "$subject" | grep -Eq "$pattern"; then
    echo "Not a one-line Conventional Commit of at most 100 characters: $subject" >&2
    bad=1
  fi
done < "$subjects"
exit "$bad"
