#!/usr/bin/env bash
#
# Regression tests for the hooks in .claude/hooks/. Run in CI (guard-tests)
# and locally: bash .claude/hooks/hooks.test.sh
#
# The merge guard calls `gh`; a stub on PATH returns a fixed file list per PR
# selector, so these tests need no network.

set -u
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail=0
pass=0
check() { # name expected-exit actual-exit
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL: %s (expected exit %s, got %s)\n' "$1" "$2" "$3"
  fi
}

# --- gh stub -----------------------------------------------------------------
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
# Stub for: gh pr diff [<selector>] --name-only [--repo r]
sel=""
for a in "${@:3}"; do case "$a" in --*) ;; *) [ -z "$sel" ] && sel="$a" ;; esac; done
case "$sel" in
  101) printf 'apps/pulse/src/a.ts\napps/pulse/src/a.test.ts\n' ;;
  102) printf 'contracts/event-schema.md\n' ;;
  103) printf '.claude/skills/odc-pipeline/SKILL.md\n' ;;
  104) printf '.claude/hooks/guard-operator-merge.sh\n' ;;
  105) printf '.claude/agents/odc-reviewer.md\n' ;;
  106) printf 'apps/pulse/CLAUDE.md\n' ;;
  107) printf '.claude/settings.json\n' ;;
  "") printf 'services/ledger/src/x.ts\n' ;;
  *) echo "no pull requests found" >&2; exit 1 ;;
esac
STUB
chmod +x "$tmp/bin/gh"

merge() { # command -> exit code of the merge guard
  jq -n --arg c "$1" '{tool_name:"Bash", tool_input:{command:$c}}' |
    PATH="$tmp/bin:$PATH" CLAUDE_PROJECT_DIR="$root" bash "$here/guard-operator-merge.sh" 2>/dev/null
  echo $?
}
M="gh pr merge" # keeps the literal phrase out of command position in this file

check "non-merge command passes" 0 "$(merge 'git status')"
check "gh pr view passes" 0 "$(merge 'gh pr view 102')"
check "ordinary app PR may merge" 0 "$(merge "$M 101 --squash --match-head-commit abc123")"
check "contracts PR is blocked" 2 "$(merge "$M 102 --squash")"
check "pipeline skill PR is blocked" 2 "$(merge "$M 103 --squash")"
check "hook files are self-protected" 2 "$(merge "$M 104 --squash")"
check "settings.json is self-protected" 2 "$(merge "$M 107 --squash")"
check "reviewer agent PR is blocked" 2 "$(merge "$M 105 --squash")"
check "nested CLAUDE.md is not root" 0 "$(merge "$M 106 --squash")"
check "flags before the selector" 2 "$(merge "$M --squash --subject \"x y\" 102")"
check "chained after cd" 2 "$(merge "cd /tmp && $M 102 --squash && echo done")"
check "env assignment prefix" 2 "$(merge "GH_DEBUG=1 $M 102 --squash")"
check "inside a subshell" 2 "$(merge "( $M 102 --squash )")"
check "current-branch PR" 0 "$(merge "$M --squash")"
check "unknown PR fails closed" 2 "$(merge "$M 999 --squash")"
check "two merges in one command" 2 "$(merge "$M 101 --squash; $M 101 --squash")"
check "phrase in a commit message" 0 "$(merge "git commit -m \"docs: never $M 102\"")"
check "phrase in an echo" 0 "$(merge "echo '$M 102'")"
check "phrase in a heredoc body" 0 "$(merge "cat > f <<'X'
run: please do not $M 102
X")"

# Fails closed when the regex cannot be read.
mkdir -p "$tmp/empty"
jq -n --arg c "$M 101" '{tool_name:"Bash", tool_input:{command:$c}}' |
  PATH="$tmp/bin:$PATH" CLAUDE_PROJECT_DIR="$tmp/empty" bash "$here/guard-operator-merge.sh" 2>/dev/null
check "missing skill fails closed" 2 "$?"

# --- verifier isolation --------------------------------------------------------
iso() { # hook input JSON -> exit code
  printf '%s' "$1" | CLAUDE_PROJECT_DIR="$root" bash "$here/guard-verifier-isolation.sh" 2>/dev/null
  echo $?
}

check "read a contract" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$root"'/contracts/hashing.md"}}')"
check "read ledger source" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$root"'/services/ledger/src/index.ts"}}')"
check "read memory" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"memory/STATE.md"}}')"
check "read an ADR" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"docs/decisions/0010-x.md"}}')"
check "read fixtures-gen" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"tools/fixtures-gen/src/a.ts"}}')"
check "read verifier-ts" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"tools/verifier-ts/src/a.ts"}}')"
check "read verifier source" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"services/verifier/main.go"}}')"
check "grep without path" 2 "$(iso '{"tool_name":"Grep","tool_input":{"pattern":"hash"}}')"
check "grep in contracts" 0 "$(iso '{"tool_name":"Grep","tool_input":{"pattern":"hash","path":"'"$root"'/contracts"}}')"
check "glob at repo root" 2 "$(iso '{"tool_name":"Glob","tool_input":{"pattern":"**/*.ts","path":"'"$root"'"}}')"
check "go test in verifier" 0 "$(iso '{"tool_name":"Bash","tool_input":{"command":"cd services/verifier && go test ./..."}}')"
check "rg across the repo" 2 "$(iso '{"tool_name":"Bash","tool_input":{"command":"rg canonical"}}')"
check "rg in contracts" 0 "$(iso '{"tool_name":"Bash","tool_input":{"command":"rg canonical contracts/"}}')"
check "git log of ledger" 2 "$(iso '{"tool_name":"Bash","tool_input":{"command":"git log -p services/ledger"}}')"
check "cat ledger file" 2 "$(iso '{"tool_name":"Bash","tool_input":{"command":"cat services/ledger/src/hash.ts"}}')"

printf 'hooks.test.sh: %s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
