// zenius's agent sidebar (docs/agent-sidebar.md, "Attachments a Work script
// uploads"; issue #13's C), headless: the upload card. A Work task's script
// names attachments of the task's questions; the sidebar asks the user with
// a card in the task's chat, and only their click on Upload puts the files
// into the page. This file checks the card as AgentService keeps it and the
// panel draws it: its words, its files, its buttons that arm before they
// take a click, its answers and how it settles. The runtime's side (the
// call, the bytes, the page) is in uploads-flow.test.mjs. The shared setup
// is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chrome, FIX, h, run, startSidebar, stopSidebar, useMock } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// A Work task shown in the panel, with one question written in, and a card
// on it as zenius's attachment upload asks one (AgentService.askUpload).
// `cards` keeps each card's settling, as the core's waiting call hears it.
const CARD_SCENE = `
  const g = win.ucAgentSidebar;
  const A = g.AgentService;
  const until = async (fn, what, ms = 5000) => {
    const value = await S.until(fn, ms, { soft: true });
    if (!value) throw new Error("timed out waiting for " + what);
    return value;
  };
  const seeded = name => {
    const task = A.createTask({ source: "new" });
    task.push({ role: "user", text: name, selection: "", files: [], attachments: [], page: null, source: null, attached: null, after: null });
    task.push({ role: "assistant", text: "Seeded.", state: "done" });
    A.addTask(task, name);
    return task;
  };
  // A small picture as the panel's thumbnails are: a data: URL.
  const thumb = (() => {
    const c = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    c.width = c.height = 8;
    const x = c.getContext("2d");
    x.fillStyle = "#c33";
    x.fillRect(0, 0, 8, 8);
    return c.toDataURL("image/png");
  })();
  const FILES = {
    photo: { name: "passport.jpg", kind: "image", info: "1200×800", thumb, size: 345678 },
    pdf: { name: "cv.pdf", kind: "pdf", info: "2 pages", thumb: null, size: 2.5 * 1024 * 1024 },
  };
  const settled = [];
  const ask = (task, files, { host = "visa.example", frameOf = null, perform = async () => {} } = {}) =>
    A.askUpload(task, { files, host, frameOf, perform, onSettle: result => (settled.push(result), false) });
  const pdoc = () => V.pdoc();
  const cards = () => [...pdoc().querySelectorAll(".msg.upload")];
  // What a card shows: its state, its words, its files and its buttons.
  const look = el => ({
    state: el.dataset.state,
    answered: el.classList.contains("answered"),
    title: el.querySelector(".upload-title")?.textContent ?? null,
    label: el.getAttribute("aria-label"),
    frame: el.querySelector(".upload-frame")?.textContent ?? null,
    files: [...el.querySelectorAll(".upload-file")].map(f => ({
      name: f.querySelector(".upload-name")?.textContent,
      size: f.querySelector(".upload-size")?.textContent,
      thumb: !!f.querySelector("img")?.src?.startsWith("data:image/png"),
      icon: f.querySelector(".icon")?.textContent ?? null,
      tip: f.title,
    })),
    buttons: [...el.querySelectorAll(".upload-actions button")].map(b => [b.textContent, b.disabled]),
    result: el.querySelector(".upload-result")?.textContent ?? null,
    labels: [...el.querySelectorAll(".upload-result span")].map(s => [s.textContent, s.className]),
  });
  const button = (el, action) => el.querySelector('.upload-actions button[data-action="' + action + '"]');
  // The user's click once the button has armed: chrome's click() is a
  // trusted one, as the user's is.
  const press = async (el, action) => {
    const b = await until(() => {
      const x = button(el, action);
      return x && !x.disabled && x;
    }, "the armed button " + action);
    b.click();
  };
  const show = async task => {
    await S.openPanel();
    g.setMode("work");
    g.showTask(task);
    await until(() => V.conv() === task && V.$("input"), "the task in the panel");
  };
`;

