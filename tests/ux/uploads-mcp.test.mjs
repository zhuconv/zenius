// A Work task's attachment, uploaded through Work's own zenius server as the
// sidebar runs it (docs/mcp.md, "wait" and Scripts' "Attachments"; issue
// #13's C): the script tool's SDK asks with { attachment }, the runtime
// shows the sidebar's card, and the user's click answers it. A script that
// ends first says ZEN_UPLOAD_PENDING, and the wait tool with upload: true
// hears the click; a click while the script still waits ends in its result.
// Here and not in the SDK's integration suite, whose Zen runs zenius
// without the sidebar. The server is work-server.mjs's. The runtime's calls are
// uploads-flow.test.mjs's, the card's words uploads.test.mjs's.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { scratchHome } from "../lib/scratch-home.mjs";
import { chrome, h, run, startSidebar, stopSidebar, useMock } from "./sidebar-lib.mjs";
import { workServer } from "./work-server.mjs";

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
  const mcp = workServer({ home: cliHome.home, uid, space, name: "uploads-mcp.test.mjs" });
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
