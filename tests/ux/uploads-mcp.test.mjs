// A Work task's attachment, uploaded through Work's own zenius server as the
// sidebar runs it (docs/mcp.md, "wait" and Scripts' "Attachments"; issue
// #13's C): the script tool's SDK asks with { attachment }, the runtime
// shows the sidebar's card, and the user's click answers it. A script that
// ends first says ZEN_UPLOAD_PENDING, and the wait tool with upload: true
// hears the click; a click while the script still waits ends in its result.
// Here and not in the SDK's integration suite, whose Zen runs zenius
// without the sidebar. The server runs under Node's permission model with
// the grants and variables the sandboxed launcher gives it
// (sdk/sandbox/launcher.sh), which is when it offers scripts at all; the OS
// sandbox around it is tests/security's. The runtime's calls are
// uploads-flow.test.mjs's, the card's words uploads.test.mjs's.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { guardHome, scratchHome } from "../lib/scratch-home.mjs";
import { chrome, h, run, startSidebar, stopSidebar, useMock } from "./sidebar-lib.mjs";

const REPO = resolve(new URL("../..", import.meta.url).pathname);
const CLI = join(REPO, "sdk/bin/zenius");
const DEV = join(REPO, "scripts/zen-dev.sh");
const NOTES = `Notes for the script ${run}`;

// A page whose input says in the title what it got: name and text.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>U[]</title></head><body>
<label for="one">Notes</label> <input id="one" type="file">
<script>
document.getElementById("one").addEventListener("change", async e => {
  const f = e.target.files[0];
  document.title = "U[" + f.name + "|" + (await f.text()) + "]";
});
</script></body></html>`;

let server;
let base;
let uid;
let space;
let cliHome;

const SCENE = `
  const g = win.ucAgentSidebar;
  const A = g.AgentService;
  const until = async (fn, what, ms = 10000) => {
    const value = await S.until(fn, ms, { soft: true });
    if (!value) throw new Error("timed out waiting for " + what);
    return value;
  };
  const task = () => A.tasks.get(arg.uid);
  const asks = () => ChromeUtils.importESModule("chrome://userscripts/content/zenius/input/attachupload.sys.mjs").uploadAsks();
`;

/**
 * The user's Upload on the task's open card, once a call waits for it: an
 * answer no call hears would give the chat a turn of its own.
 */
const upload = () =>
  chrome(
    `${SCENE}
    await until(() => asks().some(a => a.space === arg.space && !a.settled && a.waiting > 0), "a call waiting on the card", 20000);
    await S.openPanel();
    g.setMode("work");
    g.showTask(task());
    await until(() => V.conv() === task() && V.$("input"), "the task in the panel");
    const b = await until(() => {
      const x = V.pdoc().querySelector('.msg.upload[data-state=open] button[data-action="upload"]');
      return x && !x.disabled && x;
    }, "the card's armed Upload");
    b.click();
    return true;
  `,
    { uid, space }
  );

/**
 * Work's zenius server for the task, as the sidebar runs it through the
 * launcher (workspace.sys.mjs's withTask; launcher.sh's node and its env,
 * with the sidebar's grants): MCP over its stdio, calls in flight together.
 */
function workServer() {
  const work = execFileSync(DEV, [process.env.ZENIUS_INSTANCE, "work"], { encoding: "utf8" }).trim();
  const box = mkdtempSync(join(tmpdir(), "zt-upm-box-"));
  const zhome = process.env.ZENIUS_HOME;
  const env = guardHome(
    {
      HOME: cliHome.home,
      PATH: process.env.PATH,
      TMPDIR: box,
      ZENIUS_HOME: zhome,
      ZENIUS_INSTANCE: process.env.ZENIUS_INSTANCE,
      ZENIUS_WORKING_DIR: work,
      ZENIUS_NODE_MAJOR: process.versions.node.split(".")[0],
      ZENIUS_GRANTS: "sidebar",
      ZENIUS_TASK_SPACE: String(space),
      ZENIUS_SIDEBAR_TASK: uid,
      ZENIUS_TOOL_TIMEOUT: "120",
    },
    "uploads-mcp.test.mjs"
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
    async start() {
      const { result, error } = await request("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code" } });
      assert.equal(result?.serverInfo?.name, "zenius", `${JSON.stringify(error)} ${err.slice(-2000)}`);
    },
    /** A tool's answer: its text, and whether it's an error. */
    async tool(name, args) {
      const { result, error } = await request("tools/call", { name, arguments: args });
      assert.ok(result, `${name}: ${JSON.stringify(error)} ${err.slice(-2000)}`);
      return { text: result.content.map(c => c.text ?? "").join("\n"), isError: result.isError === true };
    },
    close() {
      child.stdin.end();
      child.kill();
    },
  };
}

const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const title = label => h.call("page.title", { space, page: label }).then(r => (typeof r === "string" ? r : r?.title));
/** The page's title once its change handler has read the file, or what it is after 5 s. */
async function titleOnceSet(label) {
  for (const end = Date.now() + 5000; ; ) {
    const now = await title(label);
    if (now !== "U[]" || Date.now() > end) {
      return now;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

before(async () => {
  await startSidebar();
  await useMock();
  server = createServer((req, res) => {
    if (new URL(req.url, "http://x").pathname === "/upm/notes.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${server.address().port}`;
  cliHome = scratchHome("ux-upm");
  // A Work task whose question attached notes.txt in the panel, as the user
  // attaches it, and a zenius task of its own, as its agent's open starts one.
  ({ uid, space } = await chrome(
    `${SCENE}
    await S.openPanel();
    g.setMode("work");
    const conv = await g.newTask();
    g.showTask(conv);
    await until(() => V.conv() === conv && V.$("input"), "the new task");
    const pwin = V.pdoc().defaultView;
    const input = V.$("file-input");
    input.mozSetFileArray([new pwin.File([arg.notes], "notes.txt", { type: "text/plain" })]);
    input.dispatchEvent(new pwin.Event("change", { bubbles: true }));
    await until(() => conv.draft?.attachments?.length === 1 && conv.draft.attachments[0].state === "ready" && conv.draft.attachments[0].kept, "the file read and kept");
    V.send("Upload my notes " + arg.run);
    await until(() => !conv.busy && conv.messages.some(m => m.role === "assistant"), "the agent's answer", 20000);
    const rec = await A.zenius().spaces.create({ name: "Script uploads " + arg.run, source: { sidebar: conv.uid } });
    A.linkZen(conv, rec);
    return { uid: conv.uid, space: rec.id };
  `,
    { run, notes: NOTES }
  ));
});