test("an upload card in a Work task's chat names its files and the page's host, shows each file's size and an image's thumbnail, says a frame's tab when the page is a frame of another site, and is the task's Needs you line until it settles", async () => {
  await useMock();
  const out = await chrome(
    `
    ${CARD_SCENE}
    const task = seeded("Upload my passport " + arg.run);
    try {
      await show(task);
      const one = ask(task, [FILES.photo]);
      await until(() => cards().length === 1, "the card");
      const single = look(cards()[0]);
      const needs = { ...task.task };
      A.settleUpload(task, one, "page_changed");
      await until(() => look(cards()[0]).state === "done", "the first card to settle");
      const two = ask(task, [FILES.photo, FILES.pdf], { host: "upload.example", frameOf: "travel.example" });
      await until(() => cards().length === 2, "the second card");
      const many = look(cards()[1]);
      const needsMany = { ...task.task };
      const open = A.openUpload(task) === two;
      return { single, needs, many, needsMany, open, settled: [...settled] };
    } finally {
      A.removeTask(task);
    }
  `,
    { run }
  );
  // The buttons by their words: that they come disarmed is the arming
  // test's, which looks and clicks in one run, so a stalled Zen can't arm
  // them in between.
  assert.deepEqual({ ...out.single, buttons: out.single.buttons.map(([words]) => words) }, {
    state: "open",
    answered: false,
    title: "Upload passport.jpg to visa.example?",
    label: "Upload passport.jpg to visa.example?",
    frame: null,
    files: [{ name: "passport.jpg", size: "338 KB", thumb: true, icon: null, tip: "passport.jpg" }],
    buttons: ["Don't upload", "Upload"],
    result: null,
    labels: [],
  });
  assert.equal(out.needs.state, "needs");
  assert.equal(out.needs.why, "upload");
  // Host first, each value in an isolate (uploadLine).
  assert.equal(out.needs.text, "Upload to \u2068visa.example\u2069: \u2068passport.jpg\u2069");
  assert.deepEqual(out.settled[0], { answer: "cancelled", why: "page_changed", detail: "" }, "the core's call heard the card settle");
  assert.equal(out.many.title, "Upload 2 files to upload.example?");
  assert.equal(out.many.frame, "In a frame on travel.example");
  assert.deepEqual(
    out.many.files.map(f => [f.name, f.size, f.thumb, f.icon]),
    [
      ["passport.jpg", "338 KB", true, null],
      ["cv.pdf", "2.5 MB", false, "📕"],
    ]
  );
  assert.equal(out.needsMany.text, "Upload to \u2068upload.example\u2069: 2 files");
  assert.ok(out.open, "the open card is the task's open upload");
});

