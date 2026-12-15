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
    printf 'FAIL: %s (expected %s, got %s)\n' "$1" "$2" "$3"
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
  108) printf '.claude/agents/odc-verifier-builder.md\n' ;;
  109) printf 'REVIEW.md\n' ;;
  110) printf 'services/verifier/main.go\ntools/verifier-ts/src/a.ts\n' ;;
  111) printf 'docs/charter.md\n' ;;
  "") printf 'apps/pulse/src/b.ts\n' ;;
  *) echo "no pull requests found" >&2; exit 1 ;;
esac
STUB
chmod +x "$tmp/bin/gh"

# The guard reads the operator-merges grep from origin/master when it can. Give
# it a project dir outside git holding this checkout's skill, so the tests check
# the list on this branch, not master's.
proj="$tmp/proj"
mkdir -p "$proj/.claude/skills/odc-orchestration"
cp "$root/.claude/skills/odc-orchestration/SKILL.md" "$proj/.claude/skills/odc-orchestration/"

merge() { # command [permission_mode] -> 2 (refused), ask (prompt) or 0 (allowed)
  local out code
  out=$(jq -n --arg c "$1" --arg m "${2:-default}" '{tool_name:"Bash", permission_mode:$m, tool_input:{command:$c}}' |
    PATH="$tmp/bin:$PATH" CLAUDE_PROJECT_DIR="$proj" bash "$here/guard-operator-merge.sh" 2>/dev/null)
  code=$?
  if [ "$code" = 0 ] && [ "$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // empty' 2>/dev/null)" = ask ]; then
    echo ask
  else
    echo "$code"
  fi
}
M="gh pr merge" # keeps the literal phrase out of command position in this file

OK="--squash --match-head-commit abc1234" # the one accepted form

# Allowed
check "non-merge command passes" 0 "$(merge 'git status')"
check "gh pr view passes" 0 "$(merge 'gh pr view 102')"
check "ordinary app PR may merge" 0 "$(merge "$M 101 $OK")"
check "with --delete-branch" 0 "$(merge "$M 101 $OK --delete-branch")"
check "after cd" 0 "$(merge "cd /tmp/x && $M 101 $OK")"
check "nested CLAUDE.md is not root" 0 "$(merge "$M 106 $OK")"
check "phrase in a commit message" 0 "$(merge "git commit -m \"docs: never $M 102\"")"
check "phrase in parentheses in a message" 0 "$(merge "git commit -m 'fix ($M guard)'")"
check "phrase in an echo" 0 "$(merge "echo '$M 102'")"
check "phrase in a heredoc body" 0 "$(merge "cat > f <<'X'
run: please do not $M 102
$M 102 --squash
X")"

# Blocked: the list (accepted form)
check "contracts PR may merge" 0 "$(merge "$M 102 $OK")"
check "verifier PR may merge" 0 "$(merge "$M 110 $OK")"
check "charter PR asks the operator" ask "$(merge "$M 111 $OK")"
check "charter PR after cd asks" ask "$(merge "cd /tmp/x && $M 111 $OK")"
check "charter PR asks in auto mode" ask "$(merge "$M 111 $OK" auto)"
check "charter PR refused in bypassPermissions" 2 "$(merge "$M 111 $OK" bypassPermissions)"
check "app PR allowed in bypassPermissions" 0 "$(merge "$M 101 $OK" bypassPermissions)"
check "pipeline skill PR asks" ask "$(merge "$M 103 $OK")"
check "reviewer agent PR asks" ask "$(merge "$M 105 $OK")"
check "root REVIEW.md PR asks" ask "$(merge "$M 109 $OK")"
check "hook files ask (self-protected)" ask "$(merge "$M 104 $OK")"
check "settings.json asks (self-protected)" ask "$(merge "$M 107 $OK")"
check "verifier-builder agent asks (self-protected)" ask "$(merge "$M 108 $OK")"
check "unknown PR fails closed" 2 "$(merge "$M 999 $OK")"

