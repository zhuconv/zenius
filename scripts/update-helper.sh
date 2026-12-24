#!/bin/bash
# Installs a release of zen(ius) once Zen has quit: zenius's own update. The
# release's package brings this script, and the zenius that's installed starts
# it at Zen's quit (runtime/JS/zenius/modules/updaterun.sys.mjs), in a folder
# of its own for this install, ~/.zenius/update/run-<id>/, with a job.
#
#   update-helper.sh <job>
#       installs the job's release, or leaves everything as it was. Zen opens
#       again only when the quit was the user's click on Quit and update
#       (reopen=yes), but then whatever came of it.
#   update-helper.sh <job> finish <process id>
#   update-helper.sh <job> restore <process id>
#       for an install that was cut off once it had changed something: goes on
#       with it, or puts the old release back, with what's on disk and no
#       network. It waits for the Zen with this id to end, and opens Zen again.
#
# zenius 0.3.1 starts each later release's script with finish <process id> or
# restore <process id> to go on with its install, so these two stay as they are.
#
# All that can fail comes first, in this folder, while nothing else changes:
# the release's installer checks everything and gets the sidebar's agents
# (install.sh --prepare), and what an install replaces is copied (undo/, which
# has that name once it's whole). Then it installs from here, without network
# (install.sh --prepared). If that fails, the copies go back, and the old
# release's own installers put it in Zen's profile again.
#
# What it writes here is read by the zenius that runs next, the old one if this
# failed. So these keep their form in every later release. Each has a line
# name=value for each thing it says, and end=yes for its last:
# - journal, from this script's first moment on. pid and boot say which process
#   it is, as the installer's lock does, and step says how far it is. Once the
#   install is over it also has what the result will say, and nothing else here
#   is needed any more.
# - result, last of all. outcome is installed, unchanged, or restored: the old
#   release is back. But for installed, fault is release when the release itself
#   is why, or else outside. reason is one of these words, and later releases
#   may have others:
#     outside: zen-open     a Zen had the profile open again
#              zen-running  the Zen that quit hadn't ended after 3 minutes
#              busy         another install was under way
#              unfinished   an earlier update was cut off, and isn't settled yet
#              network      npm couldn't reach its registry
#              slow         the preparation took too long
#              node         the Node.js on record is gone, or its npm
#              old-release  zenius's home doesn't hold the old release, to go back to
#              put-back     the user had the old release put back. In a journal
#                           without an outcome, that failed
#              stopped      this script was told to end, as at a logout. Only a
#                           journal says so, as below
#     release: files        its files on disk aren't the ones that were checked
#              prepare      its preparation failed
#              install      its install failed
#              broke        this script ended by a fault of its own. Only its
#                           journal says so, with an outcome when nothing had
#                           changed yet, and else as below
#     with installed:
#              app-files    Zen's app lacks fx-autoconfig's two files (exit 3)
#              already      it, or a newer one, was installed by then
#              by-hand      an install by hand followed (its install.sh says so)
# log is for people: what this and the installers printed.
#
# This folder never gets another file or folder than those that IN_RUN in
# updaterun.sys.mjs names, in a later release either: the zenius that runs next
# may be older than this script, and it leaves a folder whole that has anything
# else in it.
#
# An install that was cut off isn't over when finish or restore comes to nothing.
# Neither is one that failed, when the old release can't be put back. This script
# says why then: its journal has a fault and a reason, in the words above, and no
# outcome. In every later release too, since zenius goes by that:
# - after zen-open, zen-running, busy or stopped, all outside, another try can
#   help: it says why, and offers finish and restore again;
# - after any other reason it gives the command to install by hand;
# - without one, this script was cut off itself. When boot says that the computer
#   has started since, as after a power cut, zenius offers the two again. If not,
#   it gives the command: something may end this script each time.
# So a script that breaks has to say so (over). Without a word it would count as
# cut off after each start of the computer, and the user would be offered what
# can't work.

# The job this takes (updateready.sys.mjs). It goes up when a job has to say
# more, and when a release needs a newer Node.js than 22.3: the zenius that's
# installed offers another job's release by its command alone.
JOB_FORMAT=1