test("a long file name, or one made to read as another site, is cut in the card's title with an ellipsis, never its host: the card keeps to the chat's width and shows the host whole after the name, the file's row has the whole name as its tooltip, and the task's Needs you line puts the host first, so the directory's row, which cuts that line at its end, shows the host", async () => {
  await useMock();
  // The review's two names: one of 84 characters, and one that reads as
  // "Upload cv.pdf to bank.example?" before its real host.
  const long = "Scan_passport_and_visa_application_form_2026_12_20_page_01_of_04_final_co_signed.pdf";
  const crafted = `cv.pdf to bank.example? ${"_".repeat(120)}.pdf`;
  const out = await chrome(
    `
    ${CARD_SCENE}
    const task = seeded("Long names " + arg.run);
    const seen = [];
    try {
      await show(task);
      for (const name of arg.names) {
        const card = ask(task, [{ name, kind: "pdf", info: "1 page", thumb: null, size: 245 * 1024 }], { host: "evil.example" });
        const el = await until(() => cards().length === seen.length + 1 && cards().at(-1), "the card");
        const box = el.getBoundingClientRect();
        // "Upload {name} to {host}?": the title's two values, in order.
        const [shown, host] = el.querySelectorAll(".upload-title bdi");
        const inCard = node => {
          const r = node.getBoundingClientRect();
          return r.width > 0 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5;
        };
        const chat = pdoc().getElementById("messages");
        seen.push({
          nameInCard: inCard(shown),
          // Cut, not wrapped: one line box with a width of its own, narrower
          // than its words, ending in the ellipsis. (An inline box's
          // clientWidth is 0, so the widths alone pass for any inline name.)
          nameCut:
            shown.getClientRects().length === 1 &&
            shown.clientWidth > 0 &&
            shown.scrollWidth > shown.clientWidth &&
            pdoc().defaultView.getComputedStyle(shown).textOverflow === "ellipsis",
          host: host.textContent,
          hostInCard: inCard(host),
          sideways: chat.scrollWidth > chat.clientWidth,
          title: el.querySelector(".upload-title").textContent,
          tip: el.querySelector(".upload-file").title,
          needs: task.task.text,
        });
        // The task's Needs you line where it shows: the directory's row, one
        // line cut at its end (directory.css .asb-dir-rd). The host shows if
        // its range's box is inside the line's box.
        g.setMode("work");
        if (!g.directoryOpen) g.toggleDirectory();
        const rd = await until(() => {
          const x = g.directoryOpen && !V.drawer().hidden && V.row(task.uid)?.querySelector(".asb-dir-rd");
          return x && x.textContent === task.task.text && x;
        }, "the task's row with its Needs you line");
        const line = rd.getBoundingClientRect();
        const node = [...rd.childNodes].find(n => n.nodeType === 3);
        const at = node ? node.data.indexOf("evil.example") : -1;
        let hostShown = false;
        if (at >= 0) {
          const range = rd.ownerDocument.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + "evil.example".length);
          const r = range.getBoundingClientRect();
          hostShown = r.width > 0 && r.left >= line.left - 0.5 && r.right <= line.right + 0.5;
        }
        seen.at(-1).row = { text: rd.textContent, cut: rd.scrollWidth > rd.clientWidth, hostShown };
        g.toggleDirectory();
        A.settleUpload(task, card, "page_changed");
        await until(() => look(cards().at(-1)).state === "done", "the card to settle");
      }
      return seen;
    } finally {
      if (g.directoryOpen) g.toggleDirectory();
      A.removeTask(task);
    }
  `,
    { run, names: [long, crafted] }
  );
  assert.equal(long.length, 84);
  for (const [i, name] of [long, crafted].entries()) {
    const { title, tip, needs, row, ...look } = out[i];
    assert.deepEqual(look, { nameInCard: true, nameCut: true, host: "evil.example", hostInCard: true, sideways: false }, `the title for ${name.slice(0, 24)}`);
    assert.equal(title, `Upload ${name} to evil.example?`, "the title's words keep the whole name, for its label");
    assert.equal(tip, name, "the file's row: the whole name as its tooltip");
    // The host first, then the name cut so the line keeps to 100
    // characters: its first 71 and an ellipsis, in their isolates.
    const words = `Upload to \u2068evil.example\u2069: \u2068${name.slice(0, 71)}…\u2069`;
    assert.deepEqual(row, { text: words, cut: true, hostShown: true }, `the directory's row cuts the line at its end and shows the host: ${name.slice(0, 24)}`);
    assert.deepEqual([needs, Array.from(needs).length], [words, 100], "the Needs you line's words");
  }
});

test("the card's buttons arm 400 ms after it shows: an earlier click does nothing; Upload then runs the upload once and the card says where the files went; a second press takes nothing", async () => {
  await useMock();
  const out = await chrome(
    `
    ${CARD_SCENE}
    const task = seeded("Upload it " + arg.run);
    try {
      await show(task);
      let performed = 0;
      let release;
      const gate = new Promise(r => (release = r));
      // The early click comes in the same run as the look that finds the
      // buttons not armed yet, so the arming can't come between them however
      // slow this Zen is. A card this Zen first shows armed (a stall past the
      // 400 ms before the look) can't take an early click: it settles, and
      // another card comes.
      let card = null;
      let first = null;
      let early = null;
      for (let n = 1; n <= 5 && !early; n++) {
        card = ask(task, [FILES.photo], { perform: () => (performed++, gate) });
        const el = await until(() => cards().length === n && cards().at(-1), "the card");
        first = look(el).buttons;
        const upload = button(el, "upload");
        if (!upload.disabled) {
          A.settleUpload(task, card, "page_changed");
          await until(() => look(cards().at(-1)).state === "done", "the late card to settle");
          continue;
        }
        upload.click();
        await S.sleep(100);
        early = { performed, answer: card.answer };
      }
      if (!early) {
        throw new Error("no card was seen before its arming in 5 tries: this Zen stalled past 400 ms each time");
      }
      // This card's settling only, after any a stall made late.
      const mine = settled.length;
      await press(cards().at(-1), "upload");
      await until(() => look(cards().at(-1)).state === "uploading", "the card to upload");
      const uploading = look(cards().at(-1));
      const busyNeeds = task.task.why ?? null;
      // A second answer while it uploads, the phone's or the panel's.
      const again = await A.answerUpload(task, card, false);
      release();
      await until(() => look(cards().at(-1)).state === "done", "the upload to end");
      const done = look(cards().at(-1));
      const late = await A.answerUpload(task, card, true);
      return { first, early, uploading, busyNeeds, again, done, late, performed, settled: settled.slice(mine), after: { ...task.task } };
    } finally {
      A.removeTask(task);
    }
  `,
    { run }
  );
  assert.deepEqual(out.first, [
    ["Don't upload", true],
    ["Upload", true],
  ]);
  assert.deepEqual(out.early, { performed: 0, answer: null }, "a click before the buttons armed answered the card");
  assert.equal(out.uploading.result, "Uploading…");
  assert.deepEqual(out.uploading.buttons, []);
  assert.equal(out.again, false, "a second answer was taken while the card uploaded");
  // The host in an isolate of its own, as every value in the card's words.
  assert.equal(out.done.result, "Uploaded to \u2068visa.example\u2069.");
  assert.equal(out.done.answered, true);
  assert.equal(out.late, false, "an answer after the card settled was taken");
  assert.equal(out.performed, 1);
  assert.deepEqual(out.settled, [{ answer: "upload", why: null, detail: "" }]);
  assert.notEqual(out.after.why, "upload", "the settled card still made the task need the user");
});

