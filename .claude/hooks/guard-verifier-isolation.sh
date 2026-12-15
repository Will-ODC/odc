#!/usr/bin/env bash
#
# PreToolUse hook for the odc-verifier-builder subagent only (wired in that
# agent's frontmatter, so it runs only while that agent is active).
#
# A verifier is built from contracts/ alone; its independence from the ledger
# is the product property (root CLAUDE.md, "Workflow"). The agent file states
# the rule; this hook enforces what a hook can see:
#
# - File tools (Read, Edit, Write, NotebookEdit, Grep, Glob) may only name a
#   path inside the allowlist below; `..` is refused.
# - Bash commands may not name a forbidden path, and a repository search or
#   git history command must name an allowed path and no `..`.
#
# Allowlist: contracts/, services/verifier/, tools/verifier-ts/,
# docs/charter.md, docs/plans/phase-0.md (the T7/T7b ticket text). Which of
# the two verifiers is "the other one" depends on the ticket, so both are
# allowed here; the agent file still forbids reading the other one.
#
# Best effort, not a sandbox: a Bash command that reaches a forbidden path
# without naming it is not caught. Exit 2 = block, stderr goes to the agent.

set -u

block() {
  printf 'Blocked by .claude/hooks/guard-verifier-isolation.sh: %s\n' "$1" >&2
  printf 'A verifier builder reads only contracts/, its own verifier directory, docs/charter.md and docs/plans/phase-0.md. For git history, name your directory: git log -- services/verifier\n' >&2
  exit 2
}

command -v jq >/dev/null 2>&1 || block "jq is required by this hook and is not installed."
input=$(cat)
tool=$(printf '%s' "$input" | jq -r '.tool_name // empty' 2>/dev/null) ||
  block "could not parse the hook input."
root="${CLAUDE_PROJECT_DIR:-}"
cwd=$(printf '%s' "$input" | jq -r '.cwd // empty')

allowed_re='^(contracts(/|$)|services/verifier(/|$)|tools/verifier-ts(/|$)|docs/charter\.md$|docs/plans/phase-0\.md$)'

