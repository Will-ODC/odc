#!/usr/bin/env bash
#
# PreToolUse(Bash) hook: refuse `gh pr merge` on a PR the operator must merge.
#
# The operator-merges list lives in one place: the grep in
# `.claude/skills/odc-orchestration/SKILL.md`, "Merging". This hook reads that
# regex from the skill instead of copying it, and adds this hook's own files so
# an agent cannot switch the guard off and merge in the same PR.
#
# CLAUDE.md and skills are context, not enforcement; a PreToolUse hook is the
# documented way to block an action whatever the model decides. Hooks from
# .claude/settings.json also run inside subagents. Codex and Antigravity do not
# read this file; the written rule still governs them.
#
# Fails closed: if the PR, its file list or the regex cannot be read, the merge
# is refused with a reason. Exit 2 = block (stderr goes to Claude); exit 0 =
# not ours, normal permission flow continues.

set -u

block() {
  printf 'Merge blocked by .claude/hooks/guard-operator-merge.sh: %s\n' "$1" >&2
  exit 2
}

input=$(cat)
cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null) ||
  block "could not parse the hook input."

# Only `gh pr merge` in command position counts: at the start of a line or
# after ; & | ( $( or a backtick, optionally behind VAR=value assignments.
# The same words inside quotes, a heredoc body or a commit message do not.
merge_re='(^|[;&|(`]|\$\()[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*gh[[:space:]]+pr[[:space:]]+merge([[:space:]]|$)'
printf '%s\n' "$cmd" | grep -Eq "$merge_re" || exit 0

count=$(printf '%s\n' "$cmd" | grep -Eo "$merge_re" | wc -l | tr -d ' ')
[ "$count" -eq 1 ] || block "merge one PR per command, so each can be checked."
cmd=$(printf '%s\n' "$cmd" | grep -E "$merge_re")

root="${CLAUDE_PROJECT_DIR:-$(printf '%s' "$input" | jq -r '.cwd // empty')}"
skill="$root/.claude/skills/odc-orchestration/SKILL.md"
[ -r "$skill" ] || block "cannot read $skill to get the operator-merges list."

# The skill's line reads: `gh pr diff <N> --name-only | grep -E '<regex>'`
regex=$(grep -o "gh pr diff <N> --name-only | grep -E '[^']*'" "$skill" | head -n 1 |
  sed -E "s/^.*grep -E '//; s/'$//")
[ -n "$regex" ] || block "cannot find the operator-merges grep in odc-orchestration \"Merging\"."
self_re='^\.claude/(settings\.json$|hooks/)'

# Arguments after `gh pr merge`, up to the next shell separator.
args=$(printf '%s' "$cmd" | sed -E 's/^.*gh[[:space:]]+pr[[:space:]]+merge//' |
  sed -E 's/(&&|\|\||;|\||\)).*$//')

selector=""
repo=()
set -f
# shellcheck disable=SC2086  # deliberate word splitting of the argument list
set -- $args
set +f
while [ $# -gt 0 ]; do
  case "$1" in
    -R | --repo)
      [ $# -ge 2 ] || block "--repo has no value."
      repo=(--repo "$2")
      shift 2
      ;;
    --repo=*)
      repo=(--repo "${1#--repo=}")
      shift
      ;;
    -t | --subject | -b | --body | -F | --body-file | -A | --author-email | --match-head-commit)
      shift 2
      ;;
    -*) shift ;;
    *)
      [ -z "$selector" ] && selector="$1"
      shift
      ;;
  esac
done
selector="${selector//\"/}"
selector="${selector//\'/}"

if [ -n "$selector" ]; then
  files=$(gh pr diff "$selector" --name-only "${repo[@]+"${repo[@]}"}" 2>&1) ||
    block "could not list the files of PR $selector: $files"
else
  files=$(gh pr diff --name-only "${repo[@]+"${repo[@]}"}" 2>&1) ||
    block "could not list the files of the current branch's PR: $files"
fi

hits=$(printf '%s\n' "$files" | grep -E "$regex|$self_re")
if [ -n "$hits" ]; then
  block "PR ${selector:-for this branch} touches paths only the operator merges (odc-orchestration, \"Merging\"):
$hits
Report it ready to the operator instead of merging it."
fi
exit 0
