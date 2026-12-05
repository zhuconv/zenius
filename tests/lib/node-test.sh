# Helpers for the suite runners' `node --test`, which source this file: its
# flags (node_test_flags), its reporters (node_test_reporters) and
# test-all's shards (shard_pick, shard_first).
#
# node_test_flags: flags from a runner's own arguments. Use it unquoted, as
# `node --test $(node_test_flags "$@") ...`: it prints nothing or one word.
#
# A run that filters tests (--test-name-pattern, --test-skip-pattern,
# --test-only) gets --test-force-exit. When a filter selects none of a file's
# tests, Node (24.22.2) still starts the file's before hooks, but runs its
# after hooks without waiting for them. A before that connects to Zen or
# starts a server then finishes after every after hook, nothing closes what
# it opened, and the file never ends. --test-force-exit ends each file once
# its tests and hooks are done. A full run, test-all's included, gets
# nothing, so a file that leaves something open still hangs there, where a
# leak gets noticed.
node_test_flags() {
  local a
  for a in "$@"; do
    case $a in
      --test-name-pattern* | --test-skip-pattern* | --test-only)
        printf '%s\n' --test-force-exit
        return 0
        ;;
    esac
  done
  return 0
}

# The reporters for a suite's node --test, in the array REPORTERS: none, so
# Node's spec reporter, unless test-all asks for each file's time
# (ZENIUS_TEST_TIMES, a file in its log folder). Then the spec reporter goes
# to stdout as before, and tests/lib/file-times.mjs writes the times there.
# Use it as ${REPORTERS[@]+"${REPORTERS[@]}"}, which bash 3.2 needs for an
# empty array under set -u.
node_test_reporters() {
  REPORTERS=()
  if [[ -n ${ZENIUS_TEST_TIMES:-} ]]; then
    REPORTERS=(--test-reporter=spec --test-reporter-destination=stdout
      "--test-reporter=$ROOT/tests/lib/file-times.mjs" "--test-reporter-destination=$ZENIUS_TEST_TIMES")
  fi
}

# One shard of the suite, for test-all's parallel lanes (ZENIUS_SHARD=i/n,
# scripts/test-all.sh): keeps in the array `files` only shard i's, as
# tests/lib/shard.mjs splits them. Without ZENIUS_SHARD it keeps them all.
# A runner calls it on its own glob only: files named on its command line
# run as named, so a ZENIUS_SHARD left in a shell can't make them a shard
# that runs nothing.
# It fails on a ZENIUS_SHARD that isn't i/n, and the runner then stops
# before it starts Zen. A shard comes out empty only when there are more
# shards than files: the runner checks, since node --test given no files
# would look for tests all over the checkout. Any other empty shard fails
# here, as a split that went wrong, never as a pass.
shard_pick() {
  [[ -n ${ZENIUS_SHARD:-} ]] || return 0
  local out line all=${#files[@]}
  out=$(node "$ROOT/tests/lib/shard.mjs" "$ZENIUS_SHARD" "${files[@]}") || return 1
  files=()
  while IFS= read -r line; do
    if [[ -n $line ]]; then files+=("$line"); fi
  done <<<"$out"
  if ((${#files[@]} == 0 && all >= ${ZENIUS_SHARD#*/})); then
    echo "shard_pick: tests/lib/shard.mjs gave shard $ZENIUS_SHARD none of the $all files" >&2
    return 1
  fi
  return 0
}

# True unless this runner is a shard other than the first: a suite's
# whole-run extras (core's I4 guard, input's keyring check) run once, in
# shard 1.
shard_first() {
  [[ -z ${ZENIUS_SHARD:-} || ${ZENIUS_SHARD%%/*} == 1 ]]
}
