#!/usr/bin/env bash
# Every headless suite that guards main: the smoke test, each component's
# tests/<area>/run.sh (the ported e2e suite's among them), and the SDK's unit
# and integration tests. Run it before merging into main. The bench suite
# isn't included: it compares targets and takes longer.
#
#   scripts/test-all.sh            all suites; exits non-zero if any fails
#   scripts/test-all.sh smoke ux   only the named suites (smoke, <area>, sdk-unit, sdk-it)
#   scripts/test-all.sh ux-2       only shard 2 of ux, the same files as in a whole run
#
# Each suite starts its own fresh dev instance named after this checkout, so
# workers sharing a machine don't collide. On Linux the suites run in
# parallel: a run then takes about as long as the longest suite instead of the
# sum, and main moves less while a merge check runs. ZENIUS_SERIAL=1 runs them
# one after another, which is the default on the Mac (the user's laptop).
# ZENIUS_JOBS=<n> runs at most n lanes at once, the longest first by the lane
# times in tests/lib/test-times.json (a lane it doesn't time yet first), on
# the Mac too (1 is serial).
#
# The longest suites run as shards when lanes run in parallel (SHARDS below):
# core-1 to core-4 and so on, each a lane with a dev Zen of its own and a run
# of the suite's files in the order node --test runs them (sorted by name),
# which tests/lib/shard.mjs cuts by each file's time in
# tests/lib/test-times.json. So a run takes about as long as its longest
# shard, and a shard that failed reruns alone, with the same files, on any
# machine. The summary names each shard's lane. ZENIUS_SHARDS replaces the
# list ("core:4 ux:4", or "" for none); a serial run keeps each suite whole,
# since more Zens one after another only cost time.
# scripts/lib/test-times.mjs refreshes the table from a run's logs.
# Logs go to $TMPDIR/zenius-test-all/. Each suite gets a zenius home of its
# own, never the user's ~/.zenius, and on Linux a temporary folder of its own
# too (see "lane_home" and "lane" below). A failed suite's summary
# lists every test its log names as failed, then the log's last 20 lines.
# When a suite that failed runs again, its failed run's log stays there as
# <suite>.log.failed, and the summary names it.
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
[[ -d $HOME/opt/node-v24.22.2-linux-x64/bin ]] && export PATH=$HOME/opt/node-v24.22.2-linux-x64/bin:$PATH
suffix=$(basename "$ROOT" | sed 's/^zenius-\{0,1\}//' | tr 'A-Z' 'a-z' | tr -c 'a-z0-9_\n-' '-')
# On Linux each suite's temporary folder sits right in TMPDIR (see "lane"
# below), and a test's Unix socket path inside it must fit in 108 bytes, its
# closing NUL counted. The deepest are input-1's keyring control socket, 63
# bytes below TMPDIR, and, in a checkout with the ux suite, a ux shard's
# self-check socket,
# /zt-ux-<i>-XXXXXX/zt-ux-XXXXXX/zhome/selfcheck/uxtest-<suffix>-s<i>.sock,
# 60 bytes below plus the checkout's suffix (for a shard number of one
# digit). So TMPDIR may have 40 bytes, or fewer in a checkout whose folder
# name makes a long suffix. A longer TMPDIR, such as a tool's scratch
# folder, fails the socket tests in ways that don't name it, so it stops the
# run here, before anything is written there.
TMPDIR_MAX=40
if [[ $(uname) == Linux ]]; then
  base=${TMPDIR:-/tmp}
  base=${base%/}
  # Bytes, as the socket limit counts them: in a UTF-8 locale ${#base}
  # counts characters.
  bytes=$(printf '%s' "$base" | LC_ALL=C wc -c)
  deepest=63
  if [[ -x $ROOT/tests/ux/run.sh ]]; then
    ux=$((60 + $(printf '%s' "${suffix:-main}" | LC_ALL=C wc -c)))
    ((ux > deepest)) && deepest=$ux
  fi
  most=$((108 - 1 - deepest))
  ((most > TMPDIR_MAX)) && most=$TMPDIR_MAX
  if ((bytes > most)); then
    why=
    ((most < TMPDIR_MAX)) && why=" This checkout's suffix, \"${suffix:-main}\", is in a ux shard's socket path: a checkout folder with a shorter name leaves more room."
    echo "test-all: TMPDIR is $((bytes)) bytes long, too long for the tests' Unix sockets (108 bytes). Use one of at most $most bytes, or unset it for /tmp.$why" >&2
    exit 1
  fi