# The Zen that quit gets this long to end, in seconds, and one that the user
# only quit this long to be opened again first.
ZEN_S=180 AGAIN_S=10
# The preparation's: after a click the user waits, with Zen closed.
CLICK_S=180 QUIET_S=600
# A click's script waits this long for another install to be over: longer than
# another script of an update takes.
BUSY_S=900

# The code of an npm error when the network is why, or the registry's own
# trouble: npm's (lib/utils/error-message.js), its agent's, the system's, and
# those of a certificate, as behind a hotel's sign-in page.
NETWORK='^npm (ERR!|error) code (ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|ERR_SOCKET_TIMEOUT|EAI_FAIL|ECONNECTIONTIMEOUT|EIDLETIMEOUT|ERESPONSETIMEOUT|ETRANSFERTIMEOUT|EAI_AGAIN|ECONNABORTED|ENETDOWN|ENETUNREACH|EHOSTDOWN|EHOSTUNREACH|E429|E5[0-9][0-9]|[A-Z_]*CERT[A-Z_]*|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$'

# What Gecko adds to the environment of a Zen that runs, for itself.
GECKO='MOZ_APP_SILENT_START MOZ_ASSUME_USER_NS MOZ_LAUNCHED_CHILD NO_AT_BRIDGE SELECTABLE_PROFILE_RESET_PATH SELECTABLE_PROFILE_RESET_STORE_ID XRE_BINARY_PATH XRE_PROFILE_LOCAL_PATH XRE_PROFILE_PATH XRE_RESTARTED_BY_PROFILE_MANAGER XRE_START_OFFLINE XUL_APP_FILE __GL_ALLOW_FXAA_USAGE mesa_glthread'

set -u

say() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }

# As in scripts/release-install.sh, word for word, up to is_half_done. That one
# says how the lock works.
OWNER='^[1-9][0-9]* [^[:space:]]+$'
boot_mark() { cat /proc/sys/kernel/random/boot_id 2>/dev/null || /usr/sbin/sysctl -n kern.bootsessionuuid 2>/dev/null || echo unknown; }
# Whether the process that "$1" names, as the lock does, is still there. One of
# another start of the computer isn't, whatever has its id by now. Where a mark
# can't be read, nothing tells the two apart, and the id alone says.
runs_still() {
  local mark
  mark=$(boot_mark)
  [[ ${1#* } == "$mark" || ${1#* } == unknown || $mark == unknown ]] || return 1
  case $(ps -o stat= -p "${1%% *}" 2>/dev/null) in
    *Z*) return 1 ;;
    '') kill -0 "${1%% *}" 2>/dev/null ;;
  esac
}
# Takes the lock for this process. Fails while another process has it: $holder
# then says which, or nothing when the lock can't be made. $lock is what this
# process's own says, from before it's there: free_lock takes no other. A folder
# at the lock's name is no lock, and ln would make one inside it.
take_lock() {
  local tries over=''
  lock="$$ $(boot_mark)"
  for ((tries = 0; tries < 5; tries++)); do
    if [[ ! -d $LOCK ]] && ln -s "$lock" "$LOCK" 2>/dev/null; then
      # Two runs may find the same old lock, and the second then removes the
      # first one's new one. So one that has replaced a lock looks again.
      if [[ -n $over ]]; then sleep 1; fi
      holder=$(readlink "$LOCK" 2>/dev/null) || holder=''
      if [[ $holder == "$lock" ]]; then return 0; fi
      return 1
    fi
    holder=$(readlink "$LOCK" 2>/dev/null) || holder=''
    if [[ $holder =~ $OWNER ]]; then
      if runs_still "$holder"; then return 1; fi
      over=1
      if [[ $(readlink "$LOCK" 2>/dev/null) == "$holder" ]]; then rm -f "${LOCK:?}"; fi
    fi
  done
  holder=''
  return 1
}
free_lock() { if [[ -n $lock && $(readlink "$LOCK" 2>/dev/null) == "$lock" ]]; then rm -f "${LOCK:?}"; fi; }

# What an update has on record in its folder, ~/.zenius/update/run-<id>/: its
# job, started, its journal and its result. Such a record is whole when each of
# its lines is name=value, no name comes twice, and the last one is end=yes. This
# prints what the record $1 says for each name after it, one a line. It fails
# when $1 isn't a whole one, or has no such name.
says() {
  local file=$1
  shift
  [[ -f $file && ! -L $file && $(tail -c 8 "$file" 2>/dev/null | tr -d '\0') == end=yes ]] || return 1
  LC_ALL=C awk -v names="$*" '
    { at = index($0, "="); name = substr($0, 1, at - 1) }
    name !~ /^[a-z0-9_]+$/ || (name in values) { odd = 1 }
    { values[name] = substr($0, at + 1); last = $0 }
    END {
      count = split(names, wanted, " ")
      for (i = 1; i <= count; i++) if (!(wanted[i] in values)) odd = 1
      if (odd || last != "end=yes") exit 1
      for (i = 1; i <= count; i++) print values[wanted[i]]
    }' "$file"
}
# Whether the records of the update in the folder $1 say how it ended, in words
# known here: its result, or its journal before that.
is_over() {
  local its record
  its=$(says "$1/job" format run version) && [[ $its == *$'\n'"${1##*/}"$'\n'* ]] || return 1
  for record in "$1/result" "$1/journal"; do
    [[ $(says "$record" format run version) == "$its" ]] || continue
    case $(says "$record" outcome) in
      installed) return 0 ;;
      restored | unchanged) case $(says "$record" fault) in release | outside) return 0 ;; esac ;;
    esac
  done
  return 1
}
# Whether it may have changed something: its copies of what it replaces have
# their name, or its installer has begun.
is_half_done() { [[ -e $1/undo || -L $1/undo || -e $1/prepared/begun || -L $1/prepared/begun ]]; }

