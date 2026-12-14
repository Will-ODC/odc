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
    case "$(printf '%s' "$input" | jq -r '.tool_input.pattern // empty')" in
      *..*) [ "$tool" = Glob ] && block "Glob pattern contains '..'." ;;
    esac
    ;;
  Bash)
    cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')
    # Treat absolute paths into the repo like repo-relative ones.
    [ -n "$root" ] && cmd="${cmd//"$root"\//}"
    start='(^|[^[:alnum:]_./-])'
    forbidden="${start}(services/(ledger|identity|signer|tally|web|mcp)|services/?([[:space:]]|$)|apps(/|[[:space:]]|$)|tools/(fixtures-gen|rehearsal|service-certs)|tools/?([[:space:]]|$)|tests(/|[[:space:]]|$)|memory(/|[[:space:]]|$)|docs/(decisions|security|audits|mockups|reference|implementation-plan)|docs/?([[:space:]]|$))"
    printf '%s' "$cmd" | grep -Eq "$forbidden" &&
      block "this command names a path outside the verifier's allowed inputs."
    # Plan files other than phase-0.md are other tickets' discussion.
    plans=$(printf '%s' "$cmd" | grep -Eo "${start}docs/plans/[^[:space:]'\"]*" | sed -E 's/^[^d]*//' | grep -v '^docs/plans/phase-0\.md$')
    [ -z "$plans" ] || block "plan files other than docs/plans/phase-0.md are other tickets' discussion."
    search='(^|[;&|[:space:]])(rg|ag|grep[[:space:]]+-[[:alnum:]]*[rR][[:alnum:]]*|find|git[[:space:]]+(grep|log|show|diff|blame))([[:space:]]|$)'
    if printf '%s' "$cmd" | grep -Eq "$search"; then
      case "$cmd" in
        *..*) block "a repository search or git history command may not use '..'." ;;
      esac
      # Allowed when it names an allowed path, or runs from inside one and
      # does not cd elsewhere.
      if ! printf '%s' "$cmd" | grep -Eq "${start}(contracts|services/verifier|tools/verifier-ts)(/|[[:space:]]|$)|docs/charter\.md|docs/plans/phase-0\.md"; then
        relcwd=$(relpath "${cwd:-$root}")
        if ! printf '%s' "$relcwd" | grep -Eq "$allowed_re" || printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])cd([[:space:]]|$)'; then
          block "a repository search or git history command must name an allowed path."
        fi
      fi
    fi
    ;;
esac
exit 0