# Repo-relative form of a tool path; empty when it is outside the repository.
relpath() {
  local p="$1"
  case "$p" in
    /*) ;;
    *) p="${cwd:-$root}/$p" ;;
  esac
  p="${p%/}"
  if [ -n "$root" ] && [ "$p" = "$root" ]; then
    printf '.'
  elif [ -n "$root" ] && [ "${p#"$root"/}" != "$p" ]; then
    printf '%s' "${p#"$root"/}"
  fi
}

check_path() { # tool path
  case "$2" in
    *..*) block "$1 path '$2' contains '..'." ;;
  esac
  rel=$(relpath "$2")
  printf '%s' "$rel" | grep -Eq "$allowed_re" ||
    block "$1 path '$2' is outside the allowed inputs."
}

case "$tool" in
  Read | Edit | Write)
    check_path "$tool" "$(printf '%s' "$input" | jq -r '.tool_input.file_path // empty')"
    ;;
  NotebookEdit)
    check_path "$tool" "$(printf '%s' "$input" | jq -r '.tool_input.notebook_path // empty')"
    ;;
  Grep | Glob)
    path=$(printf '%s' "$input" | jq -r '.tool_input.path // empty')
    [ -n "$path" ] || block "$tool with no path searches the whole repository; name an allowed directory."
    check_path "$tool" "$path"
    if [ "$tool" = Glob ]; then
      case "$(printf '%s' "$input" | jq -r '.tool_input.pattern // empty')" in
        *..* | /* | ~*) block "Glob pattern may not contain '..' or start with / or ~." ;;
      esac
    fi
    ;;
  Bash)
    cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')
    # The repository root itself (with or without a trailing slash, or as
    # root/* or root/.) would search everything, ledger included.
    if [ -n "$root" ]; then
      printf '%s' "$cmd" | ROOT="$root" perl -ne 'BEGIN { $r = quotemeta $ENV{ROOT} } exit 1 if m{$r/?(?:[\s"\x27*.;&|)]|\z)}' ||
        block "the repository root itself is outside the allowed inputs."
      # Treat absolute paths into the repo like repo-relative ones.
      cmd="${cmd//"$root"\//}"
    fi
    start='(^|[^[:alnum:]_./-])'
    forbidden="${start}(services/(ledger|identity|signer|tally|web|mcp)|services/?([[:space:]]|$)|apps(/|[[:space:]]|$)|tools/(fixtures-gen|rehearsal|service-certs)|tools/?([[:space:]]|$)|tests(/|[[:space:]]|$)|memory(/|[[:space:]]|$)|docs/(decisions|security|audits|mockups|reference|implementation-plan)|docs/?([[:space:]]|$))"
    printf '%s' "$cmd" | grep -Eq "$forbidden" &&
      block "this command names a path outside the verifier's allowed inputs."
    # Plan files other than phase-0.md are other tickets' discussion.
    plans=$(printf '%s' "$cmd" | grep -Eo "${start}docs/plans/[^[:space:]'\"]*" | sed -E 's/^[^d]*//' | grep -v '^docs/plans/phase-0\.md$')
    [ -z "$plans" ] || block "plan files other than docs/plans/phase-0.md are other tickets' discussion."
    # Absolute paths and ~ that survive the strip above point outside the
    # repository, or at its root.
    printf '%s' "$cmd" | sed -E 's#/dev/(null|std(in|out|err)|fd/[0-9]+)##g' | grep -Eq "(^|[[:space:]=:'\"])(~|/)" &&
      block "absolute paths and ~ are refused; use repository-relative paths inside the allowed inputs."
    [ -n "$root" ] && case "$cmd" in *"$root"*) block "the repository root itself is outside the allowed inputs." ;; esac
    # A `..` path segment (not Go's `./...`).
    printf '%s' "$cmd" | grep -Eq "(^|[/[:space:]'\"=:])\.\.(/|[[:space:]'\"]|\$)" &&
      block "'..' is refused in verifier-builder commands."
    printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])(pushd|popd)([[:space:]]|$)|git[[:space:]]+-C' &&
      block "pushd, popd and git -C are refused; cd into an allowed directory instead."

    # Git history is repository-wide whatever the cwd: it must carry a `--`
    # pathspec made only of allowed paths.
    # Each command in a chain is checked on its own.
    # Global options may come before the subcommand (git --no-pager log,
    # git -c k=v show).
    history='(^|[[:space:]])git([[:space:]]+-[^[:space:]]+([[:space:]]+[^-[:space:]][^[:space:]]*)?)*[[:space:]]+(log|show|diff|blame|grep|whatchanged|reflog|cat-file|ls-tree|archive|format-patch|stash[[:space:]]+show)([[:space:]]|$)'
    relcwd=$(relpath "${cwd:-$root}")
    segments=$(printf '%s' "$cmd" | perl -pe 's/(&&|\|\||;|\|)/\n/g')
    while IFS= read -r seg; do
      printf '%s' "$seg" | grep -Eq "$history" || continue
      spec=$(printf '%s' "$seg" | sed -nE 's/.*[[:space:]]--[[:space:]]+(.*)$/\1/p')
      [ -n "$spec" ] || block "a git history command needs a pathspec: git log -- services/verifier"
      set -f
      for p in $spec; do
        p=$(printf '%s' "$p" | tr -d "\"'")
        case "$p" in
          :*) block "git pathspec magic ('$p') is refused; name a plain path." ;;
        esac
        full="$p"
        [ "$relcwd" = "." ] || full="$relcwd/$p"
        full="${full%/}"
        [ "$full" = "$relcwd/." ] && full="$relcwd"
        printf '%s' "$full" | grep -Eq "$allowed_re" ||
          block "git pathspec '$p' is outside the allowed inputs."
      done
      set +f
    done <<EOF
$segments
EOF

    # Recursive searches: allowed from inside an allowed directory, or when
    # every path they name is inside one.
    search='(^|[;&|[:space:]])(rg|ag|ack|find|tree|grep([[:space:]]+[^;&|]*)?[[:space:]]+(-[[:alnum:]]*[rR][[:alnum:]]*|--recursive|--dereference-recursive|-d[[:space:]]*recurse|--directories=recurse))([[:space:]]|$)'
    if printf '%s' "$cmd" | grep -Eq "$search"; then
      relcwd=$(relpath "${cwd:-$root}")
      if ! printf '%s' "$relcwd" | grep -Eq "$allowed_re" || printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])cd([[:space:]]|$)'; then
        printf '%s' "$cmd" | grep -Eq "${start}(contracts|services/verifier|tools/verifier-ts)(/|[[:space:]]|$)" ||
          block "a recursive search must name an allowed path or run from inside one."
        # Any other bare path-like token (., *, a directory) widens the search.
        printf '%s' "$cmd" | grep -Eq '(^|[[:space:]])(\.|\./?|\*)([[:space:]]|$)' &&
          block "a recursive search from outside the allowed inputs may not search '.' or '*'."
      fi
    fi
    ;;
esac
exit 0