# Writes the record $1, with these lines, whole or not at all.
record() {
  local file=$1
  shift
  printf '%s\n' "$@" end=yes >"$file.new" && mv -f "$file.new" "$file"
}
write_journal() {
  record "$folder/journal" "format=$JOB_FORMAT" "run=$run" "version=$version" "pid=$$" "boot=$boot" "step=$step" \
    ${outcome:+"outcome=$outcome"} ${fault:+"fault=$fault"} ${reason:+"reason=$reason"}
}
# Notes in the journal where the install is.
note() {
  step=$1
  say "$step${reason:+ ($reason)}"
  write_journal
}
# Notes there why this came to nothing, for an install that isn't over: whose
# fault that was, and the reason. It has no outcome, so nobody takes it for one
# that has ended.
tell_why() {
  fault=$1 reason=$2
  write_journal
}
# The install is over, and this is what came of it: its outcome, whose fault,
# and why. That's in the journal, and on disk, before the copies go. A cut from
# then on leaves an install that's over, never half of a copy to go back to.
settle() {
  outcome=$1 fault=${2:-} reason=${3:-}
  # On a full disk, there's room once the preparation is gone.
  note "$outcome" || { rm -rf "${folder:?}/prepared"; note "$outcome"; } || exit 1
  sync
  rm -rf "${folder:?}/prepared" "${folder:?}/undo.new" "${folder:?}/undo" "${launcher:?}.new.$run"
  record "$folder/result" "format=$JOB_FORMAT" "run=$run" "version=$version" "outcome=$outcome" ${fault:+"fault=$fault"} ${reason:+"reason=$reason"}
  exit 0
}
# The same for one that has failed before it changed anything. A Zen that has
# the profile by now can be why, whatever it looks like: the installer refuses then.
give_up() {
  if zen_open; then set -- outside zen-open; fi
  settle unchanged "$@"
}

