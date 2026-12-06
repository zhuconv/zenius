// zenius's agent sidebar (docs/agent-sidebar.md), headless: while the agent
// works. Enter queues a message, which goes out when the turn ends; Steer
// sends one into the running turn, or stops a turn that can't take it first;
// a request for permission; Stop and a failed turn put what waits back in the
// box; and the agent's own question as Needs you's card, a password or a code
// among them. The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  ASK_LOOK,
  ASK_STUB,
  chrome,
  lastLine,
  ownMock,
  PREF,
  PREF_UNKNOWN,
  received,
  startSidebar,
  STEER_PANEL,
  stopSidebar,
  turnsOf,
  useMock,
  www,
} from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// --- Queue and steer --------------------------------------------------------
// While the agent works, Enter queues a message, which goes out when the
// turn ends; Steer sends one into the running turn at once.
// Both adapters take `_session/steering` (claude-agent-acp 0.107.0,
// codex-acp 2.6.0); for an agent that doesn't, a steer stops the turn and
// goes next. After a Stop or a failed turn, what waits goes back into the box.

// The chat on a test's mock, and the transcript as roles and words: a SLOW
// answer is "words", an echo is "Echo: <question>".
const STEER_CHAT = `
  const A = win.ucAgentSidebar.AgentService;
  Services.prefs.setBoolPref(${JSON.stringify(PREF_UNKNOWN)}, true);
  Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg.file);
  await A.loadConfig();
  const conv = arg.kind === "work" ? A.createTask({ harness: arg.id }) : A.createConversation("chat");
  conv.harness = arg.id;
  const words = () => conv.messages.filter(m => m.role === "assistant").at(-1)?.text ?? "";
  const shape = () => conv.messages.map(m => ({
    role: m.role,
    text: m.role === "assistant" ? (m.text.startsWith("word0") ? "words" : m.text.replace(/ \\| (resources|model)=.*$/s, "")) : m.role === "permission" ? m.title : m.text,
    ...(m.steered ? { steered: true } : {}),
    ...(m.unsent ? { unsent: true } : {}),
  }));
  const until = (fn, ms) => S.until(fn, ms);
`;
const FILE = { name: "notes.txt", kind: "text", info: "1 KB", uri: "file:///tmp/notes.txt", text: "hello", truncated: false };

test("while the agent works, a queued message goes out when the turn ends, in order, in the same session, with its tab's page as it is then (none once its tab is gone); one taken out never goes; with the agent idle, a queued one goes at once", async () => {
  const { file, log } = ownMock("queue");
  const out = await chrome(`${STEER_CHAT}
    const events = [];
    const off = conv.subscribe(change => change.type === "queue" && events.push(conv.queue.map(m => m.question).join(",")));
    try {
      const first = A.send(conv, { question: "SLOW one" });
      await until(() => words().startsWith("word0"), 10000);
      let pageCalls = 0;
      A.enqueue(conv, { question: "two", page: () => (pageCalls++, null), attachments: [arg.FILE] });
      const three = A.enqueue(conv, { question: "three" });
      A.enqueue(conv, { question: "four", page: () => { throw new Error("its tab is gone"); } });
      const row = { ...conv.queue[0], page: typeof conv.queue[0].page };
      const callsWhileQueued = pageCalls;
      A.dequeue(conv, three.id);
      await first;
      await until(() => !conv.busy && !conv.queue.length && conv.messages.filter(m => m.role === "assistant").length >= 3, 30000);
      const idle = A.enqueue(conv, { question: "five" });
      await until(() => !conv.busy && conv.messages.filter(m => m.role === "assistant").length >= 4, 10000);
      return { row, callsWhileQueued, pageCalls, events, idle, queue: conv.queue.length, shape: shape(), session: conv.sessionId };
    } finally {
      off();
      A.forget(conv);
    }`, { file, id: "queue", kind: "chat", FILE });
  const prompts = turnsOf(log).filter(m => m.method === "session/prompt");
  assert.deepEqual(prompts.map(lastLine), ["SLOW one", "two", "four", "five"], "in order, without the one taken out");
  assert.ok(prompts.every(p => p.params.sessionId === out.session), "one session");
  assert.equal(prompts[1].params.prompt.filter(b => b.type === "resource").length, 1, "with its file");
  assert.deepEqual({ id: typeof out.row.id, question: out.row.question, selection: out.row.selection, files: out.row.files, page: out.row.page }, {
    id: "number",
    question: "two",
    selection: "",
    files: [{ name: "notes.txt", kind: "text", info: "1 KB" }],
    page: "function",
  }, "a queued row's fields");
  assert.equal(out.callsWhileQueued, 0, "the page isn't read while the message waits");
  assert.equal(out.pageCalls, 1, "it's read as the message goes out");
  assert.deepEqual(out.events.slice(0, 4), ["two", "two,three", "two,three,four", "two,four"], "{type: 'queue'} on each change");
  assert.equal(out.idle, null, "with the agent idle, it went at once");
  assert.equal(out.queue, 0);
  assert.deepEqual(out.shape, [
    { role: "user", text: "SLOW one" },
    { role: "assistant", text: "words" },
    { role: "user", text: "two" },
    { role: "assistant", text: "Echo: two" },
    { role: "user", text: "four" },
    { role: "assistant", text: "Echo: four" },
    { role: "user", text: "five" },
    { role: "assistant", text: "Echo: five" },
  ]);
  await useMock();
});

test("Steer, with an agent that steers (_session/steering): the message goes into the running turn at once and shows where it was sent; the answer it cut closes, its words still on their way (its messageId) go on in it, above the steer, and the agent's next message goes in a new one; one turn, no Stop; with the agent idle, a steer is a question", async () => {
  const { file, log } = ownMock("steer");
  const out = await chrome(`${STEER_CHAT}
    try {
      const first = A.send(conv, { question: "SLOW one" });
      await until(() => words().startsWith("word0"), 10000);
      const cut = conv.current;
      const atSteer = cut.text;
      await A.steer(conv, { question: "Go left" });
      const mid = { busy: conv.busy, cut: cut.state, current: conv.current, queue: conv.queue.length };
      await first;
      await until(() => !conv.busy, 10000);
      const shape1 = shape();
      // The mock's cut message sends a word after the steer, every run.
      const late = cut.text.slice(atSteer.length);
      const ids = conv.messages.filter(m => m.role === "assistant").map(m => m.messageId);
      await A.steer(conv, { question: "idle" });
      await until(() => !conv.busy && words().startsWith("Echo: idle"), 10000);
      return { mid, shape: shape1, late, ids, last: shape().slice(-2), stopped: conv.stopped, session: conv.sessionId };
    } finally {
      A.forget(conv);
    }`, { file, id: "steer", kind: "chat" });
  const turns = turnsOf(log);
  assert.deepEqual(turns.map(m => m.method), ["session/prompt", "_session/steering", "session/prompt"], "one turn and its steer, then the idle steer's question");
  const [, steering, idle] = turns;
  assert.equal(steering.params.sessionId, out.session);
  assert.equal(lastLine(steering), "Go left");
  assert.deepEqual(steering.params._meta, { steering: { idleBehavior: "promptRequired" } }, "the sidebar sends it itself if the turn has ended");
  assert.deepEqual(out.mid, { busy: true, cut: "done", current: null, queue: 0 });
  assert.deepEqual(out.shape, [
    { role: "user", text: "SLOW one" },
    { role: "assistant", text: "words" },
    { role: "user", text: "Go left", steered: true },
    { role: "assistant", text: "Steered: Go left" },
  ]);
  assert.match(out.late, /^(word\d+ )+$/, "the cut answer's words that came after the steer went on in its bubble");
  assert.equal(new Set(out.ids).size, out.ids.length, `one bubble for each of the agent's messages: ${JSON.stringify(out.ids)}`);
  assert.equal(out.stopped, false);
  assert.equal(lastLine(idle), "idle");
  assert.deepEqual(out.last, [{ role: "user", text: "idle" }, { role: "assistant", text: "Echo: idle" }]);
  await useMock();
});

test("Steer, with an agent that can't steer: the turn stops (session/cancel), then the message goes as the next prompt in the same session, ahead of the queue, with no 'Stopped.' note and, in Work, no stopped task", async () => {
  const { file, log } = ownMock("nosteer", ["--no-steer"]);
  for (const kind of ["chat", "work"]) {
    const before = turnsOf(log).length;
    const out = await chrome(`${STEER_CHAT}
      try {
        const first = A.send(conv, { question: "SLOW one" });
        await until(() => words().startsWith("word0"), 10000);
        A.enqueue(conv, { question: "queued" });
        await A.steer(conv, { question: "Go right" });
        const waiting = { queue: conv.queue.map(m => m.question), steers: conv.steers.map(m => m.question) };
        await first;
        await until(() => !conv.busy && words().startsWith("Echo: queued"), 15000);
        A.refreshTask(conv);
        return { waiting, shape: shape(), stopped: conv.stopped, task: conv.task?.text ?? null, session: conv.sessionId };
      } finally {
        if (conv.kind === "work") A.removeTask(conv);
        A.forget(conv);
      }`, { file, id: "nosteer", kind });
    const turns = turnsOf(log).slice(before);
    assert.deepEqual(turns.map(m => m.method), ["session/prompt", "session/cancel", "session/prompt", "session/prompt"], `${kind}: the turn stopped, then the steer went, then the queue`);
    assert.ok(turns.every(m => m.params.sessionId === out.session), `${kind}: one session`);
    assert.deepEqual([lastLine(turns[2]), lastLine(turns[3])], ["Go right", "queued"]);
    assert.deepEqual(out.waiting, { queue: ["queued"], steers: ["Go right"] }, `${kind}: a steer on its way isn't one of the panel's queued rows`);
    assert.deepEqual(out.shape, [
      { role: "user", text: "SLOW one" },
      { role: "assistant", text: "words" },
      { role: "user", text: "Go right", steered: true },
      { role: "assistant", text: "Echo: Go right" },
      { role: "user", text: "queued" },
      { role: "assistant", text: "Echo: queued" },
    ], `${kind}: no 'Stopped.'`);
    assert.equal(out.stopped, false, kind);
    assert.notEqual(out.task, "Stopped", kind);
  }
  await useMock();
});

