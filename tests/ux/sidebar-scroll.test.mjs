// zenius's agent sidebar (docs/agent-sidebar.md), headless: where the chat's
// view goes. A message the user sends takes the chat to its end, and the view
// follows the answer from there; the view's own moves aren't the user's
// scroll; the user's scroll up mid-answer stays put, a slow trackpad's and a
// small wheel's too; and each other way to send takes the chat to its end.
// The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chrome, h, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

test("a message the user sends takes the chat to its end, even from an earlier answer they scrolled up to, and the view follows the answer from there, while they type the next one too: Enter with the agent idle, and Enter that queues while it answers; scrolled up mid-answer, it stays put", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const g = win.ucAgentSidebar, A = g.AgentService;
    const doc = S.panelDoc();
    const pwin = doc.defaultView;
    const $ = id => doc.getElementById(id);
    const m = $("messages");
    const { atEnd, frames, type } = V;
    const enter = text => {
      type(text);
      $("input").dispatchEvent(new pwin.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    };
    const conv = await g.newTask();
    const words = () => conv.messages.findLast(msg => msg.role === "assistant")?.text ?? "";
    // While the answer streams: at each change of the chat's height, is the
    // view at its end? It watches for ms, and on, up to 3 s, until it has
    // seen a change: the mock's SLOW answer gains a line only every half
    // second to a second, by the panel's width.
    const watch = async ms => {
      const seen = [];
      let height = m.scrollHeight;
      const start = Date.now();
      while (Date.now() - start < ms || (!seen.length && Date.now() - start < 3000)) {
        await S.sleep(50);
        if (m.scrollHeight !== height) {
          height = m.scrollHeight;
          seen.push(atEnd());
        }
      }
      return seen;
    };
    const res = {};
    try {
      // Earlier answers, screens of them.
      for (let i = 0; i < 20; i++) {
        conv.push({ role: "user", text: "Earlier question " + i, selection: "", files: [], attachments: [] });
        conv.push({ role: "assistant", text: ("An earlier answer, part " + i + ". ").repeat(16), state: "done" });
      }
      await S.until(() => m.scrollHeight > m.clientHeight * 4, 5000);
      // Up to an earlier answer, then Enter with the agent idle.
      m.scrollTop = 0;
      await frames(3);
      res.up = { top: m.scrollTop, atEnd: atEnd() };
      enter("SLOW first");
      await S.until(() => conv.busy && atEnd() && [...doc.querySelectorAll(".msg.user")].at(-1)?.textContent.includes("SLOW first"), 5000);
      res.sent = atEnd();
      await S.until(() => words().startsWith("word"), 10000);
      res.streamed = await watch(1000);
      // The next message, typed as the answer streams: the box grows.
      type("Line 1\\nLine 2\\nLine 3\\nLine 4\\nLine 5\\nLine 6");
      res.typing = await watch(1000);
      // Scrolled up mid-answer: it stays where the user put it.
      m.scrollTop = 0;
      await frames(2);
      const before = words().length;
      await S.until(() => words().length > before + 5, 5000);
      await frames(2);
      res.stayed = { top: m.scrollTop, atEnd: atEnd() };
      // Enter while it answers: the message waits in the queue, and the view goes to the end.
      enter("And the second part?");
      await S.until(() => conv.queue.length === 1, 3000);
      await frames(2);
      res.queued = { queue: conv.queue.length, row: !$("queue").hidden, atEnd: atEnd() };
      res.queuedStream = await watch(1000);
      res.busy = conv.busy;
      return res;
    } finally {
      A.cancel(conv);
      await S.until(() => !conv.busy, 10000);
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  assert.deepEqual(out.up, { top: 0, atEnd: false }, "scrolled up to an earlier answer");
  assert.equal(out.sent, true, "Enter takes the chat to its end");
  // The mock's SLOW grows its answer a line about every second.
  assert.ok(out.streamed.length >= 1 && out.streamed.every(Boolean), `the answer streams in at the end: ${JSON.stringify(out.streamed)}`);
  assert.ok(out.typing.length >= 1 && out.typing.every(Boolean), `and stays there as the box grows with the next message: ${JSON.stringify(out.typing)}`);
  assert.deepEqual(out.stayed, { top: 0, atEnd: false }, "scrolled up mid-answer, it stays put");
  assert.deepEqual(out.queued, { queue: 1, row: true, atEnd: true }, "Enter that queues takes it to the end too");
  assert.ok(out.queuedStream.length >= 1 && out.queuedStream.every(Boolean), `and it follows the answer from there: ${JSON.stringify(out.queuedStream)}`);
  assert.equal(out.busy, true, "all of it while the first answer ran");
});

// A task's chat with screens of earlier answers, on the mock (the observe layer's
// review of the follow): whether the view is at the chat's end, and what it
// is at each change of the chat's height as an answer streams.
const FOLLOW = `
  await S.openPanel();
  const g = win.ucAgentSidebar, A = g.AgentService;
  const doc = S.panelDoc();
  const pwin = doc.defaultView;
  const $ = id => doc.getElementById(id);
  const m = $("messages");
  const { atEnd, frames, type } = V;
  const ACCEL = Services.appinfo.OS === "Darwin" ? { metaKey: true } : { ctrlKey: true };
  const press = (keys = {}) => $("input").dispatchEvent(new pwin.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...keys }));
  const enter = (text, keys = {}) => {
    type(text);
    press(keys);
  };
  const conv = await g.newTask();
  const words = () => conv.messages.findLast(msg => msg.role === "assistant")?.text ?? "";
  const watch = async ms => {
    const seen = [];
    let height = m.scrollHeight;
    for (const end = Date.now() + ms; Date.now() < end; ) {
      await S.sleep(50);
      if (m.scrollHeight !== height) {
        height = m.scrollHeight;
        seen.push(atEnd());
      }
    }
    return seen;
  };
  const earlier = async () => {
    for (let i = 0; i < 20; i++) {
      conv.push({ role: "user", text: "Earlier question " + i, selection: "", files: [], attachments: [] });
      conv.push({ role: "assistant", text: ("An earlier answer, part " + i + ". ").repeat(16), state: "done" });
    }
    await S.until(() => m.scrollHeight > m.clientHeight * 4, 5000);
  };
  const stop = async () => {
    A.cancel(conv);
    await S.until(() => !conv.busy, 10000);
    type("");
  };
`;

test("the view's own moves up aren't the user's scroll: a message of several lines sent from the end, whose box empties as it goes, and an edited question, which cuts the chat short, keep the view on the answer as it streams, while the next message grows the box; the user's own scroll of 60 px up mid-answer stays put", async () => {
  await useMock();
  const out = await chrome(`${FOLLOW}
    // The next message, typed as the answer streams: the box grows five lines.
    const NEXT = "Next 1\\nNext 2\\nNext 3\\nNext 4\\nNext 5\\nNext 6";
    const res = {};
    try {
      await earlier();
      // Seven lines from the end: the box empties as the message goes, so the
      // chat's area grows and the view moves up as far as its new end.
      type("Line 1\\nLine 2\\nLine 3\\nLine 4\\nLine 5\\nLine 6\\nSLOW multi");
      await frames(3);
      m.scrollTop = m.scrollHeight;
      await frames(3);
      const box = $("input").clientHeight;
      press();
      await S.until(() => words().startsWith("word"), 10000);
      res.box = box - $("input").clientHeight;
      res.stream = await watch(1200);
      type(NEXT);
      res.typing = await watch(1500);
      await stop();
      // An earlier question, edited where the user scrolled up to it: the chat
      // is cut short after it, so its end moves up.
      const q = [...m.querySelectorAll(".msg.user")].find(el => el.textContent.includes("Earlier question 15"));
      m.scrollTop += q.getBoundingClientRect().top - m.getBoundingClientRect().top;
      await frames(3);
      res.editFrom = atEnd();
      q.querySelector('.actions button[data-action="edit"]').click();
      const editor = await S.until(() => q.querySelector(".editor textarea"), 3000);
      editor.value = "SLOW edited";
      q.querySelector(".editor .send").click();
      await S.until(() => conv.busy && words().startsWith("word"), 15000);
      await frames(2);
      res.edited = { questions: conv.messages.filter(msg => msg.role === "user").length, atEnd: atEnd() };
      res.editStream = await watch(1200);
      type(NEXT);
      res.editTyping = await watch(1500);
      await stop();
      // A line from the end, then the user's own scroll of 60 px up as the answer streams.
      type("SLOW again");
      await frames(3);
      m.scrollTop = m.scrollHeight;
      await frames(3);
      const answers = () => conv.messages.filter(msg => msg.role === "assistant").length;
      const n = answers();
      press();
      await S.until(() => conv.busy && answers() > n && words().split(" ").length > 3, 10000);
      await frames(2);
      const top = m.scrollTop;
      m.scrollTop = top - 60;
      await frames(2);
      const before = words().length;
      await S.until(() => words().length > before + 10, 5000);
      await frames(2);
      res.modest = { moved: Math.round(top - m.scrollTop), atEnd: atEnd() };
      return res;
    } finally {
      await stop();
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  assert.ok(out.box > 40, `the box empties as the message goes: ${out.box} px`);
  assert.ok(out.stream.length >= 1 && out.stream.every(Boolean), `the answer streams in at the end: ${JSON.stringify(out.stream)}`);
  assert.ok(out.typing.length >= 1 && out.typing.every(Boolean), `and stays there as the next message grows the box: ${JSON.stringify(out.typing)}`);
  assert.equal(out.editFrom, false, "scrolled up to the question to edit");
  assert.deepEqual(out.edited, { questions: 16, atEnd: true }, "the edit cuts the chat after its question, and the view goes to the end");
  assert.ok(out.editStream.length >= 1 && out.editStream.every(Boolean), `the edit's answer streams in at the end: ${JSON.stringify(out.editStream)}`);
  assert.ok(out.editTyping.length >= 1 && out.editTyping.every(Boolean), `and stays there as the next message grows the box: ${JSON.stringify(out.editTyping)}`);
  assert.deepEqual(out.modest, { moved: 60, atEnd: false }, "the user's own scroll of 60 px up mid-answer stays where they put it");
});

test("the user's own scroll of 60 px up mid-answer stays put, though its scroll event comes only at the next frame: when the panel draws the answer before that event, and when the event also carries the view's own move down to the answer's new end", async () => {
  await useMock();
  const out = await chrome(`${FOLLOW}
    // The panel draws the answer in a frame callback (renderMessages), and a
    // scroll's event comes at the next frame's start. So a drawing can come
    // between a scroll and its event, as when the scroll is made in an
    // earlier callback of the same frame. The test holds a drawing to run it
    // there.
    const raf = pwin.requestAnimationFrame;
    const held = [];
    const hold = () => {
      pwin.requestAnimationFrame = cb => (cb.name === "renderMessages" ? (held.push(cb), 0) : raf.call(pwin, cb));
    };
    const release = () => {
      pwin.requestAnimationFrame = raf;
      for (const cb of held.splice(0)) {
        cb(pwin.performance.now());
      }
    };
    const answers = () => conv.messages.filter(msg => msg.role === "assistant").length;
    // A line sent from the end: the view follows the answer as it streams.
    const ask = async text => {
      type(text);
      await frames(3);
      m.scrollTop = m.scrollHeight;
      await frames(3);
      const n = answers();
      press();
      await S.until(() => conv.busy && answers() > n && words().split(" ").length > 3, 10000);
      await frames(2);
    };
    // Where the view is once more of the answer has come and been drawn.
    const later = async top => {
      const before = words().length;
      await S.until(() => words().length > before + 10, 5000);
      await frames(2);
      return { moved: Math.round(top - m.scrollTop), atEnd: atEnd() };
    };
    const res = {};
    try {
      await earlier();
      // The user scrolls up, and the panel draws the answer before the event.
      await ask("SLOW first");
      hold();
      await S.until(() => held.length, 5000);
      let top = m.scrollTop;
      m.scrollTop = top - 60;
      release();
      res.drawnFirst = await later(top);
      await stop();
      // A drawing of several lines at once takes the view down to the new
      // end, and the user scrolls up from there before the event: one event
      // carries both moves.
      await ask("SLOW again");
      hold();
      await S.until(() => held.length, 5000);
      const drawn = words().length;
      await S.until(() => words().length > drawn + 250, 10000);
      const end = m.scrollTop;
      release();
      top = m.scrollTop;
      res.down = Math.round(top - end);
      m.scrollTop = top - 60;
      res.together = await later(top);
      return res;
    } finally {
      // A held drawing holds every later one (renderTimer): run it.
      release();
      await stop();
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  assert.deepEqual(out.drawnFirst, { moved: 60, atEnd: false }, "drawn before the scroll's event, the answer leaves the view where the user put it");
  assert.ok(out.down > 60, `the drawing took the view down more than the user's scroll: ${out.down} px`);
  assert.deepEqual(out.together, { moved: 60, atEnd: false }, "one scroll event for the view's move down and the user's up leaves the view where the user put it");
});

// A trackpad's slow scroll over the chat: wheel(dy, n) sends n pixel deltas
// of dy, one a frame, from a device that has no lines. Needs m, pwin and
// frames, as FOLLOW has them.
const WHEEL = `
  const wheel = async (dy, n) => {
    const utils = pwin.windowUtils;
    const box = m.getBoundingClientRect();
    for (let i = 0; i < n; i++) {
      utils.sendWheelEvent(box.left + box.width / 2, box.top + box.height / 2, 0, dy, 0, pwin.WheelEvent.DOM_DELTA_PIXEL, 0, 0, 0, utils.WHEEL_EVENT_CAUSED_BY_PIXEL_ONLY_DEVICE | utils.WHEEL_EVENT_CAUSED_BY_NO_LINE_OR_PAGE_DELTA_DEVICE);
      await frames(1);
    }
    // A pixel scroll animates for a few frames.
    await frames(12);
  };
`;

test("a slow trackpad scroll up mid-answer stays put: wheel events a frame, under 40 px between two drawings of the streaming answer, move the view up as far as with nothing drawing, and it stays there as the answer goes on, until a scroll back down to the end", async () => {
  await useMock();
  const out = await chrome(`${FOLLOW}${WHEEL}
    const answers = () => conv.messages.filter(msg => msg.role === "assistant").length;
    const res = {};
    try {
      await earlier();
      // With nothing drawing, from the end.
      m.scrollTop = m.scrollHeight;
      await frames(3);
      let top = m.scrollTop;
      await wheel(-2, 20);
      res.idle = Math.round(top - m.scrollTop);
      // As the answer streams, from its end: the view follows it.
      type("SLOW trackpad");
      await frames(3);
      m.scrollTop = m.scrollHeight;
      await frames(3);
      const n = answers();
      press();
      await S.until(() => conv.busy && answers() > n && words().split(" ").length > 3, 10000);
      await frames(2);
      top = m.scrollTop;
      await wheel(-2, 60);
      const left = m.scrollTop;
      const before = words().length;
      await S.until(() => words().length > before + 10, 5000);
      await frames(2);
      res.streaming = { up: Math.round(top - left), stayed: Math.round(m.scrollTop - left), atEnd: atEnd() };
      // Back down to the end: the view keeps to it again.
      await wheel(10, 40);
      const back = words().length;
      await S.until(() => words().length > back + 10, 5000);
      await frames(2);
      res.back = atEnd();
      return res;
    } finally {
      await stop();
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  // Under 40 px between two drawings, 0.1 s apart (the mock's words): 20
  // events go less than 100 px with nothing drawing. A pixel delta scrolls
  // 1 to 1 on a Mac and 2 to 1 on Linux, so 40 px there and 80 px here; the
  // floor leaves the Mac room.
  assert.ok(out.idle >= 30 && out.idle < 100, `with nothing drawing, 20 events move the view up, less than 40 px in 6 frames: ${out.idle} px`);
  assert.ok(out.streaming.up >= out.idle * 2.5, `as the answer streams, 60 events move the view up as far: ${out.streaming.up} px, ${out.idle} px for 20 with nothing drawing`);
  assert.deepEqual({ stayed: out.streaming.stayed, atEnd: out.streaming.atEnd }, { stayed: 0, atEnd: false }, "and it stays there as the answer goes on");
  assert.equal(out.back, true, "scrolled back down to the end, the view keeps to it again as the answer goes on");
});

// What the chat keeps of a wheel scroll up, a task another agent drives keeps
// too: its view took each new step at its end by position alone.
test("a task another agent drives keeps a small wheel scroll up too: a new step keeps its view at its end, and after the user's wheel up of a few pixels, under 40 px from the end, the next step leaves the view where they put it", async () => {
  const { id } = await h.createSpace({ name: `UI wheel ${run}`, source: { terminal: "laptop/t5x", agent: "Claude Code" } });
  const goto = n => h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?wheel=${n}` });
  // The task's view once it shows `n` steps. Opening the task it shows
  // already changes nothing (the panel's show).
  const view = (n, code, more = {}) =>
    chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      const A = g.AgentService;
      const doc = S.panelDoc();
      const pwin = doc.defaultView;
      const m = doc.getElementById("messages");
      const { atEnd, frames } = V;
      ${WHEEL}
      A.syncExternalSoon();
      await S.until(() => A.externalTasks()?.ofSpace(arg.id), 10000);
      g.openTask("ext-" + arg.id);
      await S.until(() => doc.querySelectorAll(".ext-steps > .ext-step").length >= arg.n, 10000);
      await frames(2);
      ${code}
    `,
      { id, n, ...more }
    );
  try {
    for (let i = 0; i < 40; i++) {
      await goto(i);
    }
    const first = await view(
      40,
      `
      m.scrollTop = m.scrollHeight;
      await frames(3);
      return { scrollable: m.scrollHeight > m.clientHeight + 100, atEnd: atEnd() };
    `
    );
    await goto(40);
    const nudged = await view(
      41,
      `
      const kept = atEnd();
      // Six events of 2 px: 12 px on a Mac, where a pixel delta scrolls 1 to
      // 1, and 24 px on Linux, at 2 to 1. Either way under the panel's 40 px
      // and well clear of atEnd's 2 px.
      await wheel(-2, 6);
      return { kept, top: m.scrollTop, fromEnd: Math.round(m.scrollHeight - m.clientHeight - m.scrollTop) };
    `
    );
    await goto(41);
    const after = await view(42, `return { moved: Math.round(arg.top - m.scrollTop), atEnd: atEnd() };`, { top: nudged.top });
    assert.deepEqual(first, { scrollable: true, atEnd: true }, "the task's steps fill more than its view, which is at its end");
    assert.equal(nudged.kept, true, "a new step keeps the view at its end");
    assert.ok(nudged.fromEnd >= 6 && nudged.fromEnd < 40, `the wheel took the view up, at least 6 px and under 40 px from the end: ${nudged.fromEnd} px`);
    assert.deepEqual(after, { moved: 0, atEnd: false }, "the next step leaves the view where the user put it");
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] });
  }
});

test("each other way to send takes the chat to its end from an earlier answer the user scrolled up to, and the agent's words after it show there: Steer (Ctrl+Enter, ⌘Enter on a Mac) as the agent answers, a queued message's Steer, and an answer to the agent's ask, by a click on its card, or by words in the box, which may answer only its first question", async () => {
  await useMock();
  const out = await chrome(`${FOLLOW}
    const card = () => [...m.querySelectorAll(".msg.ask")].at(-1);
    const ask = () => conv.messages.findLast(msg => msg.role === "ask");
    const outcomes = () => conv.messages.filter(msg => msg.role === "assistant" && msg.text.startsWith("ask outcome: ")).length;
    // The user scrolls up to the chat's first answer, where the view then stays.
    const up = async () => {
      m.scrollTop = 0;
      await frames(3);
      return m.scrollTop === 0 && !atEnd();
    };
    const res = {};
    try {
      await earlier();
      // Steer as the agent answers.
      enter("SLOW first");
      await S.until(() => conv.busy && words().startsWith("word"), 10000);
      res.steer = { up: await up() };
      enter("Look at the second part", ACCEL);
      await frames(2);
      res.steer.sent = atEnd();
      await S.until(() => !conv.busy && words() === "Steered: Look at the second part", 15000);
      await frames(2);
      res.steer.after = atEnd();
      // A queued message's Steer.
      enter("SLOW second");
      await S.until(() => conv.busy && words().startsWith("word"), 10000);
      enter("And the third?");
      await S.until(() => conv.queue.length === 1, 3000);
      res.row = { up: await up() };
      $("queue-list").firstElementChild.querySelector("button.pill").click();
      await frames(2);
      res.row.sent = atEnd();
      await S.until(() => !conv.busy && words() === "Steered: And the third?", 15000);
      await frames(2);
      res.row.after = atEnd();
      // The agent's ask, answered by a click on its card.
      enter("ASKFORM");
      await S.until(() => card()?.querySelector(".ask-opt"), 10000);
      res.click = { up: await up() };
      [...card().querySelectorAll(".ask-opt")].find(b => b.querySelector(".label").textContent === "Uji").click();
      await frames(2);
      res.click.sent = atEnd();
      await S.until(() => !conv.busy && outcomes() === 1, 10000);
      await frames(2);
      res.click.after = atEnd();
      // An ask of two questions, answered by words in the box: the first words
      // fill its first question, and the next ones answer the second and send it.
      enter("ASKMULTI");
      await S.until(() => card()?.querySelectorAll(".ask-q").length === 2, 10000);
      res.words = { up: await up() };
      enter("Kobe");
      await frames(2);
      res.words.first = atEnd() && ask().answer === null;
      res.words.up = res.words.up && (await up());
      enter("Tea");
      await frames(2);
      res.words.sent = atEnd();
      await S.until(() => !conv.busy && outcomes() === 2, 10000);
      await frames(2);
      res.words.after = atEnd();
      return res;
    } finally {
      await stop();
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  assert.deepEqual(out.steer, { up: true, sent: true, after: true }, "Steer");
  assert.deepEqual(out.row, { up: true, sent: true, after: true }, "a queued message's Steer");
  assert.deepEqual(out.click, { up: true, sent: true, after: true }, "an answer by a click on the ask's card");
  assert.deepEqual(out.words, { up: true, first: true, sent: true, after: true }, "an answer by words in the box: the first of its two questions, then the second");
});

test("a queued message the user takes back into the box (its row's Edit) doesn't move the view: at the chat's end it stays there as the box grows with the message, and follows the answer on, with no send since the chat was shown; up at an earlier answer it stays put; and the box shows the caret's line, the last of a message longer than the box", async () => {
  await useMock();
  const out = await chrome(`${FOLLOW}
    const LINES = 30;
    const LONG = Array.from({ length: LINES }, (_, i) => "Take back " + (i + 1)).join("\\n");
    // Whether the box shows the message's last line, where the caret is: its
    // words, not the leading over and under them.
    const caretShows = () => {
      const box = $("input");
      const style = pwin.getComputedStyle(box);
      const line = parseFloat(style.lineHeight);
      const lead = (line - parseFloat(style.fontSize)) / 2;
      const end = parseFloat(style.paddingTop) + LINES * line;
      return { at: [box.selectionStart, box.selectionEnd].every(n => n === LONG.length), cut: box.scrollHeight > box.clientHeight + line, shows: box.scrollTop <= end - line + lead && box.scrollTop + box.clientHeight >= end - lead };
    };
    const edit = () => $("queue-list").firstElementChild.querySelector("button.edit").click();
    const queued = async text => {
      enter(text);
      await S.until(() => conv.queue.length === 1, 3000);
    };
    const res = {};
    try {
      await earlier();
      enter("SLOW first");
      await S.until(() => conv.busy && words().startsWith("word"), 10000);
      await queued(LONG);
      // Shown again, from Chat: at its end, following no send of the user's.
      g.setMode("chat");
      await S.until(() => doc.documentElement.dataset.mode === "chat", 5000);
      g.showTask(conv);
      await S.until(() => V.conv() === conv && !$("queue").hidden, 5000);
      await frames(3);
      const height = $("input").clientHeight;
      res.end = { before: atEnd() };
      edit();
      await frames(3);
      res.end.grew = $("input").clientHeight - height;
      res.caret = caretShows();
      res.end.after = atEnd();
      res.end.stream = await watch(1500);
      res.busy = conv.busy;
      await stop();
      // Up at an earlier answer as the user presses Edit.
      enter("SLOW second");
      await S.until(() => conv.busy && words().startsWith("word"), 10000);
      await queued(LONG);
      m.scrollTop = 0;
      await frames(3);
      edit();
      await watch(1000);
      res.up = { top: m.scrollTop, box: $("input").value === LONG };
      return res;
    } finally {
      await stop();
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  const all = JSON.stringify(out);
  assert.equal(out.end.before, true, all);
  assert.ok(out.end.grew > 80, `the box grew with the message: ${all}`);
  assert.equal(out.end.after, true, `at the chat's end, the view stays there: ${all}`);
  assert.ok(out.end.stream.length >= 1 && out.end.stream.every(Boolean), `and follows the answer from there: ${all}`);
  assert.equal(out.busy, true, "all of it while the answer ran");
  assert.deepEqual(out.caret, { at: true, cut: true, shows: true }, `the caret's line shows in the box: ${all}`);
  assert.deepEqual(out.up, { top: 0, box: true }, "scrolled up, it stays put");
});