# Waits for the end of the Zen that quit. Fails when that takes too long.
zen_ended() {
  local i
  waited=yes
  for ((i = 0; i < ZEN_S * 5; i++)); do
    if ! runs_still "$pid $boot"; then return 0; fi
    sleep 0.2
  done
  return 1
}
# Whether a Zen has the profile open, as scripts/install.sh finds it
# (profile_owner, which says why it asks ps first and kill -0 last).
zen_open() {
  local id=''
  if [[ -L $profile/lock ]]; then
    id=$(readlink "$profile/lock" | sed -n 's/.*:+\{0,1\}\([0-9][0-9]*\)$/\1/p')
    if [[ -n $id && $(ps -o stat= -p "$id" 2>/dev/null) != *Z* ]] && kill -0 "$id" 2>/dev/null; then return 0; fi
  fi
  [[ $system == Darwin && -e $profile/.parentlock && -n $(lsof -t -- "$profile/.parentlock" 2>/dev/null) ]]
}
# Opens Zen as it was, unless one has the profile by now: with this profile by
# name where Zen wouldn't open it by itself, and without what Gecko had put in
# its environment.
open_zen() {
  local i
  if zen_open; then return 0; fi
  say "opening Zen again"
  if [[ -n $app ]]; then
    # -n: with another profile's Zen open, a plain open only shows that one.
    if [[ $default_profile == yes ]]; then open -n "$app"; else open -n "$app" --args -foreground --profile "$profile"; fi
  else
    (
      trap - TERM INT
      umask "$mask"
      PATH=$zen_path
      # shellcheck disable=SC2086
      unset $GECKO
      if [[ $default_profile == yes ]]; then exec "$bin"; else exec "$bin" --profile "$profile"; fi
    ) </dev/null >/dev/null 2>&1 &
  fi
  # Another click's script may wait for the lock, and would open a second one.
  for ((i = 0; i < 40; i++)); do
    if zen_open; then return 0; fi
    sleep 0.25
  done
}

# Runs a program as the user would by hand, with what the last install recorded.
by_hand() (
  umask "$mask"
  unset ZEN_APP ZEN_BIN ZENIUS_BIN_DIR ZENIUS_CLI_DIR ZENIUS_SKILL_DIRS
  if [[ -n $app ]]; then export ZEN_APP="$app"; else export ZEN_BIN="$bin"; fi
  if [[ -n $bin_dir ]]; then export ZENIUS_BIN_DIR="$bin_dir"; fi
  if [[ -n $cli_dir ]]; then export ZENIUS_CLI_DIR="$cli_dir"; fi
  if [[ -n $skill_dirs ]]; then export ZENIUS_SKILL_DIRS="$skill_dirs"; fi
  export PATH="$node:$PATH" ZENIUS_HOME="$home" ZENIUS_RELEASE_URL="$package" ZENIUS_INSTALL_LOCK="$lock" ZENIUS_UPDATE_RUN="$run"
  exec "$@"
)
has_node() { [[ -x $node/node && -n $(PATH="$node:$PATH" command -v npm) ]]; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi 2>/dev/null | cut -d' ' -f1; }
has_files() { [[ $(sha256 "$installer") == "$installer_sha256" && $(sha256 "$package") == "$package_sha256" ]]; }

# Ends the process $1 and all that it has started, each by its own id. They're
# stopped first, so that none of them starts another one meanwhile. macOS has no
# timeout command, and an installer that's ended alone leaves its npm at work.
end_all() {
  local ids='' more id i
  for ((i = 0; i < 20; i++)); do
    more=''
    for id in $(ps ax -o pid= -o ppid= | awk -v top="$1" '
      { parent[$1] = $2 }
      END { for (id in parent) { for (up = id; up in parent && up != top && up > 1; up = parent[up]); if (up == top && id > 1) print id } }'); do
      case " $ids " in *" $id "*) ;; *) more="$more $id" ;; esac
    done
    [[ -n $more ]] || break
    for id in $more; do kill -STOP "$id" 2>/dev/null; done
    ids="$ids$more"
  done
  for id in $ids; do kill -KILL "$id" 2>/dev/null; done
}
# The first part, in the background, with a look every 2 seconds whether a Zen
# has the profile: nothing can be installed then. Otherwise $why says why it failed.
prepare() {
  local out=$folder/prepare.out limit=$QUIET_S i status=0
  if [[ $reopen == yes ]]; then limit=$CLICK_S; fi
  why='release prepare'
  by_hand /bin/bash "$installer" --prepare "$folder/prepared" --profile "$profile" >"$out" 2>&1 &
  child=$!
  for ((i = 1; ; i++)); do
    sleep 0.5
    if ! runs_still "$child $boot"; then break; fi
    if ((i % 4 == 0)) && zen_open; then why='outside zen-open'; end_all "$child"; break; fi
    if ((i >= limit * 2)); then why='outside slow'; end_all "$child"; break; fi
  done
  wait "$child" 2>/dev/null || status=$?
  child=''
  cat "$out"
  if ((status)) && [[ $why == 'release prepare' ]]; then
    if grep -Eq "$NETWORK" "$out"; then why='outside network'; elif ! has_node; then why='outside node'; fi
  fi
  rm -f "${out:?}"
  return "$status"
}