fi
LOGS=${TMPDIR:-/tmp}/zenius-test-all/${suffix:-main}
# Owner-only, both levels: on a shared machine, /tmp is open to every account.
# A level that another account made first (after /tmp was emptied) is
# refused, not used: its owner could swap what's inside.
(umask 077; mkdir -p "$LOGS")
for level in "${LOGS%/*}" "$LOGS"; do
  if [[ -L $level || ! -d $level || ! -O $level ]]; then
    echo "test-all: $level isn't a folder of this account's own. Remove it, or set TMPDIR to a private folder." >&2
    exit 1
  fi
  chmod 700 "$level"
done
# A developer's gh may be signed in, with a token that can post wherever they
# can. No suite reaches GitHub (a test that needs gh uses a fake), so every
# lane runs with an empty gh config and a placeholder token: gh takes GH_TOKEN
# before its config and the system keyring, and GitHub refuses it, so a gh
# call that a test didn't fake fails instead of posting.
(umask 077; mkdir -p "$LOGS/gh-config")
export GH_CONFIG_DIR=$LOGS/gh-config GH_PROMPT_DISABLED=1
export GH_TOKEN=zenius-test-all-signed-out GH_ENTERPRISE_TOKEN=zenius-test-all-signed-out
unset GITHUB_TOKEN GITHUB_ENTERPRISE_TOKEN
# On Linux, where /tmp is open to every account, each suite runs with a
# temporary folder of its own (TMPDIR), which mktemp makes right in the base
# temporary folder: owner-only, kept from other accounts by /tmp's sticky
# bit, and short whatever the checkout's name, since a test's Unix socket
# path inside it must fit in 108 bytes. Its name, zt-<suite>-XXXXXX, has no
# dot: with one, a random part of only letters reads as a host and path to
# zenius feedback's cleaning (zt-sdk-unit.qtZmxi/...), which turns a
# feedback test's home folder into <link>. A passing suite's folder goes when
# the suite ends, with whatever it left there: what a test killed before its
# after hooks couldn't remove, or an install test's folders. The summary says
# how much that was, the by-design caches aside, so a leak shows. A failing
# suite's folder stays for a look (the e2e runner keeps a failed run's
# results there) until that suite's next run; $LOGS/<suite>.tmpdir names it.
# The Mac keeps its per-user temporary folder: no other account can read it,
# and it's the one Zen's content sandbox there allows.
TMPBASE=
if [[ $(uname) == Linux ]]; then
  TMPBASE=${TMPDIR:-/tmp}
  TMPBASE=${TMPBASE%/}
fi
cd "$ROOT"

serial=${ZENIUS_SERIAL:-}
max_jobs=0
if [[ -n ${ZENIUS_JOBS:-} ]]; then
  if [[ ! $ZENIUS_JOBS =~ ^[1-9][0-9]*$ ]]; then
    echo "test-all: ZENIUS_JOBS is \"$ZENIUS_JOBS\": give the most lanes to run at once, 1 or more." >&2
    exit 1
  fi
  max_jobs=$ZENIUS_JOBS
  ((max_jobs == 1)) && serial=1
fi
[[ -z $serial && $(uname) == Darwin && $max_jobs == 0 ]] && serial=1

