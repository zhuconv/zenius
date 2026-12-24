#!/usr/bin/env bash
# zen(ius)'s one-command installer, for one release. scripts/release.sh fills
# in the version, the package's URL and its SHA-256, and the release
# publishes the result as install.sh:
#
#   curl -fsSL https://github.com/zhuconv/zenius/releases/latest/download/install.sh | bash
#   ... | bash -s -- [<choices>]        the same, with choices
#   bash install.sh [--profile <dir>] [<choices>]
#                                       install zen(ius), or update it to this release
#   bash install.sh --uninstall [--profile <dir>]
#                                       take zen(ius) out again
#
# The choices, made once at the first install: an update keeps them, with no
# flag again.
#   --sandbox            the zenius command runs in a sandbox, the launcher's
#                        (install-cli.sh --sandbox); it needs Node 24 first on PATH
#   --read-dir <dir>     with --sandbox: scripts may also read <dir>, such as
#                        ~/Downloads, for uploads, and never write it
#   --working-dir <dir>  the working folder, ~/zenius-files unless this says:
#                        the agent's downloads land there, and its scripts read,
#                        write and delete files there. It goes in
#                        ~/.zenius/config.json, and changing it moves no files.
#                        Needed with a ZENIUS_HOME other than ~/.zenius that
#                        holds no config.json yet
#   --disable-ipv6       Zen makes no IPv6 lookups (scripts/install.sh
#                        --disable-ipv6, a line in the profile's user.js), for a
#                        network that has only IPv4
#
# It downloads the package, checks its SHA-256, unpacks it into
# ~/.zenius/release, and runs the package's own installers:
# - scripts/install.sh puts zen(ius) into Zen's profile (the one Zen opens,
#   or --profile), adding fx-autoconfig's loader when the profile has none.
#   It backs up each file it replaces under ~/.zenius/backups/.
# - scripts/install-cli.sh installs the zenius command in ~/.local/bin, and
#   links the zen(ius) skill where Claude Code and Codex look for skills
#   (leaving what `npx skills` put there, a copy or a link to one). A
#   sandboxed launcher there (install-cli.sh --sandbox, with its folders)
#   stays as it is, and needs its Node first on PATH: without it, this stops
#   before it changes anything.
# - Zen's sidebar gets its agents: the ACP adapters for Claude Code and Codex,
#   at the versions in runtime/agents/package-lock.json, go in
#   ~/.zenius/agents (npm ci, with no install scripts and none of the
#   adapters' optional CLI binaries: the sidebar runs the user's own CLIs),
#   and ~/.zenius/agents/node links to the node found here, which the sidebar
#   runs them with (lasting_node). The user's own config.json for the sidebar
#   (~/Library/Application Support/zenius-agent-sidebar/config.json) names the
#   agents it runs instead, so then no adapters are added; ones an earlier
#   install put there are kept up to date. New ones take the old ones' place
#   once they're complete.
# One run at a time changes a home: another one stops before it changes
# anything, and names the process that's at it (~/.zenius/install.lock).
# It never quits, starts or restarts Zen, and never changes Zen's app: when
# the app lacks fx-autoconfig's two files, it ends by printing the commands
# that copy them (exit status 3).
#
# Exit status: 0 done, 1 an error (the message says what's left; running it
# again is safe), 2 a wrong argument, 3 installed, with fx-autoconfig's two
# app files left to copy.
#
# ZENIUS_RELEASE_URL downloads the package from elsewhere, such as a file://
# URL in tests, or names the file itself by its absolute path; its SHA-256 must
# still match. ZENIUS_HOME (default ~/.zenius), ZEN_BIN (Linux) and ZEN_APP
# (macOS, default /Applications/Zen.app) are read as the installers read them.
#
# zenius installs an update by itself in two parts (scripts/update-helper.sh):
#   bash install.sh --prepare <dir> [--profile <dir>]
#       makes the folder <dir>, and does there all that can fail before an
#       install: the checks, and the sidebar's agents by npm ci. Nothing else
#       changes.
#   bash install.sh --prepared <dir> [--profile <dir>]
#       installs from that folder, without network. The folder stays as it is,
#       but for a file named begun in it, there from the first change on.

set -euo pipefail