# Blocked: anything but the accepted form, even for a harmless PR
check "without --match-head-commit" 2 "$(merge "$M 101 --squash")"
check "current-branch PR" 2 "$(merge "$M --squash")"
check "PR URL selector" 2 "$(merge "$M https://github.com/o/r/pull/101 $OK")"
check "--repo" 2 "$(merge "$M 101 $OK --repo o/r")"
check "flags before selector" 2 "$(merge "$M --squash 101 --match-head-commit abc1234")"
check "chained after the merge" 2 "$(merge "$M 101 $OK && echo done")"
check "env assignment prefix" 2 "$(merge "GH_DEBUG=1 $M 101 $OK")"
check "inside a subshell" 2 "$(merge "( $M 101 $OK )")"
check "after if/then" 2 "$(merge "if gh pr checks 101; then $M 101 $OK; fi")"
check "as an if condition" 2 "$(merge "if $M 101 $OK; then echo ok; fi")"
check "in a for loop" 2 "$(merge "for n in 101; do $M \$n $OK; done")"
check "timeout wrapper" 2 "$(merge "timeout 60 $M 101 $OK")"
check "exec wrapper" 2 "$(merge "exec $M 101 $OK")"
check "backslash-escaped gh" 2 "$(merge "\\$M 101 $OK")"
check "full path to gh" 2 "$(merge "/opt/homebrew/bin/$M 101 $OK")"
check "xargs" 2 "$(merge "echo 101 | xargs $M")"
check "case arm" 2 "$(merge "case x in x) $M 101 $OK;; esac")"
check "line continuation is joined" ask "$(merge "gh pr \\
merge 111 $OK")"
check "quoted subject" 2 "$(merge "$M 101 $OK -t 'x | y'")"
check "two merges" 2 "$(merge "$M 101 $OK; $M 101 $OK")"
check "merge on a heredoc opener line" 2 "$(merge "gh pr review 102 --approve --body-file - <<'X' && $M 102 $OK
body
X")"
check "merge inside a quoted \$(...)" 2 "$(merge "out=\"\$($M 102 --squash 2>&1)\"; echo \"\$out\"")"
check "merge in backticks inside quotes" 2 "$(merge "echo \"merged: \`$M 102 --squash\`\"")"
check "merge in an unquoted-terminator heredoc" 2 "$(merge "cat <<X
\$($M 102 --squash)
X")"
check "bash -c" 2 "$(merge "bash -c '$M 102 --squash'")"
check "eval" 2 "$(merge "eval \"$M 102\"")"
check "accepted form on two lines" 2 "$(merge "$M 101 $OK
echo done")"
check "apostrophe in double quotes before a merge" 2 "$(merge "echo \"Merging, don't stop\" && $M 102 --squash && echo 'ok'")"
check "apostrophe before a quoted substitution" 2 "$(merge "echo \"it's time\"; out=\"\$($M 102 --squash)\"; echo 'done'")"
check "escaped apostrophe outside quotes" 2 "$(merge "echo don\\'t; $M 102 --squash; echo 'x'")"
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
check "grep -n -r from root" 2 "$(iso "$(bash_in "$R" 'grep -n -r canonical .')")"
check "grep --recursive from root" 2 "$(iso "$(bash_in "$R" 'grep --recursive canonical')")"
check "grep -i -R contracts plus ." 2 "$(iso "$(bash_in "$R" 'grep -i -R canonical contracts .')")"
check "git log -p without pathspec in own dir" 2 "$(iso "$(bash_in "$R" 'cd services/verifier && git log -p')")"
check "git show without pathspec" 2 "$(iso "$(bash_in "$R/services/verifier" 'git show HEAD~3')")"
check "git log --oneline at root" 2 "$(iso "$(bash_in "$R" 'git log --oneline -5')")"
check "rg with an absolute root" 2 "$(iso "$(bash_in "$R" 'rg canonical contracts/ /')")"
check "rg with the repo root path" 2 "$(iso "$(bash_in "$R" "rg canonical contracts/ $R")")"
check "rg from own dir over /" 2 "$(iso "$(bash_in "$R/services/verifier" 'rg canonical /')")"
check "rg with ~" 2 "$(iso "$(bash_in "$R" 'rg canonical contracts/ ~/Desktop')")"
check "pushd" 2 "$(iso "$(bash_in "$R/services/verifier" 'pushd /tmp && rg x')")"
check "git -C" 2 "$(iso "$(bash_in "$R/services/verifier" 'git -C ../.. grep hash')")"
check "glob with an absolute pattern" 2 "$(iso '{"tool_name":"Glob","tool_input":{"pattern":"'"$R"'/services/ledger/**","path":"'"$R"'/contracts"}}')"
check "git diff with own pathspec" 0 "$(iso "$(bash_in "$R" 'git diff -- tools/verifier-ts')")"
check "git log pathspec relative to own dir" 0 "$(iso "$(bash_in "$R/services/verifier" 'git log --oneline -- .')")"
check "go test ./... in own dir" 0 "$(iso "$(bash_in "$R/services/verifier" 'go test ./...')")"
check "repo root with a slash" 2 "$(iso "$(bash_in "$R/services/verifier" "rg canonical $R/")")"
check "repo root slash star" 2 "$(iso "$(bash_in "$R/services/verifier" "grep -rn x $R/*")")"
check "find from the repo root" 2 "$(iso "$(bash_in "$R/services/verifier" "find $R/ -name '*.ts'")")"
check "pathspec with the repo root" 2 "$(iso "$(bash_in "$R" "git log -p -- services/verifier $R/")")"
check "contracts plus the repo root" 2 "$(iso "$(bash_in "$R" "rg canonical contracts $R/")")"
check "chained git log without pathspec" 2 "$(iso "$(bash_in "$R" 'git log -p -- services/verifier && git log -p')")"
check "git show after a scoped log" 2 "$(iso "$(bash_in "$R" 'git log -p --all -- services/verifier; git show HEAD~1')")"
check "echo -- then git log" 2 "$(iso "$(bash_in "$R/services/verifier" 'echo -- ok; git log -p')")"
check "git stash show" 2 "$(iso "$(bash_in "$R/services/verifier" 'git stash show -p')")"
check "git format-patch" 2 "$(iso "$(bash_in "$R/services/verifier" 'git format-patch -1 HEAD')")"
check "redirect to /dev/null" 0 "$(iso "$(bash_in "$R/services/verifier" 'go build ./... > /dev/null 2> /dev/null')")"
check "absolute repo path into contracts" 0 "$(iso "$(bash_in "$R/services/verifier" "go run ./cmd/verifier $R/contracts/fixtures/v1.ndjson")")"
check "tee to /tmp" 2 "$(iso "$(bash_in "$R/tools/verifier-ts" 'pnpm test | tee /tmp/out.txt')")"
check "git pathspec magic" 2 "$(iso "$(bash_in "$R/services/verifier" "git log -p -- ':(top)'")")"
check "git --no-pager log" 2 "$(iso "$(bash_in "$R/services/verifier" 'git --no-pager log -p')")"
check "git -c show" 2 "$(iso "$(bash_in "$R/services/verifier" 'git -c core.pager=cat show HEAD~1')")"
check "git --no-pager diff with own pathspec" 0 "$(iso "$(bash_in "$R/services/verifier" 'git --no-pager diff -- .')")"

printf 'hooks.test.sh: %s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