after(async () => {
  await chrome(
    `const A = win.ucAgentSidebar.AgentService;
    const conv = A.tasks.get(arg);
    if (conv) A.removeTask(conv);
    return true;`,
    uid
  ).catch(() => {});
  cliHome?.remove();
  await new Promise(done => (server ? server.close(done) : done()));
  await stopSidebar();
});

test("Work's zenius server: a script's upload the user hasn't answered says ZEN_UPLOAD_PENDING, wait with upload: true hears the click and says what went where, and a click while the script waits ends in its result", async () => {
  const mcp = workServer();
  try {
    await mcp.start();
    const { label: first } = await h.call("pages.new", { space, url: `${base}/upm/notes.html` });
    const pending = await mcp.tool("script", {
      purpose: "Upload the notes",
      page: first,
      code: `await page.setInputFiles("#one", { attachment: "notes.txt", timeout: 1500 }); return "set";`,
    });
    assert.equal(pending.isError, true, pending.text);
    assert.match(pending.text, /ZEN_UPLOAD_PENDING/);
    assert.match(pending.text, /call wait with upload: true/);
    assert.equal(await title(first), "U[]", "nothing before the click");

    const waited = mcp.tool("wait", { upload: true, seconds: 30 });
    await upload();
    const heard = await waited;
    assert.equal(heard.isError, false, heard.text);
    assert.match(heard.text, new RegExp(`^Wait for the user's answer to the upload\\nThe user clicked Upload: zenius put "notes\\.txt" in the file input on ${literal(base)}\\. Read the page again and go on\\.$`));
    assert.equal(await titleOnceSet(first), `U[notes.txt|${NOTES}]`);

    // Answered while the script still waits: its result says it.
    const { label: second } = await h.call("pages.new", { space, url: `${base}/upm/notes.html` });
    const call = mcp.tool("script", {
      purpose: "Upload the notes again",
      page: second,
      code: `const r = await page.setInputFiles("#one", { attachment: "notes.txt", timeout: 30000 }); return r.uploaded;`,
    });
    await upload();
    const done = await call;
    assert.equal(done.isError, false, done.text);
    assert.equal(done.text, `Run a script: "Upload the notes again"\nReturned: [\n  "notes.txt"\n]\nUploaded "notes.txt" to ${base}`);
    assert.equal(await titleOnceSet(second), `U[notes.txt|${NOTES}]`);
  } finally {
    mcp.close();
  }
});
