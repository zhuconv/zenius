// A mock agy for the sidebar's tests: a command named agy that runs
// mock-acp.mjs as agy 1.6 (its --gemini), which the sidebar takes for
// Gemini's by that name (adapterOf).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MOCK = join(dirname(fileURLToPath(import.meta.url)), "mock-acp.mjs");

/** The user's sign-in, as an agy signed in recently keeps it: by its new name alone. */
export const SIGN_IN = { "antigravity-oauth-token-unified": "unified zenius-test-sign-in\n" };

/**
 * A config.json in `dir` whose one agent is Gemini: that command, with `env`
 * set, and arguments a user might write, which zenius replaces. The mock's
 * log is `name`.log there.
 *
 * @param {string} dir
 * @param {string} name
 * @param {Record<string, string>} [env]
 * @returns {{log: string, config: string}}
 */
export function geminiAgent(dir, name, env = {}) {
  const bin = join(dir, name);
  mkdirSync(bin, { recursive: true });
  const word = text => `'${String(text).replace(/'/g, "'\\''")}'`;
  const set = Object.entries(env).map(([k, v]) => `${k}=${word(v)} `).join("");
  writeFileSync(join(bin, "agy"), `#!/bin/sh\n${set}exec ${word(process.execPath)} ${word(MOCK)} ${word(join(dir, `${name}.log`))} --gemini "$@"\n`, { mode: 0o755 });
  const file = join(dir, `config-${name}.json`);
  const agent = { name: "Gemini", command: join(bin, "agy"), args: ["acp", "--dangerously-skip-permissions", "--gemini-dir=/"], env: { PATH: process.env.PATH } };
  writeFileSync(file, JSON.stringify({ default: "gemini", agents: { gemini: agent } }, null, 2));
  return { log: join(dir, `${name}.log`), config: file };
}