# The whole installer is main(), run from the last line: `curl … | bash`
# runs a script while bash still reads it from the pipe, so bash must have
# read all of it before any of it runs. A download cut short then runs
# nothing, and a stop before the end leaves curl no closed pipe to write
# into. The body keeps its indentation, as it was before main() held it.
main() {

VERSION='@VERSION@'
URL=${ZENIUS_RELEASE_URL:-'@URL@'}
SHA256='@SHA256@'

ZHOME=${ZENIUS_HOME:-$HOME/.zenius}
RELEASE=$ZHOME/release
AGENTS=$ZHOME/agents
LOCK=$ZHOME/install.lock

say() { printf 'zen(ius): %s\n' "$*"; }
die() { printf 'zen(ius): %s\n' "$*" >&2; exit 1; }

# The choices go to the installers as given, and those check them. Under
# set -u, bash 3.2 (macOS's /bin/bash) treats an empty array, and an empty
# "$@", as unset, so they expand as ${a[@]+"${a[@]}"} and ${1+"$@"}.
mode=install part='' prepared='' profile='' choices=0 cli_args=() install_args=() working=''
while (($#)); do
  case $1 in
    --uninstall) mode=uninstall; shift ;;
    --profile)
      [[ $# -ge 2 && -n $2 ]] || { echo "zen(ius): --profile takes a folder" >&2; exit 2; }
      profile=$2; shift 2 ;;
    --sandbox) cli_args+=(--sandbox); choices=1; shift ;;
    --read-dir)
      [[ $# -ge 2 && -n $2 ]] || { echo "zen(ius): $1 takes a folder" >&2; exit 2; }
      cli_args+=("$1" "$2"); choices=1; shift 2 ;;
    --working-dir)
      [[ $# -ge 2 && -n $2 ]] || { echo "zen(ius): $1 takes a folder" >&2; exit 2; }
      cli_args+=("$1" "$2"); install_args+=("$1" "$2"); working=$2; choices=1; shift 2 ;;
    --output-dir)
      echo "zen(ius): --output-dir is gone: scripts write their files in the working folder, which --working-dir sets (~/zenius-files by default)" >&2
      exit 2 ;;
    --disable-ipv6) install_args+=(--disable-ipv6); choices=1; shift ;;
    --prepare | --prepared)
      [[ $# -ge 2 && $2 == /* ]] || { echo "zen(ius): $1 takes a folder's absolute path" >&2; exit 2; }
      part=${1#--} prepared=${2%/}; shift 2 ;;
    -h | --help) sed -n '2,/^$/{s/^# \{0,1\}//;p;}' "$0" 2>/dev/null || echo "See https://github.com/zhuconv/zenius"; exit 0 ;;
    *) echo "zen(ius): unknown argument: $1 (try --help)" >&2; exit 2 ;;
  esac
done

if [[ $mode == uninstall ]] && ((choices)); then
  echo "zen(ius): --sandbox, --read-dir, --working-dir and --disable-ipv6 go with an install, not --uninstall" >&2
  exit 2
fi
if [[ $mode == uninstall && -n $part ]]; then
  echo "zen(ius): --prepare and --prepared go with an install, not --uninstall" >&2
  exit 2
fi

# $1 with its existing part's links resolved, as scripts/working-folder.sh
# compares paths.
real_path() {
  local path=$1 rest=
  while [[ ! -e $path ]]; do rest=/$(basename "$path")$rest path=$(dirname "$path"); done
  echo "$(cd "$path" && pwd -P)$rest"
}

# ~/zenius-files is the default working folder only while zenius's home is
# ~/.zenius. A ZENIUS_HOME elsewhere without a config file naming one needs
# --working-dir, as both installers check; this says so before the download.
if [[ $mode == install && -z $working && -n ${ZENIUS_HOME:-} && ! -e $ZHOME/config.json ]] &&
  [[ "$(real_path "$ZENIUS_HOME")" != "$(real_path "$HOME/.zenius")" ]]; then
  echo "zen(ius): there's no default working folder: ZENIUS_HOME is $ZENIUS_HOME, not ~/.zenius, and it holds no config.json: pass --working-dir <folder>" >&2
  exit 2
fi

case $(uname) in
  Darwin | Linux) ;;
  *) die "zen(ius) runs on macOS and Linux only" ;;
esac