# The suites that run as shards, <suite>:<number of shards>: on the server
# core and ux took about 890 s each as one lane, and input 630 and observe 320,
# while every other suite took under 230 s (a whole test-all on the server at
# 0.2.2). Since the longest test files were split by theme, no file takes
# more than about 140 s, and the longest shards are input's two, about 340 s
# each, as its files take about 630 s in all. Only a suite whose run.sh
# takes a shard (shard_pick, tests/lib/node-test.sh) can be split: another
# would run whole in each of its lanes, on one dev Zen.
SHARDS=${ZENIUS_SHARDS-core:4 ux:4 input:2 observe:2}
for entry in $SHARDS; do
  if [[ ! $entry =~ ^[a-z0-9_-]+:[1-9][0-9]*$ ]]; then
    echo "test-all: \"$entry\" in ZENIUS_SHARDS isn't <suite>:<number of shards>." >&2
    exit 1
  fi
  split_suite=${entry%%:*}
  if [[ ${entry#*:} != 1 ]]; then
    case $split_suite in
      # Their runners, scripts/test-smoke.sh and the SDK's own, take no shard.
      smoke | sdk-unit | sdk-it) ;;
      # A suite this checkout doesn't have runs in no lane, split or not.
      *) [[ ! -e tests/$split_suite/run.sh ]] || grep -q shard_pick "tests/$split_suite/run.sh" && continue ;;
    esac
    echo "test-all: ZENIUS_SHARDS splits $split_suite, whose runner takes no shard: only a suite whose tests/<suite>/run.sh calls shard_pick can be split." >&2
    exit 1
  fi
done
shards_of() {
  local entry
  for entry in $SHARDS; do
    if [[ ${entry%%:*} == "$1" ]]; then
      echo "${entry#*:}"
      return
    fi
  done
  echo 1
}
# A caller's shard or times file would reach every lane: test-all sets them
# for the lanes it splits, and only there.
unset ZENIUS_SHARD ZENIUS_TEST_TIMES

wanted() { ((${#ONLY[@]} == 0)) && return 0; local s; for s in "${ONLY[@]}"; do [[ $s == "$1" ]] && return 0; done; return 1; }
# A shard named, <suite>-<i>, of this suite.
shard_named() {
  local s
  for s in ${ONLY[@]+"${ONLY[@]}"}; do
    [[ $s =~ ^(.+)-[1-9][0-9]*$ && ${BASH_REMATCH[1]} == "$1" ]] && return 0
  done
  return 1
}
wanted_suite() { wanted "$1" || shard_named "$1"; }
ONLY=("$@")
now() { node -e 'console.log(Date.now())'; }
entries() { if (($1 == 1)); then echo "1 entry"; else echo "$1 entries"; fi; }

suite() {
  case $1 in
    smoke) scripts/test-smoke.sh ;;
    sdk-unit) (cd sdk && npm test --silent) ;;
    sdk-it) ZENIUS_IT_INSTANCE="sdk-it-${suffix:-main}" sdk/scripts/test-integration.sh ;;
    *) "tests/$1/run.sh" ;;
  esac
}
# Each lane's own zenius home, since no test may touch the user's config or
# files. A dev Zen keeps its socket, registry entry, state and self-check in
# the zenius home, which is ~/.zenius unless ZENIUS_HOME names another, so a
# lane without one of its own wrote into the user's. In the lane's subshell
# this makes a scratch home (tests/lib/scratch-home.sh), whose config.json
# names a working folder inside it, exports its ZENIUS_HOME, and removes it
# when the subshell ends, whatever the verdict. It sits right in the base
# temporary folder (/tmp on the Mac), not in the lane's own, so the sockets
# in it stay short: zhome/selfcheck/<instance>.sock must fit in 108 bytes
# (104 on macOS). HOME stays the account's own: zen-dev.sh finds Zen, node
# and the dev profiles through it, and the suites that need a scratch HOME
# make one. A caller's ZENIUS_WORKING_DIR, ZENIUS_DEV_WORKING_DIR,
# ZENIUS_SOCKET and ZENIUS_INSTANCE could name the user's working folder or
# Zen, so they go: a suite that wants a working folder for its dev Zen names
# one itself, and zen-dev.sh otherwise gives each its own. zen-dev.sh
# refuses to start a dev Zen in the account's own zenius home, so a suite
# run alone gets one from its run.sh instead.
lane_home() {
  # shellcheck source=../tests/lib/scratch-home.sh
  . "$ROOT/tests/lib/scratch-home.sh" || return 1
  SCRATCH_ROOT=
  trap '[[ -z $SCRATCH_ROOT ]] || rm -rf -- "$SCRATCH_ROOT"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  if ! scratch_home h "${TMPBASE:-/tmp}"; then
    echo "test-all: no zenius home of its own for this suite in ${TMPBASE:-/tmp}"
    return 1
  fi
  export ZENIUS_HOME=$SCRATCH_ZHOME
  unset ZENIUS_WORKING_DIR ZENIUS_DEV_WORKING_DIR ZENIUS_SOCKET ZENIUS_INSTANCE
}

# Runs one suite and leaves "PASS|FAIL <ms> <entries left in its temporary
# folder>" in its .result file.
lane() {
  local t0 tmp= kept entry verdict=FAIL left=0 base=$1 shard= n; local -a leftovers=(); t0=$(now)
  # A shard's lane, <suite>-<i>: the suite's runner, given ZENIUS_SHARD=i/n.
  if [[ $1 =~ ^(.+)-([1-9][0-9]*)$ ]]; then
    n=$(shards_of "${BASH_REMATCH[1]}")
    if ((n > 1)); then
      base=${BASH_REMATCH[1]}
      shard=${BASH_REMATCH[2]}/$n
    fi
  fi
  rm -f -- "$LOGS/$1.times"
  if [[ -n $TMPBASE ]]; then
    # The folder a failing run of this suite kept: removed only if its path
    # is exactly one that mktemp makes for this suite (no "..", nothing
    # after it), and it's a folder of this account's, not a link.
    if [[ -f $LOGS/$1.tmpdir ]]; then
      kept=$(<"$LOGS/$1.tmpdir")
      if [[ $kept =~ ^"$TMPBASE/zt-$1-"[A-Za-z0-9]{6}$ && -d $kept && ! -L $kept && -O $kept ]]; then rm -rf -- "$kept"; fi
      rm -f -- "$LOGS/$1.tmpdir"
    fi
    if ! tmp=$(mktemp -d "$TMPBASE/zt-$1-XXXXXX" 2>"$LOGS/$1.log"); then echo "FAIL 0 0" >"$LOGS/$1.result"; return; fi
    echo "$tmp" >"$LOGS/$1.tmpdir"
  fi
  # A subshell, so that a serial run's next suite doesn't inherit the folder
  # or the zenius home (lane_home), which goes when the subshell ends.
  if (
    if [[ -n $tmp ]]; then export TMPDIR=$tmp; fi
    if [[ -n $shard ]]; then export ZENIUS_SHARD=$shard; fi
    # The split suites' runners write each file's time there, for
    # scripts/lib/test-times.mjs (tests/lib/node-test.sh, node_test_reporters).
    if (($(shards_of "$base") > 1)); then export ZENIUS_TEST_TIMES=$LOGS/$1.times; fi
    lane_home || exit 1
    suite "$base"
  ) >"$LOGS/$1.log" 2>&1; then verdict=PASS; fi
  if [[ -n $tmp ]]; then
    # The CLI's compile cache (Node's own folder, from a CLI before 0.1.4),
    # the sandboxed CLI's own folder, and a dev Zen's working folders are
    # made there by design. Anything else is a suite's leftover.
    while IFS= read -r entry; do
      case $entry in zenius-compile-cache-* | node-compile-cache | zenius-sandbox-* | zenius-dev-*) ;; *) leftovers+=("$entry") ;; esac
    done < <(ls -A "$tmp" 2>/dev/null)
    left=${#leftovers[@]}
    if ((left)); then
      { echo "test-all: the suite left $(entries "$left") in its temporary folder:"; printf '  %s\n' "${leftovers[@]:0:20}"; } >>"$LOGS/$1.log"
    fi
    if [[ $verdict == PASS ]]; then rm -rf -- "$tmp" && rm -f -- "$LOGS/$1.tmpdir"; fi
  fi
  echo "$verdict $(($(now) - t0)) $left" >"$LOGS/$1.result"
}