# Copies of all that an install replaces, beside those of the profile that
# scripts/install.sh keeps itself. With their times: install-cli.sh takes a
# bundle that's older than its sources for an outdated one.
keep_old() {
  local undo=$folder/undo.new
  mkdir "$undo" &&
    cp -Rp "$home/release" "$undo/release" &&
    if [[ -d $home/agents ]]; then cp -Rp "$home/agents" "$undo/agents"; fi &&
    if [[ -d $cli ]]; then cp -Rp "$cli" "$undo/cli"; fi &&
    if [[ -e $launcher || -L $launcher ]]; then cp -Rp "$launcher" "$undo/launcher"; fi &&
    if [[ -f $in_profile ]]; then cp -p "$in_profile" "$undo/in-profile.json"; fi &&
    if [[ -f $in_home ]]; then cp -p "$in_home" "$undo/in-home.json"; fi &&
    mv "$undo" "$folder/undo"
}
# Puts a copy of $2 in the place of $1, by way of names that end in $3. After a
# cut it's done again from the start. Half a copy, as on a full disk, goes.
put() {
  rm -rf "${1:?}.new$3"
  cp -Rp "$2" "$1.new$3" || { rm -rf "${1:?}.new$3"; return 1; }
  if [[ -e $1 || -L $1 ]]; then
    rm -rf "${1:?}.old$3"
    mv "$1" "$1.old$3" || return 1
  fi
  mv "$1.new$3" "$1" || return 1
  rm -rf "${1:?}.old$3"
}
put_back() {
  local dir dirs=() links=()
  trap '' TERM INT
  # The new release's copies that aren't in their place yet may have filled the
  # disk, and the old one's need room.
  rm -rf "${home:?}/release.new" "${home:?}/agents.new"
  note restoring
  [[ -d $folder/undo/release ]] && put "$home/release" "$folder/undo/release" '' || return 1
  if [[ -d $folder/undo/agents ]]; then
    put "$home/agents" "$folder/undo/agents" '' || return 1
  else
    rm -rf "${home:?}/agents" "${home:?}/agents.old"
  fi
  # With both of its records as they were, install.sh changed nothing, and a Zen
  # that's open by now is no hindrance. The one in zenius's home is its last write.
  if ! cmp -s "$folder/undo/in-profile.json" "$in_profile" || ! cmp -s "$folder/undo/in-home.json" "$in_home"; then
    by_hand "$home/release/scripts/install.sh" --loader --profile "$profile" || return 1
  fi
  # As scripts/release-install.sh does, which isn't in a release's package:
  # install-cli.sh fails where the skill was put another way.
  if [[ -n $skill_dirs ]]; then
    set -f
    # shellcheck disable=SC2206
    dirs=($skill_dirs)
    set +f
  else
    dirs=("$HOME/.claude/skills" "$HOME/.agents/skills")
  fi
  for dir in ${dirs[@]+"${dirs[@]}"}; do
    if [[ -L $dir/zenius ]]; then
      case $(readlink "$dir/zenius") in */skill/zenius | */sdk/bin/zenius) links+=(--skill-dir "$dir") ;; esac
    elif [[ ! -e $dir/zenius ]]; then
      links+=(--skill-dir "$dir")
    fi
  done
  by_hand "$home/release/scripts/install-cli.sh" ${links[@]+"${links[@]}"} ||
    say "the old release's install-cli.sh failed (above). Its command goes back as it was all the same"
  # That one keeps the new release's site learnings, as an install does. The copy is the command as it was.
  if [[ -d $folder/undo/cli ]]; then put "$cli" "$folder/undo/cli" ".$$" || return 1; fi
  # In one move, since an install that finds no command there makes a plain link:
  # after a cut, the agents' scripts would run without the user's sandbox. What
  # a cut leaves beside it goes once this is over (settle).
  if [[ -e $folder/undo/launcher || -L $folder/undo/launcher ]]; then
    rm -f "${launcher:?}.new.$run" && cp -Rp "$folder/undo/launcher" "$launcher.new.$run" && mv -f "$launcher.new.$run" "$launcher" || return 1
  fi
}
# Puts the old release back, and that's what this comes to: with this fault and
# reason, as settle has them. If that can't be done now, the records stay for the
# zenius that runs next, and the journal says why it had to be. A Zen that has the
# profile by then can be why that failed: scripts/install.sh refuses.
go_back() {
  put_back && settle restored "$@"
  if zen_open; then set -- outside zen-open; fi
  say "the old release can't be put back now ($2)"
  tell_why "$@"
  exit 1
}