# The installers' own arguments for the profile, without an empty array (bash
# 3.2, macOS's, treats "${a[@]}" of an empty array as unset under set -u).
run_install_from() {
  local root=$1
  shift
  if [[ -n $profile ]]; then "$root/scripts/install.sh" "$@" --profile "$profile"; else "$root/scripts/install.sh" "$@"; fi
}
run_install() { run_install_from "$RELEASE" "$@"; }

# The lock is a link that leads nowhere and says whose it is: "<process id>
# <the mark of this start of the computer>". A link is there with what it says
# or not at all, so a run that's cut off leaves none that names nobody. It's
# free again once no process has that id, or the computer has started since.
# scripts/update-helper.sh has all this too, word for word, and so it has says,
# is_over and is_half_done below.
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

lock='' holder='' work=''
trap 'if [[ -n $work ]]; then rm -rf "${work:?}"; fi; free_lock' EXIT

busy() {
  if [[ -n $holder ]]; then
    die "another install of zen(ius) is under way (process ${holder%% *}, in $LOCK): nothing has changed. Run this again once that one is done"
  fi
  if [[ -e $LOCK || -L $LOCK ]]; then
    die "$LOCK isn't an install's, and it's where one keeps others out of its way: nothing has changed. Look at what it is, move it away, then run this again"
  fi
  die "couldn't make $LOCK, which keeps one install out of another's way: nothing has changed"
}
# Whether the update that zenius installs by itself has the lock, and this run
# is a part of that one.
has_lock() { [[ -n ${ZENIUS_INSTALL_LOCK:-} && $(readlink "$LOCK" 2>/dev/null) == "$ZENIUS_INSTALL_LOCK" ]]; }
# From here on this run may change what's installed.
begin() {
  mkdir -p "$ZHOME"
  has_lock || take_lock || busy
  # One that was cut off may have put one of these aside, and nothing in its
  # place yet.
  local folder
  for folder in "$RELEASE" "$AGENTS"; do
    if [[ ! -e $folder && -d $folder.old ]]; then mv "$folder.old" "$folder"; fi
  done
}
# Puts $2 in the place of the folder $1, whole.
swap_in() {
  rm -rf "${1:?}.old"
  if [[ -e $1 ]]; then mv "$1" "$1.old"; fi
  mv "$2" "$1"
  rm -rf "${1:?}.old"
}