names=()
wanted_suite smoke && names+=(smoke)
for dir in tests/*/; do
  area=$(basename "$dir")
  # live runs agents against public sites (the eval harness's live rounds):
  # never here. mac holds every area's Mac-only tests (tests/mac/README.md),
  # run on the Mac against a checkout with the agent's sidebar: not here either.
  case $area in fixtures | golden | bench | live | mac) continue ;; esac
  [[ -x $dir/run.sh ]] && wanted_suite "$area" && names+=("$area")
done
sdk=()
failed=()
if [[ -d sdk/node_modules/esbuild ]]; then
  wanted sdk-unit && sdk+=(sdk-unit)
  wanted sdk-it && sdk+=(sdk-it)
elif [[ ${ZENIUS_SKIP_SDK:-} == 1 ]]; then
  wanted sdk-unit && echo "SKIP sdk-unit: ZENIUS_SKIP_SDK=1"
  wanted sdk-it && echo "SKIP sdk-it: ZENIUS_SKIP_SDK=1"
elif wanted sdk-unit || wanted sdk-it; then
  # The SDK's contract suite is the API-level check of every runtime method,
  # so a merge check without it isn't one.
  echo "FAIL sdk: no sdk/node_modules. Run 'npm ci' in sdk/ once (36 MB), or set ZENIUS_SKIP_SDK=1 for a partial run that isn't a merge check."
  failed+=(sdk)
fi

# The lanes, in the summary's order: each suite whole, or as its shards when
# it has more than one and lanes run in parallel, or a shard of it is named.
lanes=()
for name in ${names[@]+"${names[@]}"}; do
  n=$(shards_of "$name")
  if ((n > 1)) && { [[ -z $serial ]] || shard_named "$name"; }; then
    for ((i = 1; i <= n; i++)); do
      if wanted "$name" || wanted "$name-$i"; then lanes+=("$name-$i"); fi
    done
  else
    lanes+=("$name")
  fi
done
# Every name given must be a suite or one of its lanes: a shard that doesn't
# exist (ux-4 of 3) would otherwise run nothing and pass.
for s in ${ONLY[@]+"${ONLY[@]}"}; do
  case " ${names[*]-} ${lanes[*]-} sdk-unit sdk-it " in
    *" $s "*) ;;
    *)
      echo "test-all: no suite or shard named $s here (suites: smoke, the folders in tests/ with a run.sh, sdk-unit, sdk-it; shards: $SHARDS)." >&2
      exit 1
      ;;
  esac
done

# A suite whose last run failed keeps that run's log as <suite>.log.failed:
# the rerun that shows a failure was a flake would otherwise write over the
# only log of it, which the suite's owner needs. One per suite, the latest,
# with the failed run's time as its own (ls -l shows it). Its name doesn't
# end in .log, so a check over the folder's *.log reads this run's logs only.
rotated=" "
# A whole run starts the times afresh: scripts/lib/test-times.mjs folds every
# .times file in the folder, and one an earlier run left, such as a serial
# run's core.times beside core-1.times, would bring its old times back.
if ((${#ONLY[@]} == 0)); then rm -f -- "$LOGS"/*.times; fi
for name in ${lanes[@]+"${lanes[@]}"} ${sdk[@]+"${sdk[@]}"}; do
  if [[ -f $LOGS/$name.result && -f $LOGS/$name.log && $(<"$LOGS/$name.result") == FAIL* ]]; then
    mv -f -- "$LOGS/$name.log" "$LOGS/$name.log.failed" && rotated+="$name "
  fi
  rm -f "$LOGS/$name.result"
done
t0=$(now)
if [[ -n $serial ]]; then
  for name in ${lanes[@]+"${lanes[@]}"} ${sdk[@]+"${sdk[@]}"}; do lane "$name"; done
else
  # sdk-unit and sdk-it both rebuild sdk/dist, so they share one lane, which
  # the order names sdk-unit+sdk-it. The longest lanes start first
  # (tests/lib/shard.mjs --order), which matters with ZENIUS_JOBS.
  queue=(${lanes[@]+"${lanes[@]}"})
  if ((${#sdk[@]})); then queue+=("$(IFS=+; echo "${sdk[*]}")"); fi
  ordered=$(node tests/lib/shard.mjs --order ${queue[@]+"${queue[@]}"} 2>/dev/null) && [[ -n $ordered ]] && queue=($ordered)
  for name in ${queue[@]+"${queue[@]}"}; do
    if ((max_jobs > 0)); then
      while (($(jobs -pr | wc -l) >= max_jobs)); do sleep 1; done
    fi
    if [[ $name == *+* ]]; then
      (for part in ${name//+/ }; do lane "$part"; done) &
    else
      lane "$name" &
    fi
  done
  wait
fi

for name in ${lanes[@]+"${lanes[@]}"} ${sdk[@]+"${sdk[@]}"}; do
  verdict=FAIL ms='?' left=0 earlier=
  read -r verdict ms left 2>/dev/null <"$LOGS/$name.result"
  [[ $rotated == *" $name "* ]] && earlier="; its failed run before this one is in $LOGS/$name.log.failed"
  if [[ $verdict == PASS ]]; then
    note=
    ((${left:-0} > 0)) && note="; it left $(entries "$left") in its temporary folder, listed at the end of its log"
    echo "PASS $name ($ms ms$note$earlier)"
  else
    note= kept=
    [[ -n $TMPBASE && -f $LOGS/$name.tmpdir ]] && kept=$(<"$LOGS/$name.tmpdir")
    [[ -n $kept && -d $kept ]] && note="; its temporary folder stays at $kept"
    echo "FAIL $name, log $LOGS/$name.log$note$earlier:"
    # Every test its log names as failed, then the log's last lines: a
    # second failure in a suite mustn't hide behind the one its tail shows,
    # such as a known flake's (scripts/lib/test-all-failures.mjs).
    list=$(node "$ROOT/scripts/lib/test-all-failures.mjs" "$LOGS/$name.log" 2>/dev/null)
    if [[ -n $list ]]; then
      printf '%s\n' "$list" | sed 's/^/    /'
      echo "    The log ends:"
    fi
    tail -20 "$LOGS/$name.log" | sed 's/^/    /'
    failed+=("$name")
  fi
done
mode=$([[ -n $serial ]] && echo serial || echo parallel)
[[ -z $serial ]] && ((max_jobs > 1)) && mode="$mode, at most $max_jobs at once"
if ((${#failed[@]})); then
  echo "test-all: ${#failed[@]} failed: ${failed[*]} ($mode, $(( ($(now) - t0) / 1000 )) s)"
  exit 1
fi
echo "test-all: ok ($mode, $(( ($(now) - t0) / 1000 )) s)"