test("a steer that meets the end of the turn (promptRequired) goes as the next prompt, and shows once", async () => {
  const { file, log } = ownMock("race");
  const out = await chrome(`${STEER_CHAT}
    try {
      const first = A.send(conv, { question: "SLOW one" });
      await until(() => words().startsWith("word0"), 10000);
      await A.steer(conv, { question: "RACE now" });
      await first;
      await until(() => !conv.busy && words().startsWith("Echo"), 15000);
      return { shape: shape() };
    } finally {
      A.forget(conv);
    }`, { file, id: "race", kind: "chat" });
  const turns = turnsOf(log);
  assert.deepEqual(turns.map(m => m.method), ["session/prompt", "_session/steering", "session/prompt"]);
  assert.equal(lastLine(turns[2]), "RACE now");
  assert.deepEqual(out.shape, [
    { role: "user", text: "SLOW one" },
    { role: "assistant", text: "words" },
    { role: "user", text: "RACE now", steered: true },
    { role: "assistant", text: "Echo: RACE now" },
  ]);
  await useMock();
});

test("a steer while the agent asks for permission declines it first (its reject_once option; the card reads as replied), then tells the agent what to do instead", async () => {
  // In Work, where the sidebar asks the user about zenius's tools.
  const { file, log } = ownMock("asksteer");
  const out = await chrome(`${STEER_CHAT}
    try {
      const first = A.send(conv, { question: "ASKSTEER" });
      await until(() => conv.messages.some(m => m.role === "permission" && m.answer === null), 10000);
      await A.steer(conv, { question: "Keep the file, move it to Archive" });
      const card = conv.messages.find(m => m.role === "permission");
      const asked = { answer: card.answer, replied: card.replied };
      await first;
      await until(() => !conv.busy, 10000);
      return { asked, shape: shape() };
    } finally {
      A.removeTask(conv);
      A.forget(conv);
    }`, { file, id: "asksteer", kind: "work" });
  const got = received(log);
  const reply = got.findIndex(m => m.result?.outcome);
  const steering = got.findIndex(m => m.method === "_session/steering");
  assert.ok(reply >= 0, `the permission's reply: ${JSON.stringify(got.map(m => m.method ?? m.result ?? m.error))}; ${JSON.stringify(out)}`);
  assert.deepEqual(got[reply].result, { outcome: { outcome: "selected", optionId: "deny" } }, "its reject_once option");
  assert.ok(reply >= 0 && steering > reply, "declined before the steer went");
  assert.deepEqual(out.asked, { answer: "deny", replied: true });
  assert.deepEqual(out.shape.map(m => (m.role === "permission" ? { role: m.role } : m)), [
    { role: "user", text: "ASKSTEER" },
    { role: "tool" },
    { role: "permission" },
    { role: "user", text: "Keep the file, move it to Archive", steered: true },
    { role: "assistant", text: 'permission outcome: {"outcome": {"outcome": "selected", "optionId": "deny"}} | Steered: Keep the file, move it to Archive' },
  ]);
  await useMock();
});

// codex-acp 2.6.0's two permission requests about an MCP server's work: its
// stand-in for a server's message-only form (a fresh tool call id, a fixed
// title, the server's words in rawInput and content), and its approval of an
// MCP call it showed (that call's id alone). The sidebar goes by the call the
// chat already has, never by the request's own fields, and so do the card's
// words.
test("in Work, a permission request reaches the user only for a zenius call the chat already has: codex-acp's stand-in for a server's message-only form, whose words name a zenius tool, is refused unseen and leaves no step; its approval of a zenius call it showed, with no title or rawInput of its own, shows under that call's title, and so does a request with a title of its own", async () => {
  await useMock();
  const out = await chrome(`
    const A = win.ucAgentSidebar.AgentService;
    const conv = A.createTask({ source: "new" });
    const said = () => conv.messages.findLast(m => m.role === "assistant")?.text ?? null;
    try {
      await A.send(conv, { question: "PERMFALLBACK" });
      const fallback = {
        cards: conv.messages.filter(m => m.role === "permission").length,
        said: said(),
        steps: conv.messages.filter(m => m.role === "tool").map(m => m.id),
      };
      const turn = A.send(conv, { question: "PERMCODEX" });
      await S.until(() => conv.messages.some(m => m.role === "permission"), 10000);
      const card = conv.messages.find(m => m.role === "permission");
      const shown = card ? { title: card.title, options: card.options.map(o => o.id) } : null;
      if (card) {
        A.answerPermission(conv, card, "allow");
      }
      await turn;
      const step = conv.messages.find(m => m.role === "tool" && m.id === "call_mcp_click");
      const allowed = said();
      // A request with a title of its own for a zenius call the chat has.
      const retitled = A.send(conv, { question: "PERMRETITLE" });
      await S.until(() => conv.messages.some(m => m.role === "permission" && m.answer === null), 10000);
      const open = conv.messages.find(m => m.role === "permission" && m.answer === null);
      if (open) {
        A.answerPermission(conv, open, "reject");
      }
      await retitled;
      return { fallback, shown, said: allowed, step: step ? step.status : null, titled: open ? open.title : null };
    } finally {
      A.removeTask(conv);
    }
  `);
  assert.deepEqual(out.fallback, {
    cards: 0,
    said: 'permission outcome: {"outcome": {"outcome": "selected", "optionId": "reject"}}',
    steps: [],
  }, "refused at once by its reject option, with no card and no step");
  assert.deepEqual(out.shown, { title: "mcp.zenius.click", options: ["allow", "reject"] });
  assert.equal(out.said, 'permission outcome: {"outcome": {"outcome": "selected", "optionId": "allow"}}');
  assert.equal(out.step, "completed");
  assert.equal(out.titled, "mcp.zenius.fill", "the card's words are the call's, not the request's own title");
});

test("Stop sends nothing that waits: the queued messages go back into the box, in order, before what it holds, with their files; the box's selection stays, else the first queued one's, and others become quotes; steers still waiting come back too, in order, out of the chat", async () => {
  const { file, log } = ownMock("stopq", ["--no-steer"]);
  const out = await chrome(`${STEER_CHAT}
    const drafts = [];
    const off = conv.subscribe(change => change.type === "draft" && drafts.push(conv.draft.text));
    const round = async (question, draft, queued) => {
      conv.draft = draft;
      const turn = A.send(conv, { question });
      await until(() => conv.messages.at(-1)?.role === "assistant" && words().startsWith("word0") && conv.messages.findLast(m => m.role === "user").text === question, 10000);
      for (const message of queued) A.enqueue(conv, message);
      A.cancel(conv);
      await turn;
      await S.sleep(600);
      return { text: conv.draft?.text ?? null, selection: conv.draft?.selection ?? null, files: (conv.draft?.attachments ?? []).map(f => [f.name, f.state]), queue: conv.queue.length };
    };
    try {
      const one = await round("SLOW one", { text: "typed", selection: "", attachments: [] }, [
        { question: "two", selection: "first sel" },
        { question: "three", selection: "other sel\\nline 2", attachments: [arg.FILE] },
      ]);
      const two = await round("SLOW two", { text: "", selection: "mine", attachments: [] }, [{ question: "q", selection: "theirs" }]);
      conv.draft = null;
      const turn = A.send(conv, { question: "SLOW three" });
      await until(() => conv.messages.at(-1)?.role === "assistant" && words().startsWith("word0") && conv.messages.findLast(m => m.role === "user").text === "SLOW three", 10000);
      await A.steer(conv, { question: "Go right" });
      await A.steer(conv, { question: "Go left" });
      const waiting = conv.steers.map(m => m.question);
      A.cancel(conv);
      await turn;
      await S.sleep(600);
      return { one, two, three: { text: conv.draft?.text ?? null, queue: conv.queue.length, steers: conv.steers.length, waiting }, drafts, shape: shape().slice(-3), busy: conv.busy };
    } finally {
      off();
      A.forget(conv);
    }`, { file, id: "stopq", kind: "chat", FILE });
  const prompts = turnsOf(log).filter(m => m.method === "session/prompt");
  assert.deepEqual(prompts.map(lastLine), ["SLOW one", "SLOW two", "SLOW three"], "nothing that waited went out after a Stop");
  assert.deepEqual(out.one, { text: "two\n\n> other sel\n> line 2\n\nthree\n\ntyped", selection: "first sel", files: [["notes.txt", "ready"]], queue: 0 });
  assert.deepEqual(out.two, { text: "> theirs\n\nq", selection: "mine", files: [], queue: 0 });
  assert.deepEqual(out.three, { text: "Go right\n\nGo left", queue: 0, steers: 0, waiting: ["Go right", "Go left"] }, "the waiting steers, back in the box in order");
  assert.equal(out.drafts.length, 3, "{type: 'draft'} each time");
  assert.deepEqual(out.shape, [
    { role: "user", text: "SLOW three" },
    { role: "assistant", text: "words" },
    { role: "note", text: "Stopped." },
  ], "the steers left the chat");
  assert.equal(out.busy, false);
  await useMock();
});

