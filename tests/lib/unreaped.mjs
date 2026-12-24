// A program whose parent never asks what became of it, for a test of what looks
// whether a process is there: once such a program has ended, it stays as a
// zombie (ps says Z), and kill -0 still says yes to it. A Zen can end like
// that, and then it has no profile open.
//
// The parent is a perl that forks it and never waits, as in
// tests/core/pidfile.test.mjs, which says why it's no bash.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * @typedef {object} Unreaped
 * @property {number} pid
 * @property {number} parent  its parent's process id
 * @property {() => void} end  ends that parent, which goes by itself after two
 *   minutes. A zombie goes with it
 */

/**
 * @param {string} command
 * @param {string[]} [args]
 * @param {Record<string, string|undefined>} [env]
 * @returns {Promise<Unreaped>}
 */
export async function startUnreaped(command, args = [], env = process.env) {
  const parent = spawn(
    "perl",
    ["-e", '$| = 1; my $pid = fork() // die "fork: $!"; if (!$pid) { open STDOUT, ">", "/dev/null"; exec { $ARGV[0] } @ARGV; exit 1 } print "$pid\\n"; sleep 120', command, ...args],
    { env, stdio: ["ignore", "pipe", "ignore"] }
  );
  const [line] = await once(parent.stdout, "data");
  parent.stdout.destroy();
  parent.unref();
  return { pid: Number(String(line)), parent: parent.pid, end: () => void parent.kill() };
}

/**
 * Writes a ps into the folder `dir`, to go first on a PATH: the `nth` time that
 * it would say of this program that it's a zombie, it ends the program's parent
 * and waits until the zombie is gone, as when that parent asks at this very
 * moment. Then it runs the real ps, which has nothing to say of it.
 *
 * @param {string} dir
 * @param {Unreaped} program
 * @param {number} [nth]
 */
export function writeLatePs(dir, { pid, parent }, nth = 1) {
  const text = `#!/bin/bash
if [[ \${*: -1} == ${pid} && $(/bin/ps "$@") == Z* ]]; then
  echo >>"$0.log"
  if [[ $(grep -c '' "$0.log") == ${nth} && $(/bin/ps -o ppid= -p ${pid} | tr -d ' ') == ${parent} ]]; then
    kill ${parent}
    for ((i = 0; i < 200; i++)); do kill -0 ${pid} 2>/dev/null || break; /bin/sleep 0.05; done
  fi
fi
exec /bin/ps "$@"
`;
  writeFileSync(join(dir, "ps"), text, { mode: 0o755 });
}