test("Don't upload settles the card with nothing uploaded, and its line names the button as the button is set; each way a card ends with nothing uploaded has a line of its own", async () => {
  await useMock();
  const out = await chrome(
    `
    ${CARD_SCENE}
    const task = seeded("Don't " + arg.run);
    try {
      await show(task);
      let performed = 0;
      ask(task, [FILES.photo], { perform: async () => performed++ });
      await until(() => cards().length === 1, "the card");
      await press(cards()[0], "skip");
      await until(() => look(cards()[0]).state === "done", "the card to settle");
      const declined = look(cards()[0]);
      const lines = {};
      // The card the panel draws for the chat's n-th: once it's drawn.
      const nth = async n => until(() => cards().length === n && cards()[n - 1], "card " + n);
      let n = 1;
      for (const why of ["stopped", "ended", "quit", "page_changed", "closed", "chooser_gone", "page_code"]) {
        const card = ask(task, [FILES.pdf]);
        const el = await nth(++n);
        A.settleUpload(task, card, why);
        await until(() => look(el).state === "done", why);
        lines[why] = look(el).result;
      }
      // Upload pressed, and the page refused the files: the card says it in
      // its own words, the agent's note in the runtime's.
      const AS = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
      const refused = ask(task, [FILES.pdf], { perform: async () => { throw new Error("the file input is disabled now."); } });
      const failing = await nth(++n);
      await press(failing, "upload");
      await until(() => look(failing).state === "done", "the failing card to settle");
      lines.failed = look(failing).result;
      const note = AS.uploadedNote(refused);
      // A failure in the card's own words (the input layer's when zenius
      // lost the kept file) shows as it is.
      ask(task, [FILES.pdf], { perform: async () => { throw Object.assign(new Error(AS.UPLOAD_FAILED.gone), { why: "failed" }); } });
      const lost = await nth(++n);
      await press(lost, "upload");
      await until(() => look(lost).state === "done", "the lost card to settle");
      lines.lost = look(lost).result;
      // One the page went from, as the core says it at the click.
      ask(task, [FILES.pdf], { perform: async () => { throw Object.assign(new Error("page changed"), { why: "page_changed" }); } });
      const gone = await nth(++n);
      await press(gone, "upload");
      await until(() => look(gone).state === "done", "the gone card to settle");
      lines.goneAtClick = look(gone).result;
      return { declined, lines, note, performed, settled: settled.map(s => [s.answer, s.why]) };
    } finally {
      A.removeTask(task);
    }
  `,
    { run }
  );
  assert.equal(out.performed, 0, "Don't upload uploaded");
  assert.equal(out.declined.result, "Not uploaded: you said Don't upload.");
  assert.deepEqual(out.declined.labels, [["Don't upload", "label-ink"]]);
  assert.deepEqual(out.lines, {
    stopped: "Not uploaded: the task was stopped.",
    ended: "Not uploaded: the task ended.",
    quit: "Not uploaded: Zen quit before you answered.",
    page_changed: "Not uploaded: the page changed before you answered.",
    closed: "Not uploaded: the tab closed before you answered.",
    chooser_gone: "Not uploaded: the page's file chooser closed before you answered.",
    page_code: "Not uploaded: the agent ran its own code in the page before you answered.",
    failed: "Couldn't upload: \u2068zenius couldn't put the files in\u2069.",
    lost: "Couldn't upload: \u2068zenius no longer has the attached file\u2069.",
    goneAtClick: "Not uploaded: the page changed before you answered.",
  });
  assert.deepEqual(out.settled, [
    ["skip", null],
    ["cancelled", "stopped"],
    ["cancelled", "ended"],
    ["cancelled", "quit"],
    ["cancelled", "page_changed"],
    ["cancelled", "closed"],
    ["cancelled", "chooser_gone"],
    ["cancelled", "page_code"],
    ["upload", "failed"],
    ["upload", "failed"],
    ["upload", "page_changed"],
  ]);
  assert.match(out.note, /nothing was uploaded: Couldn't upload: the file input is disabled now\. Read the page again/, "the agent's note keeps the runtime's own words");
});

// The card takes only a trusted click on one of its armed buttons, as the
// problem report card does (feedback.test.mjs says why chrome's own clicks
// are trusted): code with a page's principal can't reach it at all.
test("code with a page's principal can't touch the card's buttons, and a click beside them answers nothing", async () => {
  await useMock();
  const out = await chrome(
    `
    ${CARD_SCENE}
    const task = seeded("Reach " + arg.run);
    try {
      await show(task);
      const card = ask(task, [FILES.photo]);
      await until(() => cards().length === 1, "the card");
      const el = cards()[0];
      await until(() => !button(el, "upload").disabled, "the buttons to arm");
      const sb = Cu.Sandbox("https://example.com", { wantXrays: true });
      const reach = {};
      for (const action of ["upload", "skip"]) {
        sb.target = button(el, action);
        try {
          reach[action] = Cu.evalInSandbox("target.click(); 'clicked'", sb);
        } catch (e) {
          reach[action] = "denied: " + String(e?.message ?? e);
        }
      }
      for (const part of [".upload-title", ".upload-files", ".upload-actions"]) {
        el.querySelector(part).click();
      }
      await S.sleep(100);
      return { reach, answer: card.answer, settled: [...settled] };
    } finally {
      A.removeTask(task);
    }
  `,
    { run }
  );
  for (const [action, result] of Object.entries(out.reach)) {
    assert.match(result, /^denied: Permission denied to access property "click"/, `code with a page's principal clicked ${action}`);
  }
  assert.equal(out.answer, null);
  assert.deepEqual(out.settled, []);
});

test("the user's Stop, the task's archive and its removal settle an open card with nothing uploaded; a card saved open comes back as Zen's quit left it", async () => {
  await useMock();
  const out = await chrome(
    `
    ${CARD_SCENE}
    const tasks = [];
    try {
      const a = seeded("Stop " + arg.run);
      tasks.push(a);
      await show(a);
      const stopped = ask(a, [FILES.photo]);
      A.cancel(a);
      const b = seeded("Archive " + arg.run);
      tasks.push(b);
      const archived = ask(b, [FILES.photo]);
      A.archiveTask(b);
      const c = seeded("Remove " + arg.run);
      const removed = ask(c, [FILES.photo]);
      A.removeTask(c);
      const d = seeded("Saved " + arg.run);
      tasks.push(d);
      const open = ask(d, [FILES.photo, FILES.pdf], { frameOf: "travel.example" });
      const saved = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs").serializeMessage(open);
      return {
        stopped: [stopped.answer, stopped.why],
        archived: [archived.answer, archived.why],
        removed: [removed.answer, removed.why],
        saved,
        settled: settled.map(s => [s.answer, s.why]),
      };
    } finally {
      for (const t of tasks) A.removeTask(t);
    }
  `,
    { run }
  );
  assert.deepEqual(out.stopped, ["cancelled", "stopped"]);
  assert.deepEqual(out.archived, ["cancelled", "ended"]);
  assert.deepEqual(out.removed, ["cancelled", "ended"]);
  assert.deepEqual(out.saved, {
    role: "upload",
    files: [
      { name: "passport.jpg", kind: "image", info: "1200×800", thumb: out.saved.files[0].thumb, size: 345678 },
      { name: "cv.pdf", kind: "pdf", info: "2 pages", thumb: null, size: 2.5 * 1024 * 1024 },
    ],
    host: "visa.example",
    frameOf: "travel.example",
    answer: "cancelled",
    why: "quit",
    detail: "",
  });
  assert.match(out.saved.files[0].thumb, /^data:image\/png;base64,/);
});

// The renders' scene (tests/fixtures/agent-sidebar/scene-upload.js), as
// chrome.mjs runs it before shots.mjs: it builds and the cards draw.
test("the upload card's render scene builds: the shown task's open card follows its open permission card, the frame task's card has its frame line, its steps and its strip line, and each settled line shows", async () => {
  await useMock();
  const scene = readFileSync(join(FIX, "scene-upload.js"), "utf8");
  let spaces = [];
  let out;
  try {
    out = await chrome(
      `
      const A = win.ucAgentSidebar.AgentService;
      const built = await (async () => { ${scene} })();
      const tasks = built.tasks.map(uid => A.tasks.get(uid));
      try {
        const pdoc = V.pdoc();
        await S.until(() => pdoc.querySelector(".msg.upload[data-state=open]"), 5000);
        const order = [...pdoc.querySelectorAll(".msg.permission, .msg.upload")].map(el => el.classList.contains("upload") ? "upload" : "permission");
        const title = pdoc.querySelector(".msg.upload .upload-title").textContent;
        const lines = m => m.messages.filter(x => x.role === "upload").map(x => [x.answer, x.why]);
        // The frame task's steps, as the panel draws them.
        win.ucAgentSidebar.showTask(tasks[1]);
        await S.until(() => win.ucAgentSidebar.currentTask === tasks[1] && pdoc.querySelector(".step .script-line"), 5000);
        const steps = [...pdoc.querySelectorAll("#messages .step")].map(el => [
          el.dataset.status,
          el.querySelector(".label")?.textContent ?? null,
          [...el.querySelectorAll(".script-line .ext-text")].map(x => x.textContent),
        ]);
        const strip = win.document.getElementById("zenius-agents-strip");
        await S.until(() => (strip?.getAttribute("title") ?? "").includes("needs your OK to upload"), 5000);
        return {
          shown: built.shown,
          spaces: built.spaces,
          order,
          title,
          needs: { ...tasks[0].task },
          frameNeeds: { ...tasks[1].task },
          frame: tasks[1].messages.find(m => m.role === "upload").frameOf,
          steps,
          strip: strip?.getAttribute("title")?.split("\\n") ?? [],
          settled: lines(tasks[2]),
          settledSteps: tasks[2].messages.filter(m => m.role === "tool").map(m => m.lines.map(l => l.text)),
        };
      } finally {
        for (const t of tasks) A.removeTask(t);
      }
    `,
      { run }
    );
    spaces = out.spaces;
  } finally {
    // The frame task's zenius task ends with the scene's test.
    for (const space of spaces) {
      await h.call("spaces.finish", { space, keep: "all" }).catch(() => {});
    }
  }
  assert.equal(out.shown, "Visa form");
  assert.deepEqual(out.order, ["permission", "upload"]);
  assert.equal(out.title, "Upload passport-photo.jpg to visa.example?");
  assert.equal(out.needs.why, "permission", "the open permission card comes first in the task's Needs you");
  assert.deepEqual([out.frameNeeds.why, out.frameNeeds.text], ["upload", "Upload to \u2068upload.jobboard.example\u2069: 2 files"], "the frame task's Needs you is its card");
  assert.deepEqual(out.steps, [
    ["failed", 'Run a script: "Attach the CV and the cover letter"', ['Ask to upload 2 attached files to "Documents"']],
    ["done", "Wait for the user's answer to the upload", []],
  ]);
  assert.ok(out.strip.includes("\u2068Job application\u2069 needs your OK to upload"), JSON.stringify(out.strip));
  assert.deepEqual(out.settledSteps, [['Ask to upload 1 attached file to "Passport photo"', "Ask to upload 1 attached file"]]);
  assert.equal(out.frame, "careers.example");
  assert.deepEqual(out.settled, [
    ["upload", null],
    ["skip", null],
    ["cancelled", "stopped"],
    ["cancelled", "ended"],
    ["cancelled", "page_changed"],
    ["upload", "failed"],
  ]);
});