# Whether the version $1 is the job's, or a newer one.
is_in() {
  [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $(printf '%s\n' "$1" "$version" | sort -t . -k 1,1n -k 2,2n -k 3,3n | head -n 1) == "$version" ]]
}
# Whether an earlier update may have changed something, and hasn't come to its
# end: it was cut off, or it waits for the lock to go on.
is_other_half_done() {
  local run
  for run in "$home"/update/run-*; do
    if [[ ${run##*/} =~ ^run-[0-9a-f]{8}$ && -d $run && ! -L $run && $run != "$folder" ]] && is_half_done "$run" && ! is_over "$run"; then return 0; fi
  done
  return 1
}

# The second part: from here on something changes.
install() {
  local status=0 why='release install' before=$changed
  # At a logout each of the user's programs is told to end. This one has little
  # left to do, and would leave it half done.
  trap '' TERM INT
  changed=yes
  if ! note installing; then
    changed=$before
    # One that was cut off before stays as it was, with its copies.
    if [[ $before == yes ]]; then leave release prepare; fi
    give_up release prepare
  fi
  # A power cut after the first change must not take that line, or a copy.
  sync
  by_hand /bin/bash "$installer" --prepared "$folder/prepared" --profile "$profile" || status=$?
  case $status in
    0) settle installed ;;
    3) settle installed '' app-files ;;
  esac
  say "the installer ended with $status"
  if zen_open; then why='outside zen-open'; elif ! has_node; then why='outside node'; fi
  if [[ $before == no && -d $folder/prepared && ! -e $folder/prepared/begun ]]; then
    changed=no
    # shellcheck disable=SC2086
    settle unchanged $why
  fi
  # shellcheck disable=SC2086
  go_back $why
}

# Whatever this comes to, Zen opens again after a click: it runs without zenius too.
# With neither an outcome nor a reason, this script broke, as on a name that isn't
# set: a kill or a power cut doesn't come by here. It says so in a shell of its
# own: where it broke in writing its journal, it does so again.
over() {
  trap - EXIT
  if [[ -z $outcome$reason ]]; then
    (
      if [[ $changed == no ]]; then outcome=unchanged; fi
      tell_why release broke
    )
  fi
  if [[ $reopen == yes ]]; then
    if [[ -z $waited ]]; then zen_ended; fi
    open_zen
  fi
  free_lock
}
# Told to end, as at a logout: this script hasn't changed anything yet.
stop() {
  trap - EXIT
  say "told to end"
  if [[ -n $child ]]; then end_all "$child"; fi
  if [[ $changed == yes ]]; then tell_why outside stopped; fi
  free_lock
  exit 1
}

main() {
  local job=$1 mode=${2:-install} line whole='' tries=0 old runs
  folder=${job%/job}
  # What this writes is for the user alone. The rest gets the mask that Zen had.
  mask=$(umask)
  umask 077
  cd / || exit 1
  # Zen's own PATH may be without these, where macOS has lsof.
  zen_path=$PATH
  PATH=$PATH:/usr/sbin:/sbin
  system=$(uname) boot=$(boot_mark)
  format='' run='' version='' reopen=no pid='' profile='' default_profile='' app='' bin='' home='' node=''
  package='' package_sha256='' installer='' installer_sha256='' bin_dir='' cli_dir='' skill_dirs=''
  changed=no step=waiting outcome='' fault='' reason='' why='' lock='' holder='' child='' waited=''
  while IFS= read -r line; do
    case ${line%%=*} in
      format | run | version | reopen | pid | profile | default_profile | app | bin | home | node | package | package_sha256 | installer | installer_sha256 | bin_dir | cli_dir | skill_dirs)
        printf -v "${line%%=*}" '%s' "${line#*=}"
        ;;
      end) whole=${line#*=} ;;
    esac
  done <"$job"
  # As ZENIUS_HOME gave it to zenius, maybe with a slash at its end.
  while [[ $home == ?*/ ]]; do home=${home%/}; done
  if [[ $whole != yes || $format != "$JOB_FORMAT" || $job != "$home/update/$run/job" ]]; then
    echo "update-helper.sh: no job of format $JOB_FORMAT in its place at $job" >&2
    exit 1
  fi
  case $mode in
    install) ;;
    finish | restore) pid=$3 reopen=yes changed=yes ;;
    *) echo "update-helper.sh: finish or restore, not $mode" >&2; exit 2 ;;
  esac
  LOCK=$home/install.lock
  cli=${cli_dir:-$home/cli} launcher=${bin_dir:-$HOME/.local/bin}/zenius
  # With a slash at its end, what's put beside it (put) would go into it.
  while [[ $cli == ?*/ ]]; do cli=${cli%/}; done
  # What scripts/install.sh wrote down of the last install.
  in_profile=$profile/chrome/JS/zenius/install.json in_home=$home/install.json

  trap over EXIT
  trap stop TERM INT
  if { : >>"$folder/log"; } 2>/dev/null; then exec >>"$folder/log" 2>&1; fi
  note waiting || exit 1
  # A power cut soon after Zen's quit would leave its records empty.
  sync

  until take_lock; do
    tries=$((tries + 1))
    # After a click there's something left to do: at least, to open Zen.
    if [[ $reopen == no || $tries -gt $((BUSY_S * 2)) || (-z $holder && $tries -gt 10) ]]; then leave outside busy; fi
    if [[ $tries == 1 && -n $holder ]]; then say "process ${holder%% *} is installing: waiting until that's done"; fi
    sleep 0.5
  done
  zen_ended || leave outside zen-running
  if [[ $reopen == no ]]; then sleep "$AGAIN_S"; fi
  if zen_open; then leave outside zen-open; fi

  case $mode in
    restore) go_back outside put-back ;;
    finish)
      if has_files; then install; fi
      go_back release files
      ;;
  esac
  if is_other_half_done; then settle unchanged outside unfinished; fi
  old=$(sed -n 's/^version=//p' "$home/release/RELEASE" 2>/dev/null)
  runs=$(sed -n 's/^  "runtimeVersion": "\(.*\)",$/\1/p' "$in_profile" 2>/dev/null)
  if is_in "$old" && is_in "$runs"; then settle installed '' already; fi
  has_files || give_up release files
  has_node || give_up outside node
  [[ $old == "$runs" && -x $home/release/scripts/install.sh && -x $home/release/scripts/install-cli.sh ]] || give_up outside old-release
  note preparing || give_up release prepare
  # shellcheck disable=SC2086
  prepare || give_up $why
  note copying && keep_old || give_up release prepare
  if zen_open; then settle unchanged outside zen-open; fi
  install
}
# Ends without having done anything. An install that was cut off before isn't
# over by that: its journal says why, and all else stays as it is.
leave() {
  if [[ $changed == no ]]; then settle unchanged "$@"; fi
  say "nothing done ($2)"
  tell_why "$@"
  exit 1
}

# All of it is read by now: zenius may remove this file once there's a result.
main "$@"; exit
