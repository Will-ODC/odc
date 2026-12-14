#!/usr/bin/env bash
#
# Regression tests for the hooks in .claude/hooks/. Run in CI (guard-tests)
# and locally: bash .claude/hooks/hooks.test.sh
#
# The merge guard calls `gh`; a stub on PATH returns a fixed file list per PR
# selector, so these tests need no network. The stub answers the
# current-branch PR (no selector) with a harmless file, so a parse that loses
# the selector shows up as a wrong "allowed" rather than hiding behind a
# fail-closed error.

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
  102 | https://github.com/o/r/pull/102 | contracts/t3-schema) printf 'contracts/event-schema.md\n' ;;
  103) printf '.claude/skills/odc-pipeline/SKILL.md\n' ;;
  104) printf '.claude/hooks/guard-operator-merge.sh\n' ;;
  105) printf '.claude/agents/odc-reviewer.md\n' ;;
  106) printf 'apps/pulse/CLAUDE.md\n' ;;
  107) printf '.claude/settings.json\n' ;;
  108) printf '.claude/agents/odc-verifier-builder.md\n' ;;
  "") printf 'apps/pulse/src/b.ts\n' ;;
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

# Allowed
check "non-merge command passes" 0 "$(merge 'git status')"
check "gh pr view passes" 0 "$(merge 'gh pr view 102')"
check "ordinary app PR may merge" 0 "$(merge "$M 101 --squash --match-head-commit abc123")"
check "nested CLAUDE.md is not root" 0 "$(merge "$M 106 --squash")"
check "current-branch PR" 0 "$(merge "$M --squash")"
check "phrase in a commit message" 0 "$(merge "git commit -m \"docs: never $M 102\"")"
check "phrase in an echo" 0 "$(merge "echo '$M 102'")"
check "phrase in a heredoc body" 0 "$(merge "cat > f <<'X'
run: please do not $M 102
X")"

# Blocked: the list
check "contracts PR is blocked" 2 "$(merge "$M 102 --squash")"
check "pipeline skill PR is blocked" 2 "$(merge "$M 103 --squash")"
check "reviewer agent PR is blocked" 2 "$(merge "$M 105 --squash")"
check "hook files are self-protected" 2 "$(merge "$M 104 --squash")"
check "settings.json is self-protected" 2 "$(merge "$M 107 --squash")"
check "verifier-builder agent is self-protected" 2 "$(merge "$M 108 --squash")"

# Blocked: selector forms and command positions
check "PR URL selector" 2 "$(merge "$M https://github.com/o/r/pull/102 --squash")"
check "branch selector" 2 "$(merge "$M contracts/t3-schema --squash")"
check "--repo before selector" 2 "$(merge "$M --repo o/r --squash 102")"
check "-R before selector" 2 "$(merge "$M -R o/r 102")"
check "--repo= form" 2 "$(merge "$M --repo=o/r 102")"
check "plain flags before selector" 2 "$(merge "$M --squash --delete-branch 102")"
check "chained after cd" 2 "$(merge "cd /tmp && $M 102 --squash && echo done")"
check "env assignment prefix" 2 "$(merge "GH_DEBUG=1 $M 102 --squash")"
check "inside a subshell" 2 "$(merge "( $M 102 --squash )")"
check "inside braces" 2 "$(merge "{ $M 102; }")"
check "after if/then" 2 "$(merge "if gh pr checks 102; then $M 102 --squash; fi")"
check "in a for loop" 2 "$(merge "for n in 102; do $M \$n --squash; done")"
check "env wrapper" 2 "$(merge "env GH_DEBUG=1 $M 102")"
check "command wrapper" 2 "$(merge "command $M 102")"
check "full path to gh" 2 "$(merge "/opt/homebrew/bin/$M 102")"
check "xargs is refused" 2 "$(merge "echo 101 | xargs $M")"
check "xargs -I is refused" 2 "$(merge "echo 101 | xargs -I{} $M {}")"

# Blocked: cannot tell which PR (fail closed)
check "quoted subject before selector" 2 "$(merge "$M -t 'x | y' 102")"
check "multi-line body before selector" 2 "$(merge "$M --squash --body \"line1
line2\" 102")"
check "variable selector" 2 "$(merge "PR=102; $M \$PR")"
check "phrase repeated in subject" 2 "$(merge "$M 101 --subject \"revert $M 102\"")"
check "two merges in one command" 2 "$(merge "$M 101 --squash; $M 101 --squash")"
check "line continuation" 2 "$(merge "$M \\
102")"
check "unknown PR fails closed" 2 "$(merge "$M 999 --squash")"