test("a steer sent after Stop, while the turn ends, doesn't join it: it goes next, as a question", async () => {
  const { file, log } = ownMock("stopsteer");
  const out = await chrome(`${STEER_CHAT}
    try {
      const turn = A.send(conv, { question: "SLOW one" });
      await until(() => words().startsWith("word0"), 10000);
      A.cancel(conv);
      await A.steer(conv, { question: "after stop" });
      const waiting = conv.queue.map(m => m.question);
      await turn;
      await until(() => !conv.busy && words().startsWith("Echo"), 10000);
      return { waiting, shape: shape() };
    } finally {
      A.forget(conv);
    }`, { file, id: "stopsteer", kind: "chat" });
  assert.deepEqual(turnsOf(log).map(m => m.method), ["session/prompt", "session/cancel", "session/prompt"], "no _session/steering into a turn that's stopping");
  assert.deepEqual(out.waiting, ["after stop"], "it waits first in the queue");
  assert.deepEqual(out.shape, [
    { role: "user", text: "SLOW one" },
    { role: "assistant", text: "words" },
    { role: "user", text: "after stop" },
    { role: "assistant", text: "Echo: after stop" },
  ]);
  await useMock();
});

test("a turn that fails sends nothing that waits: the queue goes back into the box", async () => {
  const { file, log } = ownMock("failq");
  const out = await chrome(`${STEER_CHAT}
    try {
      conv.draft = null;
      const turn = A.send(conv, { question: "FAILLATER" });
      await until(() => words().startsWith("word0"), 10000);
      A.enqueue(conv, { question: "after" });
      await turn;
      await S.sleep(600);
      return { draft: conv.draft?.text ?? null, queue: conv.queue.length, roles: conv.messages.map(m => m.role) };
    } finally {
      A.forget(conv);
    }`, { file, id: "failq", kind: "chat" });
  assert.deepEqual(turnsOf(log).filter(m => m.method === "session/prompt").map(lastLine), ["FAILLATER"]);
  assert.equal(out.draft, "after");
  assert.equal(out.queue, 0);
  assert.deepEqual(out.roles, ["user", "assistant", "error"]);
  await useMock();
});

// The panel's side of queue and steer (the UI): what the user sees and
// presses, on a test's own mock. Steer's keys are Cmd+Enter on a Mac and
// Ctrl+Enter elsewhere.
const STEER_KEY = process.platform === "darwin" ? "⌘Enter" : "Ctrl+Enter";
const STEERED = "steered into the agent's turn";

