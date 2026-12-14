#!/usr/bin/env bash
#
# PreToolUse(Bash) hook: refuse `gh pr merge` on a PR the operator must merge.
#
# The operator-merges list lives in one place: the grep in
# `.claude/skills/odc-orchestration/SKILL.md`, "Merging". This hook reads that
# regex from master's copy of the skill (falling back to the working tree), so
# a checkout parked at an old PR head cannot weaken it. It adds the files that
# wire the hooks, so an agent cannot switch a guard off and merge in one PR.
#
# CLAUDE.md and skills are context, not enforcement; a PreToolUse hook is the
# documented way to block an action whatever the model decides. Hooks from
# .claude/settings.json also run inside subagents. Codex and Antigravity do not
# read this file; the written rule still governs them.
#
# Fails closed: if the PR, its file list or the regex cannot be read, or the
# PR selector is not plain, the merge is refused with a reason. Exit 2 = block
# (stderr goes to Claude); exit 0 = not ours, normal permission flow continues.
#
# Not a sandbox: `bash -c`, `eval`, a gh alias or `gh api` can still merge.
# It catches the merge commands an agent writes in ordinary work.

set -u

block() {
  printf 'Merge blocked by .claude/hooks/guard-operator-merge.sh: %s\n' "$1" >&2
  exit 2
}

command -v jq >/dev/null 2>&1 || block "jq is required by this hook and is not installed."
input=$(cat)
cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null) ||
  block "could not parse the hook input."

# `gh pr merge` in command position: at the start of a line; after ; & | ( {
# ! $( or a backtick; or after a shell keyword or wrapper (then, do, xargs,
# env, sudo, ...) and that wrapper's own plain arguments. VAR=value prefixes
# and a path before `gh` are allowed. The same words inside quotes, a heredoc
# body or a commit message do not count.
kw='(^|[[:space:];&|({!`])'
lead="(^|[;&|({!\`]|\\\$\\(|${kw}(then|do|else|elif)|${kw}(time|env|command|nohup|sudo|xargs)([[:space:]]+[^[:space:];&|\`\"']+)*)"
merge_re="${lead}[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*([^[:space:];&|\`\"']*/)?gh[[:space:]]+pr[[:space:]]+merge([[:space:]]|\$)"

printf '%s\n' "$cmd" | grep -Eq "$merge_re" || exit 0

count=$(printf '%s\n' "$cmd" | grep -Eo 'gh[[:space:]]+pr[[:space:]]+merge([[:space:]]|$)' | wc -l | tr -d ' ')
[ "$count" -eq 1 ] || block "merge one PR per command, and keep the phrase out of the rest of it, so the hook can tell which PR is merged."
line=$(printf '%s\n' "$cmd" | grep -E "$merge_re")
case "$line" in
  *'\') block "the merge command continues on the next line; put it on one line." ;;
esac
printf '%s' "$line" | grep -Eq '(^|[[:space:];&|(])xargs([[:space:]]|$)' &&
  block "merging through xargs hides which PR is merged; merge one PR by number."

# Everything after the first command-position `gh pr merge` on that line, up
# to the next shell separator.
rest=$(RE="$merge_re" awk '{ if (match($0, ENVIRON["RE"])) { print substr($0, RSTART + RLENGTH); exit } }' <<<"$line")
args=$(printf '%s' "$rest" | sed -E 's/(&&|\|\||;|\||\)|[<>]).*$//')

selector=""
repo=()
first=$(printf '%s' "$args" | awk '{ print $1 }')
case "$first" in
  "" | -*)
    # No leading selector: only plain flags may follow, or we cannot tell
    # which PR this is.
    case "$args" in
      *[\'\"\$\`]*) block "put the PR number first (gh pr merge <N> ...), so the hook can check the right PR." ;;
    esac
    ;;
  *[\'\"\$\`\*\?]*)
    block "the PR selector '$first' is not plain; use the PR number."
    ;;
  *)
    selector="$first"
    ;;
esac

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
