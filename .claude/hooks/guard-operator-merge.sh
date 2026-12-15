#!/usr/bin/env bash
#
# PreToolUse(Bash) hook: refuse `gh pr merge` on a PR the operator must merge.
#
# Design: rather than parse every shell form, accept exactly one form, the one
# odc-orchestration "Merging" prescribes:
#
#     gh pr merge <N> --squash --match-head-commit <sha> [--delete-branch]
#
# optionally after `cd <dir> &&`, alone in the Bash call. Quoted strings and
# heredoc bodies are removed first, so the phrase inside a commit message, an
# echo or a PR body does not count. Any other remaining mention of the merge
# command is refused with the form to use. For the accepted form, the hook
# lists the PR's files and refuses when any matches the operator-merges grep.
#
# The grep has one home: `.claude/skills/odc-orchestration/SKILL.md`,
# "Merging". The hook reads master's copy (falling back to the working tree),
# so a checkout parked at an old PR head cannot weaken it, and adds the files
# that wire the hooks, so a PR cannot switch a guard off and merge itself.
#
# CLAUDE.md and skills are context, not enforcement; a PreToolUse hook is the
# documented way to block an action whatever the model decides. Hooks from
# .claude/settings.json also run inside subagents. Codex and Antigravity do not
# read this file; the written rule still governs them. Not a sandbox: `gh api`,
# a script file, or a command spelled to dodge the match can still merge.
# `eval`, `source` and `sh -c` around the merge command are refused.
#
# Exit 2 = block (stderr goes to Claude); exit 0 = normal permission flow.

set -u

block() {
  printf 'Merge blocked by .claude/hooks/guard-operator-merge.sh: %s\n' "$1" >&2
  exit 2
}

command -v jq >/dev/null 2>&1 || block "jq is required by this hook and is not installed."
command -v perl >/dev/null 2>&1 || block "perl is required by this hook and is not installed."
input=$(cat)
cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null) ||
  block "could not parse the hook input."
# Join backslash-continued lines, as the shell does.
cmd=$(printf '%s' "$cmd" | perl -0777 -pe 's/\\\n//g')

# Cheap exit for the common case: the words never appear at all.
printf '%s' "$cmd" | grep -Eq 'gh[^[:alnum:]]+pr[^[:alnum:]]+merge' || exit 0

mention='(^|[^[:alnum:]_-])gh[^[:alnum:]]+pr[^[:alnum:]]+merge([^[:alnum:]_-]|$)'

# A shell that runs a string hides the command from everything below.
printf '%s' "$cmd" | grep -Eq '(^|[^[:alnum:]_-])(eval|source|(ba|z|da|k)?sh[[:space:]]+-[[:alnum:]]*c)([^[:alnum:]_-]|$)' &&
  printf '%s' "$cmd" | grep -Eq "$mention" &&
  block "do not run the merge through eval, source or sh -c; use: gh pr merge <N> --squash --match-head-commit <sha>"

# Remove only text the shell never runs: the bodies of heredocs with a quoted
# terminator (the opener line stays), single-quoted strings, and double-quoted
# strings with no $( or backtick inside.
bare=$(printf '%s' "$cmd" | perl -0777 -pe '
  s/(<<-?[ \t]*(["\x27])(\w+)\2[^\n]*\n)(?:.*?\n)??[ \t]*\3[ \t]*(?=\n|\z)/$1/gs;
  s/(\\.)|(\x27[^\x27]*\x27)|"((?:\\.|[^"\\])*)"/ my ($e, $q, $s) = ($1, $2, $3); defined $e ? (substr($e, 1) =~ m{[\x27"]} ? "E" : substr($e, 1)) : defined $q ? "Q" : ($s =~ m{\$\(|`} ? "\"$s\"" : "Q") /ge;
')

# Any remaining mention, however it is wrapped, counts as a merge.
printf '%s' "$bare" | grep -Eq "$mention" || exit 0

case "$cmd" in
  *$'\n'*) block "use exactly: gh pr merge <N> --squash --match-head-commit <sha>, alone in a one-line command, so the hook can check the PR." ;;
esac
form='^[[:space:]]*(cd[[:space:]]+[^;&|`$()<>]+[[:space:]]*&&[[:space:]]*)?gh[[:space:]]+pr[[:space:]]+merge[[:space:]]+([0-9]+)[[:space:]]+--squash[[:space:]]+--match-head-commit[[:space:]]+[0-9a-f]{7,40}([[:space:]]+--delete-branch)?[[:space:]]*$'
printf '%s' "$cmd" | grep -Eq "$form" ||
  block "use exactly: gh pr merge <N> --squash --match-head-commit <sha>, alone in the command (odc-orchestration, \"Merging\"), so the hook can check the PR."
selector=$(printf '%s' "$cmd" | sed -E 's/.*gh[[:space:]]+pr[[:space:]]+merge[[:space:]]+([0-9]+).*/\1/')

root="${CLAUDE_PROJECT_DIR:-$(printf '%s' "$input" | jq -r '.cwd // empty')}"
skill_path=".claude/skills/odc-orchestration/SKILL.md"
skill_text=$(git -C "$root" show "origin/master:$skill_path" 2>/dev/null) ||
  skill_text=$(cat "$root/$skill_path" 2>/dev/null) ||
  block "cannot read $skill_path to get the operator-merges list."

# The skill's line reads: `gh pr diff <N> --name-only | grep -E '<regex>'`
regex=$(printf '%s\n' "$skill_text" | grep -o "gh pr diff <N> --name-only | grep -E '[^']*'" |
  head -n 1 | sed -E "s/^.*grep -E '//; s/'$//")
[ -n "$regex" ] || block "cannot find the operator-merges grep in odc-orchestration \"Merging\"."
self_re='^\.claude/(settings\.json$|hooks/|agents/odc-verifier-builder\.md$)'

files=$(cd "${root:-.}" && gh pr diff "$selector" --name-only 2>&1) ||
  block "could not list the files of PR $selector: $files"

hits=$(printf '%s\n' "$files" | grep -E "$regex|$self_re")
if [ -n "$hits" ]; then
  block "PR $selector touches paths only the operator merges (odc-orchestration, \"Merging\"):
$hits
Report it ready to the operator instead of merging it."
fi
exit 0