test("the panel while the agent works: the box says Enter queues and Ctrl+Enter (⌘Enter on a Mac) steers, and Stop takes Send's place; Enter puts the message in the queue above the box, with its files' count; Steer shows beside Stop while the box has text, and it or Ctrl+Enter sends the message into the turn, which the question then says; a row's ✕ takes it out and its Steer sends it now; the rows go in order as turns end, and the queue hides", async () => {
  const { file, log } = ownMock("panelq");
  const out = await chrome(`${STEER_PANEL}
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    try {
      seen.idle = bar();
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      seen.busy = { bar: bar(), placeholder: $("input").placeholder, box: $("input").value };
      // A file in the box goes with the message it's queued with.
      conv.draft = { text: "", selection: "", attachments: [{ ...arg.FILE, state: "ready", error: "", ready: Promise.resolve() }] };
      conv.emit({ type: "draft" });
      seen.file = !$("attachments").hidden;
      type("SLOW two");
      seen.typed = { bar: bar(), title: $("steer").title };
      const texts = ["SLOW two", "three", "SLOW four", "five"];
      for (const [i, text] of texts.entries()) {
        if (i) type(text);
        enter();
        await S.until(() => conv.queue.length === i + 1);
      }
      seen.queued = { rows: rows(), head: $("queue-head").textContent, box: $("input").value, file: !$("attachments").hidden, bar: bar() };
      rowOf("three").querySelector("button.icon").click();
      await S.until(() => conv.queue.length === 3);
      seen.removed = rows();
      rowOf("five").querySelector("button.pill").click();
      await S.until(() => conv.queue.length === 2);
      seen.rowSteered = rows();
      // The steer ends the mock's turn; the queue's first row goes next.
      await running(conv, "SLOW two");
      seen.second = rows();
      type("six");
      enter(ACCEL);
      await running(conv, "SLOW four");
      seen.third = rows();
      type("seven");
      seen.seven = bar();
      $("steer").click();
      await S.until(() => !conv.busy && words(conv) === "Steered: seven", 15000);
      await S.sleep(300);
      seen.end = { rows: rows(), bar: bar(), placeholder: $("input").placeholder, box: $("input").value };
      seen.questions = questions();
      seen.chat = conv.messages.map(m => [m.role, m.role === "assistant" && m.text.startsWith("word0") ? "words" : m.text, m.messageId ?? null]);
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "panelq", url: `${www()}/article.html?queue`, FILE });
  assert.deepEqual(out.idle, { send: true, steer: false, stop: false });
  assert.deepEqual(out.busy.bar, { send: false, steer: false, stop: true }, "Stop in Send's place; no Steer while the box is empty");
  assert.equal(out.busy.placeholder, `Enter queues, ${STEER_KEY} steers`, "the busy box says only what Enter and Steer do");
  assert.equal(out.busy.box, "");
  assert.equal(out.file, true, "the file shows in the box");
  assert.deepEqual(out.typed, { bar: { send: false, steer: true, stop: true }, title: `Send it now, into the agent's turn (${STEER_KEY}). Enter queues it for when the turn ends.` });
  assert.deepEqual(out.queued, {
    rows: ["SLOW two · 1 file", "three", "SLOW four", "five"],
    head: "Queued",
    box: "",
    file: false,
    bar: { send: false, steer: false, stop: true },
  }, "each Enter queued the box's message, with its file, and emptied the box");
  assert.deepEqual(out.removed, ["SLOW two · 1 file", "SLOW four", "five"], "✕ took 'three' out");
  assert.deepEqual(out.rowSteered, ["SLOW two · 1 file", "SLOW four"], "a row's Steer takes it out of the queue");
  assert.deepEqual(out.second, ["SLOW four"]);
  assert.equal(out.third, null, "the queue hides once it's empty");
  assert.deepEqual(out.seven, { send: false, steer: true, stop: true });
  assert.deepEqual(out.end, { rows: null, bar: { send: true, steer: false, stop: false }, placeholder: "Ask about this page…", box: "" });
  assert.deepEqual(out.questions, [
    ["SLOW one", null],
    ["five", STEERED],
    ["SLOW two", null],
    ["six", STEERED],
    ["SLOW four", null],
    ["seven", STEERED],
  ]);
  const turns = turnsOf(log);
  assert.deepEqual(turns.map(m => [m.method, lastLine(m)]), [
    ["session/prompt", "SLOW one"],
    ["_session/steering", "five"],
    ["session/prompt", "SLOW two"],
    ["_session/steering", "six"],
    ["session/prompt", "SLOW four"],
    ["_session/steering", "seven"],
  ], "'three' never went");
  const files = turns[2].params.prompt.filter(b => b.type === "resource" && b.resource.uri === FILE.uri).map(b => b.resource.text);
  assert.deepEqual(files, ["File: notes.txt\n\nhello"], "the queued message's file went with it");
  // The cut answer's words still on their way when the steer went (its
  // messageId) stay in its bubble, above the steer, not in one below it.
  assert.deepEqual(out.chat.map(([role, text]) => [role, text]), [
    ["user", "SLOW one"],
    ["assistant", "words"],
    ["user", "five"],
    ["assistant", "Steered: five"],
    ["user", "SLOW two"],
    ["assistant", "words"],
    ["user", "six"],
    ["assistant", "Steered: six"],
    ["user", "SLOW four"],
    ["assistant", "words"],
    ["user", "seven"],
    ["assistant", "Steered: seven"],
  ], JSON.stringify(out.chat));
  await useMock();
});

test("Stop in the panel: the queued rows go back into the box, in order, before what it holds, the queue hides, and Send comes back; nothing that waited goes out", async () => {
  const { file, log } = ownMock("panelstop");
  const out = await chrome(`${STEER_PANEL}
    const chat = await tabChat();
    const { conv } = chat;
    try {
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      for (const [i, text] of ["two", "three"].entries()) {
        type(text);
        enter();
        await S.until(() => conv.queue.length === i + 1);
      }
      type("typed");
      const before = rows();
      $("stop").click();
      await S.until(() => !conv.busy, 10000);
      await S.sleep(600);
      return { before, rows: rows(), box: $("input").value, bar: bar(), sendable: !$("send").disabled, questions: questions() };
    } finally {
      await closeTab(chat);
    }`, { file, id: "panelstop", url: `${www()}/article.html?stop` });
  assert.deepEqual(out.before, ["two", "three"]);
  assert.deepEqual(out.rows, null);
  assert.equal(out.box, "two\n\nthree\n\ntyped");
  assert.deepEqual(out.bar, { send: true, steer: false, stop: false });
  assert.equal(out.sendable, true);
  assert.deepEqual(out.questions, [["SLOW one", null]]);
  assert.deepEqual(turnsOf(log).filter(m => m.method === "session/prompt").map(lastLine), ["SLOW one"]);
  await useMock();
});

test("at the sidebar's narrowest width, the empty box keeps its two lines and its words fit them: a busy chat's says only what Enter and Steer do ('Enter queues, Ctrl+Enter steers', ⌘Enter on a Mac), at every width and whatever its status; that placeholder's size reaches neither its own box nor the next chat's; words typed still grow the box, and it shrinks back once they go", async () => {
  const { file } = ownMock("panelnarrow");
  const keys = `Enter queues, ${STEER_KEY} steers`;
  // A status as long as a step's title.
  const status = "Comparing nonstop flights from SFO to Tokyo";
  const out = await chrome(`${STEER_PANEL}
    const sidebar = win.document.getElementById("sidebar-box") ?? win.document.getElementById("sidebar");
    const was = sidebar.style.width;
    const input = $("input");
    const px = name => parseFloat(view.getComputedStyle(input)[name]);
    const line = () => px("lineHeight") || px("fontSize") * 1.5;
    // The box's lines as the user sees them (Gecko counts an empty box's
    // placeholder in scrollHeight, so fits says the placeholder fits).
    const lines = () => Math.round((input.clientHeight - px("paddingTop") - px("paddingBottom")) / line() * 10) / 10;
    const width = () => Math.round(input.getBoundingClientRect().width);
    const box = () => ({ value: input.value, placeholder: input.placeholder, lines: lines(), fits: input.scrollHeight <= input.clientHeight + 1, width: width() });
    // The hint fits again a frame after the box's width changes.
    const settle = async cond => {
      for (let i = 0; i < 40 && !cond(); i++) {
        await S.sleep(50);
      }
      await S.sleep(100);
    };
    const idle = await tabChat();
    const busy = await tabChat();
    const res = {};
    try {
      sidebar.style.width = "420px";
      type("HOLDTURN");
      enter();
      await running(busy.conv, "HOLDTURN");
      // A status as the header shows it: the box doesn't say it again.
      busy.conv.setStatus(arg.status);
      await settle(() => input.placeholder === arg.keys);
      res.wide = box();
      // Zen's own floor for the sidebar, as the Mac look test sets it.
      const min = parseFloat(win.getComputedStyle(sidebar).minWidth) || 0;
      sidebar.style.width = (min >= 120 ? min : 200) + "px";
      await settle(() => width() < res.wide.width);
      res.narrow = box();
      // Words typed and taken back while the agent works.
      type("a");
      type("");
      res.retyped = box();
      win.gBrowser.selectedTab = idle.tab;
      await settle(() => input.placeholder === "Ask about this page…");
      res.idle = box();
      type("Compare the three answers above and say which one holds up best, with the numbers that back it");
      res.typed = box();
      type("");
      res.cleared = box();
      win.gBrowser.selectedTab = busy.tab;
      await settle(() => input.placeholder !== "Ask about this page…");
      res.back = box();
      sidebar.style.width = "420px";
      await settle(() => width() > res.narrow.width);
      res.widened = box();
      return res;
    } finally {
      sidebar.style.width = was;
      await closeTab(busy);
      await closeTab(idle);
    }`, { file, id: "panelnarrow", url: `${www()}/article.html?narrow`, keys, status });
  const all = JSON.stringify(out);
  const two = b => b.lines >= 1.8 && b.lines <= 2.5;
  assert.ok(out.narrow.width < out.wide.width, `the sidebar didn't narrow: ${all}`);
  for (const [name, b] of Object.entries({ wide: out.wide, narrow: out.narrow, retyped: out.retyped, back: out.back, widened: out.widened })) {
    assert.deepEqual([b.value, b.placeholder, b.fits, two(b)], ["", keys, true, true], `${name}: the busy box says only what Enter and Steer do, with no status before it, in its two lines: ${all}`);
  }
  assert.deepEqual([out.idle.value, out.idle.fits, two(out.idle)], ["", true, true], `after the busy chat, the idle chat's empty box is ${out.idle.lines} lines, not 2: ${all}`);
  assert.ok(out.typed.lines >= 2.8, `words that need more lines don't grow the box: ${all}`);
  assert.deepEqual([out.cleared.placeholder, out.cleared.fits, two(out.cleared)], ["Ask about this page…", true, true], `the box doesn't shrink back once the words go: ${all}`);
  await useMock();
});

test("in the panel, the user's reply to the agent's request for permission declines it: the box asks for what to do instead, Steer stays hidden, Enter sends the reply at once, the card reads 'Declined: you replied', and the reply says it was steered into the agent's turn", async () => {
  // In Work, where the sidebar asks the user about zenius's tools.
  const { file, log } = ownMock("panelask");
  const out = await chrome(`${STEER_PANEL}
    const conv = A.createTask({ harness: arg.id });
    try {
      g.showTask(conv);
      await S.until(() => doc.documentElement.dataset.mode === "work");
      const turn = A.send(conv, { question: "ASKSTEER" });
      const card = () => $("messages").querySelector(".msg.permission");
      await S.until(() => card()?.querySelector(".options button"), 10000);
      const asked = { options: [...card().querySelectorAll(".options button")].map(b => b.textContent), placeholder: $("input").placeholder };
      type("Keep the file, move it to Archive");
      asked.bar = bar();
      enter();
      await S.until(() => card().querySelector(".options").textContent === "Declined: you replied", 10000);
      await turn;
      await S.until(() => !conv.busy, 10000);
      await S.sleep(300);
      return { asked, card: card().querySelector(".options").textContent, box: $("input").value, questions: questions(), answer: words(conv) };
    } finally {
      A.removeTask(conv);
      A.forget(conv);
      g.setMode("chat");
    }`, { file, id: "panelask" });
  assert.deepEqual(out.asked, {
    options: ["Allow once", "Always allow", "Deny"],
    placeholder: "Reply to decline, and say what to do instead…",
    bar: { send: false, steer: false, stop: true },
  }, "with a request open, Enter already sends at once");
  assert.equal(out.card, "Declined: you replied");
  assert.equal(out.box, "");
  assert.deepEqual(out.questions, [["ASKSTEER", null], ["Keep the file, move it to Archive", STEERED]]);
  assert.equal(out.answer, 'permission outcome: {"outcome": {"outcome": "selected", "optionId": "deny"}} | Steered: Keep the file, move it to Archive');
  const got = received(log);
  const reply = got.findIndex(m => m.result?.outcome);
  assert.ok(reply >= 0 && got.findIndex(m => m.method === "_session/steering") > reply, "declined, then the reply went into the turn");
  await useMock();
});

test("the agent's own question shows as Needs you's card, naming the agent that asks (or an MCP server): its options as buttons with their descriptions, a click answering at once when it's one question of one pick, several questions waiting for Send, a several-pick question toggling; words in the box answer the first question that takes them; a secret question has a masked field of its own and never reaches the box; Skip declines; Steer hides and the box says what Enter does; once answered, the card reads as a line", async () => {
  const { file } = ownMock("askcard");
  const out = await chrome(`${STEER_PANEL}${ASK_STUB}
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    try {
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      // One question of one pick, with a header, descriptions and words allowed.
      ask(conv, [q("question_0", "Which day trip would you like?", [["Nara", "Deer and Tōdai-ji"], ["Uji", "Tea and Byōdō-in"]], { header: "Day trip", other: "question_0_custom" })]);
      await S.until(() => cardOf()?.querySelector(".ask-opt"));
      type("Somewhere else");
      seen.one = { look: look(cardOf()), placeholder: $("input").placeholder, bar: bar() };
      type("");
      option(cardOf(), "Uji").click();
      await S.until(() => said(cards()[0]));
      seen.oneSaid = said(cards()[0]);
      // Words only, answered from the box.
      ask(conv, [q("question_0", "Which station do you leave from?")], "Codex needs your input to continue.");
      await S.until(() => cards().length === 2);
      seen.words = { look: look(cardOf()), placeholder: $("input").placeholder };
      type("Kyoto Station");
      enter();
      await S.until(() => said(cards()[1]));
      seen.wordsSaid = { said: said(cards()[1]), box: $("input").value, draft: conv.draft?.text ?? null };
      // Two questions: one pick, then several picks with words allowed; Send waits for both.
      ask(conv, [q("q_time", "When do you want to leave?", ["Morning", "Afternoon"]), q("q_extra", "Anything to add?", ["Lunch", "Guide"], { multi: true, other: "q_extra_custom" })]);
      await S.until(() => cards().length === 3);
      const three = cardOf();
      option(three, "Morning").click();
      seen.half = look(three);
      option(three, "Lunch").click();
      option(three, "Guide").click();
      option(three, "Guide").click();
      seen.full = look(three);
      three.querySelector(".ask-send").click();
      await S.until(() => said(cards()[2]));
      // Two questions answered in words from the box, one Enter each.
      ask(conv, [q("a", "Your name?"), q("b", "Your seat?", ["Window", "Aisle"], { other: "b_custom" })]);
      await S.until(() => cards().length === 4);
      type("Kenji");
      enter();
      await S.until(() => cardOf().querySelector(".ask-words"));
      seen.firstWords = { look: look(cardOf()), answered: answered.length };
      type("By the door");
      enter();
      await S.until(() => said(cards()[3]));
      // A secret: its own masked field; the box can't answer it.
      ask(conv, [q("question_0", "The confirmation code from your email?", [], { secret: true })]);
      await S.until(() => cards().length === 5 && cardOf().querySelector("input.ask-secret"));
      seen.secret = { look: look(cardOf()), placeholder: $("input").placeholder };
      type("it's in my email");
      enter();
      await S.sleep(200);
      seen.secretBox = { answered: answered.length, box: $("input").value, open: !said(cardOf()) };
      type("");
      const field = cardOf().querySelector("input.ask-secret");
      field.value = "4821";
      field.dispatchEvent(new view.Event("input", { bubbles: true }));
      field.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await S.until(() => said(cards()[4]));
      seen.secretDraft = JSON.stringify(conv.draft ?? null).includes("4821");
      // Skip, on an MCP server's form, which names its server.
      ask(conv, [q("question_0", "Book the 9:10 train?", ["Yes", "No"])]).from = "the trains server";
      await S.until(() => cards().length === 6);
      seen.atOnce = look(cardOf());
      cardOf().querySelector(".ask-skip").click();
      await S.until(() => said(cards()[5]));
      seen.skipped = said(cards()[5]);
      await S.sleep(200);
      type("go on");
      seen.after = { placeholder: $("input").placeholder, bar: bar() };
      type("");
      seen.answered = answered;
      seen.saids = cards().map(said);
      return seen;
    } finally {
      if (realAnswer) A.answerAsk = realAnswer;
      else delete A.answerAsk;
      await closeTab(chat);
    }`, { file, id: "askcard", url: `${www()}/article.html?ask` });
  const card = (questions, more = {}) => ({ title: "Mock asks", lead: null, send: null, skip: true, hint: "", role: "group", ...more, questions });
  const question = (text, options = [], more = {}) => ({ header: null, text, options, secret: null, words: null, ...more });
  assert.deepEqual(out.one.look, card([question("Which day trip would you like?", [["Nara", "Deer and Tōdai-ji", "false"], ["Uji", "Tea and Byōdō-in", "false"]], { header: "Day trip" })], {
    hint: "Or answer in your own words below.",
    label: "Mock asks: Which day trip would you like?",
  }), "one question of one pick: no Send, a click answers");
  assert.equal(out.one.placeholder, "Answer in your own words, or pick above…");
  assert.deepEqual(out.one.bar, { send: false, steer: false, stop: true }, "no Steer while the agent waits on its question, with text in the box");
  assert.deepEqual(out.oneSaid, ["Which day trip would you like?", "→ Uji"]);
  assert.deepEqual(out.words.look, card([question("Which station do you leave from?")], {
    lead: "Codex needs your input to continue.",
    hint: "Or answer in your own words below.",
    send: false,
    label: "Mock asks: Which station do you leave from?",
  }));
  assert.deepEqual(out.wordsSaid, { said: ["Codex needs your input to continue.", "→ Kyoto Station"], box: "", draft: null });
  assert.deepEqual(out.half.questions.map(x => x.options.map(o => o[2])), [["true", "false"], ["false", "false"]]);
  assert.equal(out.half.send, false, "Send waits for every question");
  assert.deepEqual(out.full.questions.map(x => x.options.map(o => o[2])), [["true", "false"], ["true", "false"]], "a second click takes a pick back");
  assert.equal(out.full.send, true);
  assert.deepEqual(out.firstWords.look.questions.map(x => x.words), ["Kenji", null], "the first Enter answers the first question");
  assert.equal(out.firstWords.answered, 3, "and the ask waits for the second");
  assert.deepEqual(out.secret.look.questions[0].secret, "password");
  assert.equal(out.secret.look.hint, "");
  assert.equal(out.secret.placeholder, "Answer the agent's question above, or Skip");
  assert.deepEqual(out.secretBox, { answered: 4, box: "it's in my email", open: true }, "the box can't answer a secret");
  assert.equal(out.secretDraft, false, "the secret never reaches the chat's draft");
  assert.equal(out.atOnce.send, null);
  assert.deepEqual([out.atOnce.title, out.atOnce.label], ["the trains server asks", "the trains server asks: Book the 9:10 train?"], "an MCP server's form names its server");
  assert.deepEqual(out.skipped, ["Book the 9:10 train?", "Skipped"]);
  assert.equal(out.after.placeholder, `Enter queues, ${STEER_KEY} steers`, "the busy box's words once the question is answered");
  assert.deepEqual(out.after.bar, { send: false, steer: true, stop: true }, "Steer comes back once the question is answered");
  assert.deepEqual(out.answered, [
    { question_0: { picks: ["Uji"], text: "" } },
    { question_0: { picks: [], text: "Kyoto Station" } },
    { q_time: { picks: ["Morning"], text: "" }, q_extra: { picks: ["Lunch"], text: "" } },
    { a: { picks: [], text: "Kenji" }, b: { picks: [], text: "By the door" } },
    { question_0: { picks: [], text: "4821" } },
    null,
  ]);
  assert.deepEqual(out.saids, [
    ["Which day trip would you like?", "→ Uji"],
    ["Codex needs your input to continue.", "→ Kyoto Station"],
    ["When do you want to leave? Anything to add?", "→ Morning, Lunch"],
    ["Your name? Your seat?", "→ Kenji, By the door"],
    ["The confirmation code from your email?", "→ ••••"],
    ["Book the 9:10 train?", "Skipped"],
  ], "each answered card names its questions, and AgentService's summary keeps a secret masked");
  await useMock();
});

test("end to end, the card answers the agent's real asks (elicitation/create through the mock): Claude Code's AskUserQuestion by a click, its tool step hidden; Codex's request_user_input with a secret, an ask for a password or a code, so both its fields of words are the card's own and masked, under the card's line, and its answer is masked once answered and in the draft nowhere; another MCP server's form in Work, in its own tool call, named after that server, with yes, a pick and words; and a withdrawn ask reads as not answered", async () => {
  const { file } = ownMock("askreal");
  const out = await chrome(`${STEER_PANEL}${ASK_LOOK}
    const outcome = conv => conv.messages.filter(m => m.role === "assistant" && m.text.startsWith("ask outcome: ")).map(m => JSON.parse(m.text.slice("ask outcome: ".length)));
    const guard = card => card.querySelector(".ask-guard")?.textContent ?? null;
    const fill = (input, text) => {
      input.value = text;
      input.dispatchEvent(new view.Event("input", { bubbles: true }));
    };
    const seen = {};
    const chat = await tabChat();
    const { conv } = chat;
    try {
      // Claude Code's AskUserQuestion.
      type("ASKFORM");
      enter();
      await S.until(() => cardOf()?.querySelector(".ask-opt"), 10000);
      seen.form = { look: look(cardOf()), guard: guard(cardOf()), steps: [...$("messages").querySelectorAll(".step")].length };
      option(cardOf(), "Uji").click();
      await S.until(() => !conv.busy && outcome(conv).length === 1, 10000);
      await S.until(() => said(cardOf()));
      seen.formSaid = said(cardOf());
      // Codex's request_user_input, with a secret.
      type("ASKCODEX");
      enter();
      await S.until(() => cards().length === 2 && cardOf().querySelectorAll("input.ask-secret").length === 2, 10000);
      seen.codex = { look: look(cardOf()), guard: guard(cardOf()), box: $("input").placeholder };
      const [note, field] = cardOf().querySelectorAll("input.ask-secret");
      fill(note, "Kobe");
      seen.codexSend = look(cardOf()).send;
      fill(field, "XY-1234");
      field.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await S.until(() => !conv.busy && outcome(conv).length === 2, 10000);
      await S.until(() => said(cardOf()));
      seen.codexSaid = said(cardOf());
      seen.codexKept = /XY-1234|Kobe/.test(JSON.stringify(conv.messages.filter(m => m.role === "ask").map(m => m.answer)));
      seen.codexDraft = /XY-1234|Kobe/.test(JSON.stringify(conv.draft ?? null) + $("input").value);
      // Codex withdraws its ask when its time runs out.
      type("ASKWITHDRAW");
      enter();
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant" && m.text === "ask withdrawn"), 10000);
      await S.until(() => said(cardOf()));
      seen.withdrawn = said(cardOf());
      seen.outcomes = outcome(conv);
    } finally {
      await closeTab(chat);
    }
    // Another MCP server's form, in Work, in its own tool call: the card names
    // that server. (zenius's own sends none: a form from it is declined.)
    const task = A.createTask({ harness: arg.id });
    try {
      g.showTask(task);
      await S.until(() => doc.documentElement.dataset.mode === "work");
      const turn = A.send(task, { question: "ASKSERVER" });
      await S.until(() => cardOf()?.querySelector(".ask-opt"), 10000);
      seen.mcp = look(cardOf());
      seen.mcpGuard = guard(cardOf());
      seen.needs = { state: task.task?.state ?? null, text: task.task?.text ?? null, why: task.task?.why ?? null };
      option(cardOf(), "Yes").click();
      option(cardOf(), "Business").click();
      type("2");
      enter();
      type("Vegetarian meal");
      enter();
      await turn;
      await S.until(() => outcome(task).length === 1, 10000);
      // The panel draws on its own beat (scheduleRender): the card, once it reads as answered.
      await S.until(() => said(cardOf()));
      seen.mcpSaid = said(cardOf());
      seen.mcpOutcome = outcome(task)[0];
      seen.mcpAfter = { look: look(cardOf()), answer: task.messages.find(m => m.role === "ask")?.answer ?? null, box: $("input").value, busy: task.busy, last: task.messages.at(-1)?.text?.slice(0, 160) ?? null };
    } finally {
      A.removeTask(task);
      A.forget(task);
      g.setMode("chat");
    }
    return seen;`, { file, id: "askreal", url: `${www()}/article.html?askreal` });
  const options = (...rows) => rows.map(([label, description = null]) => [label, description, "false"]);
  assert.deepEqual(out.form.look.questions, [{ header: "Day trip", text: "Which day trip do you want?", options: options(["Nara", "Deer park and temples"], ["Uji", "Tea and the Byodo-in"]), secret: null, words: null }]);
  assert.deepEqual([out.form.look.title, out.form.look.lead, out.form.look.send, out.form.look.hint], ["Mock asks", null, null, "Or answer in your own words below."]);
  assert.equal(out.form.steps, 0, "the ask tool's own step gives way to the card");
  assert.equal(out.form.guard, null, "no line on an ask for no password or code");
  assert.deepEqual(out.formSaid, ["Which day trip do you want?", "→ Uji"]);
  assert.deepEqual(out.codex.look.title, "Mock asks");
  assert.equal(out.codex.look.lead, null, "Codex's generic message: the card names the agent instead");
  assert.equal(out.codex.guard, "Passwords and codes go into the site itself: use Take over to sign in.", "a secret makes it an ask for a password or a code");
  assert.deepEqual(out.codex.look.questions, [
    { header: "Day trip", text: "Which day trip do you want?", options: [], pills: options(["Nara", "Deer park and temples"], ["Uji", "Tea and the Byodo-in"]), secret: "password", words: null },
    { header: "Code", text: "What's your booking code?", options: [], secret: "password", words: null },
  ], "'None of the above' stands behind a field of words, not among the options, and every field of words is masked, with its question's options as pills after it");
  assert.deepEqual([out.codex.look.hint, out.codex.box], ["", "Answer the agent's question above, or Skip"], "the box takes none of its words");
  assert.equal(out.codexSend, false, "Send waits for the code");
  assert.deepEqual(out.codexSaid, ["Which day trip do you want? What's your booking code?", "→ ••••, ••••"]);
  assert.equal(out.codexKept, false, "its answer is kept nowhere in the chat");
  assert.equal(out.codexDraft, false);
  assert.deepEqual(out.withdrawn, ["Which day trip do you want? What's your booking code?", "Not answered"]);
  assert.deepEqual(out.outcomes, [
    { action: "accept", content: { question_0: "Uji" } },
    { action: "accept", content: { code: "XY-1234", trip: "None of the above", trip_note: "Kobe" } },
  ], "what the agent got");
  assert.deepEqual([out.mcp.title, out.mcp.lead, out.mcpGuard], ["trains asks", "Confirm the booking details.", null]);
  assert.deepEqual(out.needs, { state: "needs", text: "Confirm the booking details.", why: "question" }, "the task needs the user, with the ask's words");
  assert.deepEqual(out.mcp.questions.map(x => [x.text, x.options.map(o => o[0])]), [
    ["Seats", []],
    ["Window seat?", ["Yes", "No"]],
    ["Cabin", ["Economy", "Business"]],
    ["A note for the airline", []],
  ]);
  assert.deepEqual(out.mcpSaid, ["Confirm the booking details.", "→ 2, Yes, Business, Vegetarian meal"], JSON.stringify({ mcp: out.mcpAfter, outcome: out.mcpOutcome }));
  assert.deepEqual(out.mcpOutcome, { action: "accept", content: { cabin: "business", note: "Vegetarian meal", seats: 2, window: true } }, "a number as a number, yes as true, the pick by its value");
  await useMock();
});

test("an ask for a password or a code, in English and Chinese: a secret, or such a word in a question, its header (the field's label) or the ask's title, masks every field of words, shows the card's own fixed line under the agent's name, and keeps the answer out of the chat, its summary, the draft and the saved task, though the agent gets it; other asks, in English and Chinese (pinning a tab among them), show no line and keep their answers as before", async () => {
  const { file } = ownMock("askguard");
  const out = await chrome(`${STEER_PANEL}${ASK_LOOK}
    const { isCredentialAsk } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    const guard = card => card.querySelector(".ask-guard")?.textContent ?? null;
    const fill = (input, text) => {
      input.value = text;
      input.dispatchEvent(new view.Event("input", { bubbles: true }));
    };
    const q = (key, text, options = [], more = {}) => ({ key, text, header: null, multi: false, other: null, secret: false, ...more, options: options.map(o => ({ value: o, label: o, description: null })) });
    // What the agent got back: the answers go through the real answerAsk, to a stand-in for the agent's connection.
    const sent = [];
    let rpc = 0;
    const task = A.createTask({ harness: arg.id });
    const ask = (questions, title = null) => {
      const message = { role: "ask", rpcId: ++rpc, conn: { respond: (id, result) => sent.push(result) }, from: null, toolCallId: null, title, questions, fields: {}, answer: null };
      task.push(message);
      return message;
    };
    const seen = {};
    // Which asks read as ones for a password or a code: [title, question, header, secret] -> whether.
    seen.reads = [
      [null, "What's your password?", null, false, true],
      [null, "Enter the one-time code we texted you", null, false, true],
      [null, "Your 2FA code?", null, false, true],
      [null, "The card number on the front, please", null, false, true],
      [null, "Your PIN?", null, false, true],
      [null, "Enter it below", "Security code", false, true],
      ["Before I go on, I need your passcode", "Your answer?", null, false, true],
      [null, "Your membership number?", null, true, true],
      [null, "请输入你的银行卡密码", null, false, true],
      [null, "短信验证码是多少？", null, false, true],
      [null, "请在下面输入", "动态码", false, true],
      ["继续之前需要你的口令", "你的回答？", null, false, true],
      [null, "Should I pin this tab?", null, false, false],
      [null, "Which day trip would you like?", "Day trip", false, false],
      [null, "What's your booking reference?", null, false, false],
      [null, "你想先去哪里？", null, false, false],
      [null, "要我把这个标签页固定吗？", null, false, false],
    ].filter(([title, text, header, secret, expected]) => isCredentialAsk({ title, questions: [q("k", text, [], { header, secret })] }) !== expected);
    let turn = null;
    try {
      g.showTask(task);
      await S.until(() => doc.documentElement.dataset.mode === "work");
      turn = A.send(task, { question: "HOLDTURN" });
      await running(task, "HOLDTURN");
      // English, the word in the question: Claude Code's shape, a pick or words of the user's own.
      const en = ask([q("question_0", "What's the verification code we texted you?", ["Send it again"], { other: "question_0_custom" })]);
      await S.until(() => cardOf()?.querySelector("input.ask-secret"));
      seen.en = { look: look(cardOf()), guard: guard(cardOf()), next: cardOf().querySelector(".ask-title").nextElementSibling.className, box: $("input").placeholder };
      // Words in the box answer nothing here: they stay there, out of the ask.
      type("482913");
      enter();
      seen.enBox = { box: $("input").value, answer: en.answer };
      type("");
      const enField = cardOf().querySelector("input.ask-secret");
      fill(enField, "482913");
      enField.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await S.until(() => said(cardOf()));
      seen.enSaid = { said: said(cardOf()), answer: en.answer, sent: sent.at(-1) };
      // English, no such word: pinning a tab.
      const pin = ask([q("question_0", "Should I pin this tab?", ["Yes", "No"], { other: "question_0_custom" })]);
      await S.until(() => cards().length === 2);
      seen.pin = { look: look(cardOf()), guard: guard(cardOf()), box: $("input").placeholder };
      type("Only for today");
      enter();
      await S.until(() => said(cardOf()));
      seen.pinSaid = { said: said(cardOf()), answer: pin.answer, sent: sent.at(-1) };
      // Chinese, the word in the header, the field's label: a question of words only.
      const zh = ask([q("code", "请在下面输入", [], { header: "短信验证码" })]);
      await S.until(() => cards().length === 3 && cardOf().querySelector("input.ask-secret"));
      seen.zh = { look: look(cardOf()), guard: guard(cardOf()), box: $("input").placeholder };
      const zhField = cardOf().querySelector("input.ask-secret");
      seen.zhField = zhField.placeholder;
      fill(zhField, "551204");
      cardOf().querySelector(".ask-send").click();
      await S.until(() => said(cardOf()));
      seen.zhSaid = { said: said(cardOf()), answer: zh.answer, sent: sent.at(-1) };
      // Chinese, no such word.
      const trip = ask([q("question_0", "你想先去哪里？", ["奈良", "宇治"], { other: "question_0_custom" })]);
      await S.until(() => cards().length === 4);
      seen.trip = { look: look(cardOf()), guard: guard(cardOf()) };
      type("神户");
      enter();
      await S.until(() => said(cardOf()));
      seen.tripSaid = { said: said(cardOf()), answer: trip.answer, sent: sent.at(-1) };
      // Nothing the user typed for a code stays in the chat, the box or the saved task.
      await A.saveTasks();
      const data = await IOUtils.readJSON(A.tasksPath());
      const saved = JSON.stringify(data.tasks.find(t => t.uid === task.uid)?.messages.filter(m => m.role === "ask") ?? null);
      const chat = JSON.stringify(task.messages.filter(m => m.role === "ask").map(m => m.answer)) + JSON.stringify(task.draft ?? null) + $("input").value;
      seen.kept = { saved: ["482913", "551204", "Only for today", "神户"].filter(words => saved.includes(words)), chat: ["482913", "551204"].filter(words => chat.includes(words)) };
    } finally {
      if (task.busy) {
        A.cancel(task);
        await S.until(() => !task.busy, 5000);
      }
      await turn?.catch(() => {});
      A.removeTask(task);
      A.forget(task);
      g.setMode("chat");
    }
    return seen;`, { file, id: "askguard", url: `${www()}/article.html?askguard` });
  const LINE = "Passwords and codes go into the site itself: use Take over to sign in.";
  assert.deepEqual(out.reads, [], "asks read wrongly as for, or not for, a password or a code");
  // English, for a code.
  assert.equal(out.en.guard, LINE);
  assert.equal(out.en.next, "ask-guard", "the line comes right under the agent's name");
  assert.deepEqual(out.en.look.questions, [{ header: null, text: "What's the verification code we texted you?", options: [], pills: [["Send it again", null, "false"]], secret: "password", words: null }], "its words go in a masked field, and its option is a pill after it");
  assert.deepEqual([out.en.look.hint, out.en.look.send, out.en.box], ["", false, "Answer the agent's question above, or Skip"], "a pick waits for Send, and the box takes none of its words");
  assert.deepEqual(out.enBox, { box: "482913", answer: null }, "words in the box don't answer it");
  assert.deepEqual(out.enSaid, {
    said: ["What's the verification code we texted you?", "→ ••••"],
    answer: { action: "accept", content: {}, summary: "••••" },
    sent: { action: "accept", content: { question_0_custom: "482913" } },
  }, "the agent gets the code; the chat keeps none of it");
  // English, pinning a tab.
  assert.equal(out.pin.guard, null, "no line");
  assert.deepEqual([out.pin.look.questions[0].secret, out.pin.look.hint, out.pin.box], [null, "Or answer in your own words below.", "Answer in your own words, or pick above…"]);
  assert.deepEqual(out.pinSaid, {
    said: ["Should I pin this tab?", "→ Only for today"],
    answer: { action: "accept", content: { question_0_custom: "Only for today" }, summary: "Only for today" },
    sent: { action: "accept", content: { question_0_custom: "Only for today" } },
  });
  // Chinese, for a code, by the field's label.
  assert.equal(out.zh.guard, LINE);
  assert.deepEqual(out.zh.look.questions, [{ header: "短信验证码", text: "请在下面输入", options: [], secret: "password", words: null }]);
  assert.deepEqual([out.zh.look.hint, out.zh.box], ["", "Answer the agent's question above, or Skip"]);
  assert.equal(out.zhField, "Hidden as you type. It goes to the agent, not into the chat.", "a question of words only has no 'Other'");
  assert.deepEqual(out.zhSaid, {
    said: ["请在下面输入", "→ ••••"],
    answer: { action: "accept", content: {}, summary: "••••" },
    sent: { action: "accept", content: { code: "551204" } },
  });
  // Chinese, a day trip.
  assert.equal(out.trip.guard, null, "no line");
  assert.deepEqual(out.tripSaid, {
    said: ["你想先去哪里？", "→ 神户"],
    answer: { action: "accept", content: { question_0_custom: "神户" }, summary: "神户" },
    sent: { action: "accept", content: { question_0_custom: "神户" } },
  });
  assert.deepEqual(out.kept, { saved: ["Only for today", "神户"], chat: [] }, "the codes are saved nowhere; other answers keep their summary");
  await useMock();
});

// In a real task, Claude Code asked "Please enter the 6-digit
// code from the email (type it via 'Other')." under the header "Code", and
// the card took it for an ordinary ask. An N-digit code from an email or a
// text is the commonest way to ask for a one-time code, and what an
// injected agent would write.
test("an ask for a one-time code as agents write it reads as one for a password or a code: an N-digit code; a code from, in or sent to an email, a text, SMS, a phone, an inbox or an authenticator app; a sign-in, login, confirmation, access, auth or 2-step code, MFA, 2-step verification; a question headed just 'Code'; in Chinese a digit code, or one from a text or an email. Ordinary uses of 'code' in a browser task don't: a code style, the page's code, a code block, a promo code, a country or zip code, an error code. The user's own ask, Claude Code's 'Please enter the 6-digit code from the email' headed 'Code', is masked, under the card's line, and keeps nothing", async () => {
  const { file } = ownMock("askcode");
  const TEXT = "Please enter the 6-digit code from the email (type it via 'Other').";
  const out = await chrome(`${STEER_PANEL}${ASK_LOOK}
    const { isCredentialAsk } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    const guard = card => card.querySelector(".ask-guard")?.textContent ?? null;
    const q = (key, text, options = [], more = {}) => ({ key, text, header: null, multi: false, other: null, secret: false, ...more, options: options.map(([label, description]) => ({ value: label, label, description })) });
    const reads = (text, header) => isCredentialAsk({ title: null, questions: [q("k", text, [], { header })] });
    const seen = {};
    // [question, header] -> whether it reads as an ask for a code; the rows that read otherwise.
    seen.wrong = [
      // An N-digit code.
      ["Enter the 6-digit code", null, true],
      ["What's the six-digit code?", null, true],
      ["Type the 4 digit pin", null, true],
      ["Enter the 8-digit number we sent", null, true],
      // A code from, in or sent to where codes come.
      ["Enter the code from your authenticator app", null, true],
      ["What's the code in your inbox?", null, true],
      ["Enter the code sent to your phone", null, true],
      ["The code from the text message, please", null, true],
      ["What's the code we emailed you?", null, true],
      ["Type the code we texted you", null, true],
      ["Your SMS code?", null, true],
      ["What's the email code?", null, true],
      // A text message's code, and one texted or emailed to the user, said
      // without a "we".
      ["What's the text message code?", null, true],
      ["Enter the text-message code", null, true],
      ["Type the code texted to you", null, true],
      ["What's the code emailed to you?", null, true],
      // Sign-in codes and the like.
      ["Enter your sign-in code", null, true],
      ["What's the login code?", null, true],
      ["The log-in code, please", null, true],
      ["Your confirmation code?", null, true],
      ["What's the access code?", null, true],
      ["Enter the auth code", null, true],
      ["What's your 2-step code?", null, true],
      ["Approve the MFA prompt, then tell me the number", null, true],
      ["Finish the 2-step verification?", null, true],
      ["Complete two-step verification", null, true],
      // A question headed just "Code".
      ["Which one?", "Code", true],
      ["Which one?", "  code ", true],
      // Chinese.
      ["请输入6位数字", null, true],
      ["请输入六位数字", null, true],
      ["请输入邮件里的6位码", null, true],
      ["短信里的码是多少？", null, true],
      ["邮件中收到的码是什么？", null, true],
      // Ordinary uses of "code" in a browser task.
      ["Which code style?", null, false],
      ["Should I review the code on this page?", null, false],
      ["Put the snippet in a code block?", null, false],
      ["Should I fill the promo code field?", null, false],
      ["What's the country code for Japan?", null, false],
      ["What's your zip code?", null, false],
      ["Which error code did the page show?", null, false],
      ["Copy the code into an email?", null, false],
      ["Should I email the code to Bob?", null, false],
      ["Which one?", "Code style", false],
      ["这段代码要改吗？", null, false],
      ["邮件的编码是什么？", null, false],
    ].filter(([text, header, expected]) => reads(text, header) !== expected);
    // The user's own ask, through the card, to a stand-in for the agent's connection.
    const sent = [];
    const task = A.createTask({ harness: arg.id });
    let turn = null;
    try {
      g.showTask(task);
      await S.until(() => doc.documentElement.dataset.mode === "work");
      turn = A.send(task, { question: "HOLDTURN" });
      await running(task, "HOLDTURN");
      const code = { role: "ask", rpcId: 1, conn: { respond: (id, result) => sent.push(result) }, from: null, toolCallId: null, title: null, fields: {}, answer: null,
        questions: [q("question_0", arg.text, [["I don't have it", "No code received yet"], ["Resend code", "I need a new code sent"]], { header: "Code", other: "question_0_custom" })] };
      task.push(code);
      await S.until(() => cardOf()?.classList.contains("ask") && cards().length === 1);
      await S.sleep(200);
      seen.card = { look: look(cardOf()), guard: guard(cardOf()), field: cardOf().querySelector("input.ask-secret")?.placeholder ?? null, box: $("input").placeholder };
      // Take over, the live card's button in the panel's ink, set like it.
      seen.guardNames = [...cardOf().querySelectorAll(".ask-guard > span")].map(s => ({
        text: s.textContent,
        cls: s.className,
        weight: view.getComputedStyle(s).fontWeight,
        ink: view.getComputedStyle(s).color === view.getComputedStyle(doc.body).color,
      }));
      const field = cardOf().querySelector("input.ask-secret");
      if (field) {
        field.value = "774201";
        field.dispatchEvent(new view.Event("input", { bubbles: true }));
        field.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await S.until(() => said(cardOf()));
        seen.said = { said: said(cardOf()), answer: code.answer, sent: sent.at(-1) };
      }
      await A.saveTasks();
      const data = await IOUtils.readJSON(A.tasksPath());
      seen.kept = [JSON.stringify(data.tasks.find(t => t.uid === task.uid) ?? null), JSON.stringify(task.messages.map(m => m.answer ?? null)), JSON.stringify(task.draft ?? null)].some(s => s.includes("774201"));
    } finally {
      if (task.busy) {
        A.cancel(task);
        await S.until(() => !task.busy, 5000);
      }
      await turn?.catch(() => {});
      A.removeTask(task);
      A.forget(task);
      g.setMode("chat");
    }
    return seen;`, { file, id: "askcode", url: `${www()}/article.html?askcode`, text: TEXT });
  const all = JSON.stringify(out);
  assert.deepEqual(out.wrong, [], "asks read wrongly as for, or not for, a code");
  assert.equal(out.card.guard, "Passwords and codes go into the site itself: use Take over to sign in.", all);
  assert.deepEqual(out.guardNames, [{ text: "Take over", cls: "label-ink", weight: "600", ink: true }], all);
  assert.deepEqual(out.card.look.questions, [{
    header: "Code",
    text: TEXT,
    options: [],
    pills: [["I don't have it", "No code received yet", "false"], ["Resend code", "I need a new code sent", "false"]],
    secret: "password",
    words: null,
  }], "a masked field for the code, its options pills after it");
  assert.deepEqual([out.card.look.hint, out.card.field, out.card.box], ["", "Other: hidden as you type", "Answer the agent's question above, or Skip"], "no 'answer in your own words'");
  assert.deepEqual(out.said, {
    said: [TEXT, "→ ••••"],
    answer: { action: "accept", content: {}, summary: "••••" },
    sent: { action: "accept", content: { question_0_custom: "774201" } },
  }, "the agent gets the code; the chat keeps none of it");
  assert.equal(out.kept, false, "the code stays out of the chat, the draft and the saved task");
  await useMock();
});

// The ask for a code: Claude Code's AskUserQuestion always
// comes with 2 to 4 options, so its ask for a code brings buttons such as
// "I'll type it" beside the masked field. The field goes first, since that's
// where the answer goes, and the options stay plain choices.
test("Claude Code's ask for a code: its masked field comes right under the card's line and the question, where the answer goes, and its options follow under the field as one row of quiet pills in Skip's look, each one's description its tooltip; a pill picks as an option does, pressed, then Send or Enter in the field, and the pick goes back together with the field's words; a plain ask keeps its option cards", async () => {
  const { file } = ownMock("askotp");
  const out = await chrome(`${STEER_PANEL}${ASK_LOOK}
    const outcome = conv => conv.messages.filter(m => m.role === "assistant" && m.text.startsWith("ask outcome: ")).map(m => JSON.parse(m.text.slice("ask outcome: ".length)));
    const fill = (input, text) => {
      input.value = text;
      input.dispatchEvent(new view.Event("input", { bubbles: true }));
    };
    // The card's parts, top to bottom.
    const order = card => [...card.querySelectorAll(".ask-title, .ask-guard, .ask-lead, .ask-header, .ask-text, .ask-options, input.ask-secret, .ask-pills, .ask-actions")].map(el => el.classList[0]);
    const pressed = card => [...card.querySelectorAll(".ask-pill")].map(b => b.getAttribute("aria-pressed"));
    const LOOK = ["borderTopLeftRadius", "borderTopWidth", "borderTopColor", "backgroundColor", "color", "fontSize", "fontWeight", "lineHeight", "paddingTop", "paddingLeft"];
    const style = el => {
      const s = view.getComputedStyle(el);
      return Object.fromEntries(LOOK.map(k => [k, s[k]]));
    };
    const seen = {};
    const chat = await tabChat();
    const { conv } = chat;
    try {
      // A plain ask: its option cards, as before, and no field.
      type("ASKFORM");
      enter();
      await S.until(() => cardOf()?.querySelector(".ask-opt"), 10000);
      seen.plain = { order: order(cardOf()), pills: cardOf().querySelectorAll(".ask-pill").length };
      option(cardOf(), "Nara").click();
      await S.until(() => !conv.busy && outcome(conv).length === 1, 10000);
      // Claude Code's ask for a code: a pill, the code, then Enter in the field.
      type("ASKOTP");
      enter();
      await S.until(() => cards().length === 2 && cardOf().querySelector("input.ask-secret"), 10000);
      const card = cardOf();
      const row = card.querySelector(".ask-pills");
      seen.code = {
        look: look(card),
        order: order(card),
        row: { role: row.getAttribute("role"), label: row.getAttribute("aria-label"), lines: new Set([...row.children].map(b => Math.round(b.getBoundingClientRect().top))).size },
        quiet: { pill: style(card.querySelector(".ask-pill")), skip: style(card.querySelector(".ask-skip")) },
        box: $("input").placeholder,
        field: card.querySelector("input.ask-secret").placeholder,
      };
      pill(card, "No code yet").click();
      pill(card, "I'll type it").click();
      seen.picked = { pressed: pressed(card), send: look(card).send, open: !said(card) };
      const field = card.querySelector("input.ask-secret");
      fill(field, "482913");
      field.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await S.until(() => !conv.busy && outcome(conv).length === 2, 10000);
      await S.until(() => said(cardOf()));
      seen.said = said(cardOf());
      // Again: a pill alone, then Send.
      type("ASKOTP");
      enter();
      await S.until(() => cards().length === 3 && cardOf().querySelector(".ask-pill"), 10000);
      seen.empty = look(cardOf()).send;
      pill(cardOf(), "No code yet").click();
      seen.one = look(cardOf()).send;
      cardOf().querySelector(".ask-send").click();
      await S.until(() => !conv.busy && outcome(conv).length === 3, 10000);
      seen.kept = /482913/.test(JSON.stringify(conv.messages.filter(m => m.role === "ask").map(m => m.answer)) + JSON.stringify(conv.draft ?? null) + $("input").value);
      seen.outcomes = outcome(conv);
    } finally {
      await closeTab(chat);
    }
    return seen;`, { file, id: "askotp", url: `${www()}/article.html?askotp` });
  assert.deepEqual(out.plain, { order: ["ask-title", "ask-header", "ask-text", "ask-options", "ask-actions"], pills: 0 }, "a plain ask keeps its option cards");
  assert.deepEqual(out.code.order, ["ask-title", "ask-guard", "ask-header", "ask-text", "ask-secret", "ask-pills", "ask-actions"], "the line, the question, the field, the pills");
  assert.equal(out.code.field, "Other: hidden as you type", "beside options, the field is the 'Other' Claude tells the user to type in");
  assert.deepEqual(out.code.look.questions, [{
    header: "Code",
    text: "What's the verification code from your email?",
    options: [],
    pills: [["I'll type it", "Type the code in the box below", "false"], ["No code yet", "The email hasn't come yet", "false"]],
    secret: "password",
    words: null,
  }], "its options are pills, each one's description its tooltip");
  assert.deepEqual(out.code.row, { role: "group", label: "What's the verification code from your email?", lines: 1 }, "one row");
  assert.deepEqual(out.code.quiet.pill, out.code.quiet.skip, "a pill looks as Skip does");
  assert.deepEqual([out.code.look.hint, out.code.look.send, out.code.box], ["", false, "Answer the agent's question above, or Skip"]);
  assert.deepEqual(out.picked, { pressed: ["true", "false"], send: true, open: true }, "a pill picks as an option does: one at a time, and Send may go");
  assert.deepEqual(out.said, ["What's the verification code from your email?", "→ ••••"]);
  assert.deepEqual([out.empty, out.one], [false, true], "Send waits for a pill or the code");
  assert.equal(out.kept, false, "the code stays out of the chat");
  assert.deepEqual(out.outcomes, [
    { action: "accept", content: { question_0: "Nara" } },
    { action: "accept", content: { question_0: "I'll type it", question_0_custom: "482913" } },
    { action: "accept", content: { question_0: "No code yet" } },
  ], "the pick goes back together with the field's words");
  await useMock();
});
