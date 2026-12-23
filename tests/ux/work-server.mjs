// Work's own zenius server for a task, as the sidebar runs it through the
// launcher (workspace.sys.mjs's withTask; sdk/sandbox/launcher.sh's node and
// its env, with the sidebar's grants): `zenius mcp --sidebar` under Node's
// permission model with the grants and variables the launcher gives it, which
// is when it offers scripts at all. MCP over its stdio, calls in flight
// together. The OS sandbox around it is tests/security's.
// uploads-mcp.test.mjs and look-mcp.test.mjs use it.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { guardHome } from "../lib/scratch-home.mjs";

const REPO = resolve(new URL("../..", import.meta.url).pathname);
const CLI = join(REPO, "sdk/bin/zenius");
const DEV = join(REPO, "scripts/zen-dev.sh");

/**
 * @param {object} opts
 * @param {string} opts.home  the CLI's scratch home (scratchHome)
 * @param {string} opts.uid  the sidebar's task (its chat's uid)
 * @param {number} [opts.space]  the zenius task it goes on in; none when the agent's open starts one
 * @param {string} opts.name  the test file, which the home's guard names
 */
export function workServer({ home, uid, space, name }) {
  const work = execFileSync(DEV, [process.env.ZENIUS_INSTANCE, "work"], { encoding: "utf8" }).trim();
  const box = mkdtempSync(join(tmpdir(), "zt-wsv-"));
  const zhome = process.env.ZENIUS_HOME;
  const env = guardHome(
    {
      HOME: home,
      PATH: process.env.PATH,
      TMPDIR: box,
      ZENIUS_HOME: zhome,
      ZENIUS_INSTANCE: process.env.ZENIUS_INSTANCE,
      ZENIUS_WORKING_DIR: work,
      ZENIUS_NODE_MAJOR: process.versions.node.split(".")[0],
      ZENIUS_GRANTS: "sidebar",
      ...(space === undefined ? {} : { ZENIUS_TASK_SPACE: String(space) }),
      ZENIUS_SIDEBAR_TASK: uid,
      ZENIUS_TOOL_TIMEOUT: "120",
    },
    name
  );
  const node = [
    "--permission",
    // The launcher grants its CLI copy; a checkout's CLI reads these.
    `--allow-fs-read=${join(REPO, "sdk")}`,
    `--allow-fs-read=${join(REPO, "skill")}`,
    `--allow-fs-read=${join(zhome, "instances")}`,
    `--allow-fs-read=${join(zhome, "run")}`,
    `--allow-fs-read=${box}`,
    `--allow-fs-write=${box}`,
    `--allow-fs-read=${work}`,
    `--allow-fs-write=${work}`,
  ];
  let out = "";
  let err = "";
  const waiting = new Map();
  const child = spawn(process.execPath, [...node, CLI, "mcp", "--sidebar"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let exited = null;
  child.on("exit", code => {
    exited = code;
    rmSync(box, { recursive: true, force: true });
    for (const [id, answer] of waiting) {
      waiting.delete(id);
      answer({ error: { message: `the server exited (${code}): ${err.slice(-2000)}` } });
    }
  });
  child.stderr.setEncoding("utf8").on("data", d => (err += d));
  child.stdout.setEncoding("utf8").on("data", d => {
    out += d;
    for (let nl = out.indexOf("\n"); nl >= 0; nl = out.indexOf("\n")) {
      const line = out.slice(0, nl);
      out = out.slice(nl + 1);
      if (line.trim()) {
        const message = JSON.parse(line);
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
      }
    }
  });
  let next = 0;
  const request = (method, params) =>
    new Promise((done, fail) => {
      const id = next++;
      if (exited !== null) {
        fail(new Error(`${method}: the server exited (${exited}): ${err.slice(-2000)}`));
        return;
      }
      const timer = setTimeout(() => fail(new Error(`${method} got no answer in 60 s: ${err.slice(-2000)}`)), 60000);
      waiting.set(id, message => {
        clearTimeout(timer);
        done(message);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return {
    /** The task's working folder, and the server's temporary one. */
    work,
    box,
    request,
    async start() {
      const { result, error } = await request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } });
      assert.equal(result?.serverInfo?.name, "zenius", `${JSON.stringify(error)} ${err.slice(-2000)}`);
    },
    /** A tool's answer: its blocks, its text, and whether it's an error. */
    async tool(name, args) {
      const { result, error } = await request("tools/call", { name, arguments: args });
      assert.ok(result, `${name}: ${JSON.stringify(error)} ${err.slice(-2000)}`);
      return { content: result.content, text: result.content.map(c => c.text ?? "").join("\n"), isError: result.isError === true };
    },
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}