# Fails closed when the regex cannot be read (no git, no skill file).
mkdir -p "$tmp/empty"
jq -n --arg c "$M 101" '{tool_name:"Bash", tool_input:{command:$c}}' |
  PATH="$tmp/bin:$PATH" CLAUDE_PROJECT_DIR="$tmp/empty" bash "$here/guard-operator-merge.sh" 2>/dev/null
check "missing skill fails closed" 2 "$?"

# --- verifier isolation --------------------------------------------------------
iso() { # hook input JSON -> exit code
  printf '%s' "$1" | CLAUDE_PROJECT_DIR="$root" bash "$here/guard-verifier-isolation.sh" 2>/dev/null
  echo $?
}
R="$root"
bash_in() { # cwd command -> hook input JSON
  jq -n --arg d "$1" --arg c "$2" '{tool_name:"Bash", cwd:$d, tool_input:{command:$c}}'
}

# Allowed
check "read a contract" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/contracts/hashing.md"}}')"
check "read a fixture" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/contracts/fixtures/v1.ndjson"}}')"
check "read verifier source" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/services/verifier/main.go"}}')"
check "read verifier-ts" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/tools/verifier-ts/tests/a.test.ts"}}')"
check "read the phase-0 plan" 0 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/docs/plans/phase-0.md"}}')"
check "write verifier code mentioning the ledger" 0 "$(iso '{"tool_name":"Write","tool_input":{"file_path":"'"$R"'/services/verifier/a.go","content":"// never import services/ledger"}}')"
check "grep in contracts" 0 "$(iso '{"tool_name":"Grep","tool_input":{"pattern":"hash","path":"'"$R"'/contracts"}}')"
check "go test in verifier" 0 "$(iso "$(bash_in "$R" 'cd services/verifier && go test ./...')")"
check "pnpm test in verifier-ts" 0 "$(iso "$(bash_in "$R/tools/verifier-ts" 'pnpm test')")"
check "git status" 0 "$(iso "$(bash_in "$R" 'git status')")"
check "rg in contracts" 0 "$(iso "$(bash_in "$R" 'rg canonical contracts/')")"
check "grep -rn inside own dir" 0 "$(iso "$(bash_in "$R/services/verifier" 'grep -rn Verdict .')")"
check "git log of own dir" 0 "$(iso "$(bash_in "$R" 'git log -- services/verifier')")"

# Blocked
check "read ledger source" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/services/ledger/src/index.ts"}}')"
check "read memory" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/memory/STATE.md"}}')"
check "read an ADR" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/docs/decisions/0010-x.md"}}')"
check "read another plan" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/docs/plans/hash-chain-unknown-ballot-batching.md"}}')"
check "read docs/reference" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/docs/reference/a.md"}}')"
check "read fixtures-gen" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/tools/fixtures-gen/src/a.ts"}}')"
check "read via .. traversal" 2 "$(iso '{"tool_name":"Read","tool_input":{"file_path":"'"$R"'/contracts/../services/ledger/a.ts"}}')"
check "grep without path" 2 "$(iso '{"tool_name":"Grep","tool_input":{"pattern":"hash"}}')"
check "grep path traversal" 2 "$(iso '{"tool_name":"Grep","tool_input":{"pattern":"hash","path":"'"$R"'/contracts/../services"}}')"
check "glob at repo root" 2 "$(iso '{"tool_name":"Glob","tool_input":{"pattern":"**/*.ts","path":"'"$R"'"}}')"
check "glob pattern traversal" 2 "$(iso '{"tool_name":"Glob","tool_input":{"pattern":"../../**/*.ts","path":"'"$R"'/contracts"}}')"
check "rg across the repo" 2 "$(iso "$(bash_in "$R" 'rg canonical')")"
check "grep -rn across the repo" 2 "$(iso "$(bash_in "$R" 'grep -rn canonical . --include=*.ts')")"
check "rg with an extra .." 2 "$(iso "$(bash_in "$R" 'rg canonical contracts/ ..')")"
check "rg contracts plus services" 2 "$(iso "$(bash_in "$R" 'rg canonical contracts/ services/')")"
check "search after cd out of own dir" 2 "$(iso "$(bash_in "$R/services/verifier" 'cd ../.. && rg canonical')")"
check "git log of ledger" 2 "$(iso "$(bash_in "$R" 'git log -p services/ledger')")"
check "cat ledger file" 2 "$(iso "$(bash_in "$R" 'cat services/ledger/src/hash.ts')")"
check "cat ledger by absolute path" 2 "$(iso "$(bash_in "$R" "cat $R/services/ledger/src/hash.ts")")"
check "cat another plan" 2 "$(iso "$(bash_in "$R" 'cat docs/plans/pulse.md')")"

printf 'hooks.test.sh: %s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