# What zenius's own updates keep in ~/.zenius/update/: a folder for each
# install that was started, run-<id>/ with its job, one for each release that
# was downloaded, and a file for each click and for the last check
# (runtime/JS/zenius/modules/updaterun.sys.mjs, updateready.sys.mjs and
# updatecheck.sys.mjs).
UPDATES=$ZHOME/update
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
# What became of the update in the folder $1: the first of these that fits.
# zenius goes by the same ones, in the same order (stateOf in updaterun.sys.mjs,
# which says why), and tests/lib/update-runs.mjs has the cases of both.
#   over     its records say how it ended
#   unbegun  it never started, so it has no script
#   open     it may be at work
#   cut      it was cut off once it may have changed something
#   ended    it ended, and had changed nothing
#   unread   the same, but not all of its records can be read
state_of() {
  if is_over "$1"; then
    echo over
  elif ! is_there "$1/update-helper.sh" && ! is_half_done "$1"; then
    echo unbegun
  elif may_run "$1"; then
    echo open
  elif is_half_done "$1"; then
    echo cut
  elif has_job "$1" && ! is_there "$1/result" && { ! is_there "$1/started" || owner_in "$1" started >/dev/null; } &&
    { ! is_there "$1/journal" || { owner_in "$1" journal >/dev/null && ! says "$1/journal" outcome >/dev/null; }; }; then
    echo ended
  else
    echo unread
  fi
}
is_there() { [[ -e $1 || -L $1 ]]; }
# Whether its job is whole, and its own. One of any format will do: this may be
# a later release than the one whose zenius wrote it, or an earlier one.
has_job() {
  local boot
  boot=$(says "$1/job" boot) && [[ -n $boot && $boot != *[[:space:]]* ]] &&
    [[ -n $(says "$1/job" format) && $(says "$1/job" run) == "${1##*/}" && $(says "$1/job" version) =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
}
# The process that its record $2 names, as the lock does: the script's journal,
# or what zenius wrote down as it started that. Fails when it doesn't say.
owner_in() {
  local owner
  owner="$(says "$1/$2" pid) $(says "$1/$2" boot)"
  [[ $owner =~ $OWNER && ($2 == started || $(says "$1/$2" run) == "${1##*/}") ]] && printf '%s\n' "$owner"
}
# Whether it may be at work: it's of this start of the computer, has no whole
# result, and its process is there or isn't known. As in runs_still, a mark that
# couldn't be read, now or when a record was written, counts as this start's.
may_run() {
  local boot name owner marks='' lives='' known=''
  if says "$1/result" >/dev/null; then return 1; fi
  boot=$(boot_mark)
  if has_job "$1"; then marks=$(says "$1/job" boot); fi
  for name in started journal; do
    if owner=$(owner_in "$1" "$name"); then
      known=1 marks=$marks$'\n'${owner#* }
      if runs_still "$owner"; then lives=1; fi
    elif is_there "$1/$name"; then
      known=''
    fi
  done
  marks=$'\n'$marks$'\n'
  [[ $boot == unknown || $marks == *$'\n'"$boot"$'\n'* || $marks == *$'\n'unknown$'\n'* ]] && [[ -n $lives || -z $known ]]
}
# The folders of zenius's updates, one a line, but for the one that this run is
# a part of. Neither a file nor a link at such a name is one.
all_updates() {
  local run
  [[ ! -L $UPDATES ]] || return 0
  for run in "$UPDATES"/run-*; do
    if [[ ${run##*/} =~ ^run-[0-9a-f]{8}$ && -d $run && ! -L $run && ${run##*/} != "${ZENIUS_UPDATE_RUN:-}" ]]; then printf '%s\n' "$run"; fi
  done
}
# An update that was cut off halfway is over once an install has gone through:
# what it kept to go back to, or to go on from, isn't needed any more. As
# scripts/update-helper.sh does it (settle), its journal says so before any of
# that goes, and its result comes last. One whose job can't be read gets
# neither: it can't be told which release it was.
settle_updates() {
  local run job owner end name
  while IFS= read -r run; do
    [[ $(state_of "$run") == cut ]] || continue
    job=''
    if has_job "$run"; then job=$(sed -n '/^format=/p; /^run=/p; /^version=/p' "$run/job"); fi
    for name in journal result; do
      if [[ -L $run/$name || -d $run/$name ]]; then job=''; fi
    done
    owner=$(owner_in "$run" journal || owner_in "$run" started || echo "$$ $(boot_mark)")
    end=$'outcome=unchanged\nfault=outside\nreason=by-hand\nend=yes'
    if [[ $(says "$run/job" version) == "$VERSION" ]]; then end=$'outcome=installed\nreason=by-hand\nend=yes'; fi
    (
      umask 077
      if [[ -n $job ]]; then
        printf '%s\n' "$job" "pid=${owner% *}" "boot=${owner#* }" step=by-hand "$end" >"$run/journal.new" && mv -f "$run/journal.new" "$run/journal" || exit
      fi
      rm -rf "${run:?}/prepared" "${run:?}/undo.new" "${run:?}/undo" || exit
      if [[ -n $job ]]; then
        printf '%s\n' "$job" "$end" >"$run/result.new" && mv -f "$run/result.new" "$run/result"
      fi
    ) || true
  done < <(all_updates)
}
# An uninstall takes all of it, but nothing that isn't by its name, and by
# what it says, a folder or a file of zenius's updates.
drop_updates() {
  local path name part
  [[ -d $UPDATES && ! -L $UPDATES ]] || return 0
  while IFS= read -r path; do
    case $(state_of "$path") in
      over | ended) drop_run "$path" ;;
      cut) if has_job "$path"; then drop_run "$path"; else rm -rf "${path:?}/prepared" "${path:?}/undo.new" "${path:?}/undo"; fi ;;
      unbegun)
        if has_job "$path"; then
          drop_run "$path"
        else
          if is_begun_job "$path"; then rm -f "${path:?}/job"; fi
          rmdir "$path" 2>/dev/null || true
        fi
        ;;
    esac
  done < <(all_updates)
  for path in "$UPDATES"/*.json; do
    [[ -f $path && ! -L $path ]] || continue
    name=${path##*/}
    name=${name%.json}
    if [[ $name == check ]] || { [[ $name =~ ^click-[0-9a-f]{8}$ ]] && grep -qF "\"click\":\"$name\"" "$path"; }; then
      rm -f "${path:?}"
    # Of an install that couldn't be started. On a full disk a click's marker got that name.
    elif [[ $name =~ ^failed-[0-9a-f]{8}$ ]] && grep -Eq "^\\{\"(failed\":\"$name|click\":\"click-[0-9a-f]{8})\"" "$path"; then
      rm -f "${path:?}"
    elif [[ $name =~ ^[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{8}$ && $(cat "$path") == "{\"folder\":\"$name\"}" ]]; then
      drop_release "${path%.json}" "${name%-*}" && rm -f "${path:?}"
    fi
  done
  rmdir "$UPDATES" 2>/dev/null || true
}
# Whether all that the folder $1 has of a job is what Zen's end left of its own:
# it's a file that has a job's first two lines, or that ends before those do.
is_begun_job() {
  local part name=$'\nrun='${1##*/}$'\n'
  [[ -f $1/job && ! -L $1/job ]] || return 1
  # The x keeps the newlines that a command substitution takes off the end. The
  # zero bytes that it leaves out too, as a power cut can put there, count here.
  part=$(head -n 2 "$1/job" 2>/dev/null | tr '\0' '\1'; echo x)
  part=${part%x}
  # A file that can't be read isn't an empty one.
  [[ -n $part || ! -s $1/job ]] || return 1
  if [[ $part == *"$name" ]]; then
    part=${part%"$name"}
    [[ $part =~ ^format=[0-9]+$ ]]
  else
    [[ "format=1$name" == "$part"* ]]
  fi
}
# The folder $1 of an install.
drop_run() {
  rm -rf "${1:?}/prepared" "${1:?}/undo.new" "${1:?}/undo"
  rm -f "${1:?}/update-helper.sh" "${1:?}/update-helper.sh.new" "${1:?}/started" "${1:?}/journal" "${1:?}/journal.new" "${1:?}/prepare.out" \
    "${1:?}/log" "${1:?}/result" "${1:?}/result.new" "${1:?}/tried" "${1:?}/job"
  rmdir "$1" 2>/dev/null || true
}
# The folder $1 of a downloaded release, version $2. Fails when it holds more
# than the updater puts there.
drop_release() {
  [[ -d $1 && ! -L $1 ]] || return 0
  rm -f "${1:?}/zenius-$2.tar.gz" "${1:?}/install.sh" "${1:?}/ready.json"
  rmdir "$1" 2>/dev/null
}

if [[ $mode == uninstall ]]; then
  if [[ -d $ZHOME ]]; then begin; fi
  [[ -x $RELEASE/scripts/install.sh && -x $RELEASE/scripts/install-cli.sh ]] ||
    die "there's no zen(ius) release in $RELEASE to uninstall with"
  say "taking zen(ius) out of Zen's profile"
  run_install --uninstall || die "scripts/install.sh --uninstall failed (above); nothing more was changed"
  say "removing the zenius command and its skill links"
  "$RELEASE/scripts/install-cli.sh" --uninstall || die "scripts/install-cli.sh --uninstall failed (above)"
  rm -rf "$AGENTS" "${AGENTS:?}.new" "${AGENTS:?}.old" "$RELEASE" "${RELEASE:?}.new" "${RELEASE:?}.old"
  drop_updates || true
  say "zen(ius) is uninstalled. Backups of what it replaced stay in $ZHOME/backups/. Quit and reopen Zen if it's running."
  exit 0
fi

# Said before the download, too. A preparation changes nothing that another
# install does.
if [[ $part != prepare ]] && ! has_lock && [[ -e $LOCK || -L $LOCK ]]; then
  holder=$(readlink "$LOCK" 2>/dev/null) || holder=''
  [[ $holder =~ $OWNER ]] || holder=''
  if [[ -z $holder ]] || runs_still "$holder"; then busy; fi
fi
case $part in
  prepare) mkdir "$prepared" || die "--prepare takes the path of a folder that isn't there yet: $prepared" ;;
  prepared)
    [[ $(cat "$prepared/ready" 2>/dev/null) == "version=$VERSION sha256=$SHA256" ]] ||
      die "$prepared doesn't hold zen(ius) $VERSION as --prepare leaves it: nothing has changed"
    URL=$prepared/package.tar.gz
    ;;
esac

# What the zenius command needs.
[[ $URL == /* ]] || command -v curl >/dev/null || die "curl is missing: install it, then run this again"
command -v tar >/dev/null || die "tar is missing: install it, then run this again"
command -v node >/dev/null || die "the zenius command needs Node.js 22.3 or later, and there's no node on PATH: get it from https://nodejs.org or your package manager, then run this again"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 3) ? 0 : 1)' ||
  die "the zenius command needs Node.js 22.3 or later, and node is $(node --version): update it, then run this again"

# Zen's app folder, where fx-autoconfig's other two files live.
if [[ $(uname) == Darwin ]]; then
  app=${ZEN_APP:-/Applications/Zen.app}
  [[ -d $app ]] || die "Zen isn't at $app: install it from https://zen-browser.app, or set ZEN_APP to its .app"
  appdir=$app/Contents/Resources
else
  bin=${ZEN_BIN:-}
  if [[ -z $bin ]]; then bin=$(command -v zen || true); fi
  [[ -n $bin ]] || die "there's no zen on PATH: install Zen from https://zen-browser.app, or set ZEN_BIN to its zen binary"
  appdir=$(cd "$(dirname "$(readlink -f "$bin")")" && pwd)
  [[ -f $appdir/application.ini || -f $appdir/omni.ja ]] ||
    die "$appdir doesn't look like Zen's app folder (no application.ini): set ZEN_BIN to the zen binary inside it"
fi

missing=''
[[ -f $appdir/config.js ]] || missing=1
[[ -f $appdir/defaults/pref/config-prefs.js ]] || missing=1

# The two commands for fx-autoconfig's app files, printed and never run: on
# success, and also when an installer stops (after a Zen update, Zen is
# usually running, and install.sh won't change a loaded zen(ius)).
app_note() {
  [[ -n $missing && -d $RELEASE/runtime/vendor/fx-autoconfig/program ]] || return 0
  local vendor=$RELEASE/runtime/vendor/fx-autoconfig/program
  echo
  echo "Zen loads zen(ius) through fx-autoconfig, and two of its files go in Zen's app"
  echo "folder, $appdir, where they're missing now. zen(ius) leaves Zen's app to you:"
  echo "it changes only your profile, where it backs up what it replaces and can take"
  echo "it all out again. Copy the two files with:"
  echo
  printf '  cp %q %q\n' "$vendor/config.js" "$appdir/"
  printf '  mkdir -p %q\n' "$appdir/defaults/pref"
  printf '  cp %q %q\n' "$vendor/defaults/pref/config-prefs.js" "$appdir/defaults/pref/"
  echo
  if [[ $(uname) == Darwin ]]; then
    echo "If macOS says the terminal was prevented from modifying apps, allow it under"
    echo "System Settings > Privacy & Security > App Management, or copy the files in"
    echo "Finder (Show Package Contents on Zen.app)."
  fi
  echo "A Zen update replaces its app folder and drops these two files: run this"
  echo "installer again, or zenius doctor, to see these commands again."
}

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# An update's files stay in its own folder. The rest goes in the temporary one.
work=$(mktemp -d "${prepared:-${TMPDIR:-/tmp}}/zenius-install.XXXXXX")

if [[ $URL == /* ]]; then
  cp "$URL" "$work/package.tar.gz" || die "couldn't read $URL"
else
  say "downloading zen(ius) $VERSION"
  curl -fsSL "$URL" -o "$work/package.tar.gz" || die "couldn't download $URL"
fi
got=$(sha256 "$work/package.tar.gz")
[[ $got == "$SHA256" ]] || die "the download's SHA-256 is $got, not the release's $SHA256: not installing it"
say "SHA-256 matches: $SHA256"
mkdir "$work/unpacked"
tar -xzf "$work/package.tar.gz" -C "$work/unpacked" || die "couldn't unpack the package"
src=$work/unpacked/zenius-$VERSION
[[ -f $src/RELEASE && -x $src/scripts/install.sh && -x $src/scripts/install-cli.sh ]] ||
  die "the package doesn't hold zen(ius) $VERSION"

# install-cli.sh keeps a sandboxed launcher on an update, and the sandbox runs
# only on its own Node major. Check that before anything changes: otherwise
# the runtime would be updated and the CLI not.
bin_dir=${ZENIUS_BIN_DIR:-$HOME/.local/bin}
if [[ -f $bin_dir/zenius && ! -L $bin_dir/zenius ]] && sed -n 2p "$bin_dir/zenius" | grep -q '(zenius-sandbox-launcher '; then
  want=$(sed -n 's/^SANDBOX_NODE_MAJOR=\([0-9][0-9]*\)$/\1/p' "$src/scripts/install-cli.sh")
  have=$(node -p process.versions.node)
  if [[ -n $want && ${have%%.*} != "$want" ]]; then
    die "$bin_dir/zenius is the sandboxed launcher, which this release keeps, and it needs Node $want first on PATH; node is $have ($(command -v node)). Put Node $want first (with Homebrew, \"\$(brew --prefix node@$want)/bin\"), then run this again: nothing has changed"
  fi
fi

# The skill goes where Claude Code and Codex look, except where something that
# isn't install-cli.sh's own link already is. npx skills puts a copy in one of
# the two, and in the other a link to that. install-cli.sh takes a link for its
# own by where it leads (ours() there), into a checkout too. Each folder is
# handed to it by itself, since the home's path may hold a space.
if [[ -n ${ZENIUS_SKILL_DIRS:-} ]]; then
  set -f
  skill_dirs=($ZENIUS_SKILL_DIRS)
  set +f
else
  skill_dirs=("$HOME/.claude/skills" "$HOME/.agents/skills")
fi
skill_args=()
for dir in ${skill_dirs[@]+"${skill_dirs[@]}"}; do
  if [[ -L $dir/zenius ]]; then
    case $(readlink "$dir/zenius") in
      */skill/zenius | */sdk/bin/zenius) skill_args+=(--skill-dir "$dir") ;;
      *) say "keeping $dir/zenius, a link to the skill installed another way" ;;
    esac
  elif [[ -e $dir/zenius ]]; then
    say "keeping $dir/zenius, a copy of the skill installed another way"
  else
    skill_args+=(--skill-dir "$dir")
  fi
done

# install-cli.sh from the release at $1, with the skill and the choices, plus
# any more arguments (--dry-run).
cli() {
  local root=$1
  shift
  "$root/scripts/install-cli.sh" ${skill_args[@]+"${skill_args[@]}"} ${1+"$@"} ${cli_args[@]+"${cli_args[@]}"}
}

# install-cli.sh's own checks, before anything changes: its dry run with the
# same arguments fails where the install would (a sandbox without its Node or
# bubblewrap, a folder it won't take, a file in its way), and changes nothing.
rc=0
checked=$(cli "$src" --dry-run 2>&1) || rc=$?
if ((rc)); then
  reasons=$(printf '%s\n' "$checked" | grep -E '^(error|skip|install-cli\.sh:) ' || true)
  printf '%s\n' "${reasons:-$checked}" >&2
  ((rc != 2)) || { echo "zen(ius): a wrong argument (above): nothing has changed" >&2; exit 2; }
  die "the zenius command can't be installed with these choices (above): nothing has changed"
fi
# And install.sh's (the profile, the working folder against Zen's profile
# and app), so a refusal there also comes before the release is swapped in.
rc=0
checked=$(run_install_from "$src" --dry-run --loader ${install_args[@]+"${install_args[@]}"} 2>&1) || rc=$?
if ((rc)); then
  reasons=$(printf '%s\n' "$checked" | grep -E '^install\.sh: ' || true)
  printf '%s\n' "${reasons:-$checked}" >&2
  ((rc != 2)) || { echo "zen(ius): a wrong argument (above): nothing has changed" >&2; exit 2; }
  die "zen(ius) can't be installed in Zen with these choices (above): nothing has changed"
fi

# The sidebar's agents, when the release $1 has them (the UI's runtime/agents).
# The sidebar reads the user's own config.json first, and its agents win over
# the built-in ones, whose adapters would then never run: an install that has
# none adds none. Adapters already there are kept up to date.
sidebar_config="$HOME/Library/Application Support/zenius-agent-sidebar/config.json"
has_agents() { [[ -f $1/runtime/agents/package.json && -f $1/runtime/agents/package-lock.json ]]; }
own_agents() { [[ -f $sidebar_config && ! -d $AGENTS ]]; }
# The PATH's node by the path found, links kept, since a link such as
# Homebrew's leads to the new version after an upgrade. But fnm makes one for
# each shell, on Linux in a folder that's gone once the user logs out: there
# it's the path that the link leads to.
lasting_node() {
  local found dir
  found=$(command -v node)
  case $found in
    */fnm_multishells/*)
      dir=$(cd -P "$(dirname "$found")" && pwd -P) || return
      found=$dir/node
      ;;
  esac
  printf '%s\n' "$found"
}
# Puts them in the new folder $2. npm checks each package against the lock's
# integrity hashes.
get_agents() {
  local node
  mkdir "$2" &&
    cp "$1/runtime/agents/package.json" "$1/runtime/agents/package-lock.json" "$2/" &&
    (cd "$2" && npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund --no-update-notifier --loglevel=error) &&
    node=$(lasting_node) &&
    ln -s "$node" "$2/node"
}

if [[ $part == prepare ]]; then
  if has_agents "$src" && ! own_agents; then
    command -v npm >/dev/null || die "npm is missing (it comes with Node.js): nothing has changed"
    say "getting the sidebar's agents (the ACP adapters for Claude Code and Codex)"
    get_agents "$src" "$prepared/agents" || die "npm ci failed (above): nothing has changed"
  fi
  mv "$work/package.tar.gz" "$prepared/package.tar.gz"
  # Last, and in one move: without it, the folder isn't one that's ready.
  echo "version=$VERSION sha256=$SHA256" >"$work/ready"
  mv "$work/ready" "$prepared/ready"
  say "zen(ius) $VERSION is ready to be installed from $prepared"
  exit 0
fi

begin
if [[ $part == prepared ]]; then
  # The largest copy comes before the first change: where the disk has no room
  # for it, everything stays as it was.
  if [[ -d $prepared/agents ]]; then
    rm -rf "${AGENTS:?}.new" && cp -Rp "$prepared/agents" "$AGENTS.new"
  fi && : >"$prepared/begun" || {
    rm -rf "${AGENTS:?}.new"
    die "couldn't put the sidebar's agents beside the old ones (above): nothing has changed"
  }
fi

# The release stays in ~/.zenius/release: it's what --uninstall and doctor's
# fixes run, and swapped in whole, so no file of an earlier one lingers.
rm -rf "${RELEASE:?}.new"
mv "$src" "$RELEASE.new"
swap_in "$RELEASE" "$RELEASE.new"
say "unpacked into $RELEASE"

# --loader puts fx-autoconfig's loader into a profile that has none, and
# leaves one that's there as it is.
run_install --loader ${install_args[@]+"${install_args[@]}"} || { app_note; die "scripts/install.sh failed (above)"; }

cli "$RELEASE" || die "scripts/install-cli.sh failed (above)"

# Last, since only this can need the network.
if has_agents "$RELEASE"; then
  if [[ $part == prepared && -d $prepared/agents ]]; then
    say "installing the sidebar's agents (the ACP adapters for Claude Code and Codex) into $AGENTS"
    swap_in "$AGENTS" "$AGENTS.new"
  elif [[ $part == prepared ]] || own_agents; then
    say "not installing the sidebar's built-in agents: $sidebar_config names its agents, and they win over the built-in ones (without that file, run this again to get them)"
  else
    command -v npm >/dev/null ||
      die "zen(ius) is installed, but not the sidebar's agents: npm is missing (it comes with Node.js). Install it, then run this again"
    say "installing the sidebar's agents (the ACP adapters for Claude Code and Codex) into $AGENTS"
    # Beside the ones that are there, which stay until these are complete.
    rm -rf "${AGENTS:?}.new"
    if ! get_agents "$RELEASE" "$AGENTS.new"; then
      rm -rf "${AGENTS:?}.new"
      die "zen(ius) is installed, but not the sidebar's agents: npm ci failed (above). Run this again to retry"
    fi
    swap_in "$AGENTS" "$AGENTS.new"
  fi
fi
settle_updates || true
# install-cli.sh has said whether the zenius command's folder is on PATH.

if [[ -n $missing ]]; then
  echo
  say "zen(ius) $VERSION is installed, with one step left for you."
  app_note
  echo "Then open Zen (quit and reopen it if it's running), and run: zenius doctor"
  exit 3
fi

echo
say "zen(ius) $VERSION is installed. Open Zen (quit and reopen it if it's running), then run: zenius doctor"
}

# ${1+"$@"}: with no arguments, macOS's bash 3.2 under set -u calls "$@" unbound.
main ${1+"$@"}
