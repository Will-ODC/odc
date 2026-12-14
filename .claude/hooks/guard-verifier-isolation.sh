#!/usr/bin/env bash
#
# PreToolUse hook for the odc-verifier-builder subagent only (wired in that
# agent's frontmatter, so it runs only while that agent is active).
#
# A verifier is built from contracts/ alone; its independence from the ledger
# is the product property (root CLAUDE.md, "Workflow"). The agent file states
# the rule; this hook enforces the part a hook can see: no tool call may name a
# path outside what the builder may read, and no repo-wide search may run
# without naming an allowed path.
#
# Allowed: contracts/, services/verifier/, tools/verifier-ts/,
# docs/charter.md, docs/plans/phase-0.md (the T7/T7b ticket text).
# Which of the two verifiers is "the other one" depends on the ticket, so the
# hook allows both; the agent file still forbids reading the other one.
#
# Best effort, not a sandbox: it reads the tool input, so a command that
# reaches a forbidden path without naming it is not caught. A sparse worktree
# remains the strong defence. Exit 2 = block, stderr goes to the agent.

set -u

block() {
  printf 'Blocked by .claude/hooks/guard-verifier-isolation.sh: %s\n' "$1" >&2
  printf 'A verifier builder reads only contracts/, its own verifier directory, docs/charter.md and docs/plans/phase-0.md.\n' >&2
  exit 2
}

input=$(cat)
tool=$(printf '%s' "$input" | jq -r '.tool_name // empty' 2>/dev/null) ||
  block "could not parse the hook input."
# Every string in the tool input: paths, patterns, commands.
text=$(printf '%s' "$input" | jq -r '[.tool_input | .. | strings] | join("\n")')

forbidden='(^|[^[:alnum:]_-])(services/(ledger|identity|signer|tally|web|mcp)|apps/|tools/(fixtures-gen|rehearsal|service-certs)|tests/|memory/|docs/(decisions|security|audits|mockups|implementation-plan))'
if printf '%s' "$text" | grep -Eq "$forbidden"; then
  block "this call names a path outside the verifier's allowed inputs."
fi

allowed='(contracts|services/verifier|tools/verifier-ts)(/|$|[[:space:]])|docs/charter\.md|docs/plans/phase-0\.md'

case "$tool" in
  Grep | Glob)
    path=$(printf '%s' "$input" | jq -r '.tool_input.path // empty')
    [ -n "$path" ] || block "$tool with no path searches the whole repository; name an allowed directory."
    rel="${path#"${CLAUDE_PROJECT_DIR:-}"/}"
    printf '%s' "$rel" | grep -Eq "^($allowed)" ||
      block "$tool path '$path' is outside the allowed inputs."
    ;;
  Bash)
    cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')
    search='(^|[;&|[:space:]])(rg|ag|grep[[:space:]]+-[[:alnum:]]*[rR]|find|git[[:space:]]+(grep|log|show|diff|blame))([[:space:]]|$)'
    if printf '%s' "$cmd" | grep -Eq "$search"; then
      printf '%s' "$cmd" | grep -Eq "$allowed" ||
        block "a repository search or git history command must name an allowed path."
    fi
    ;;
esac
exit 0
