// zenius's agent sidebar (docs/agent-sidebar.md), headless: while the agent
// works. Enter queues a message, which goes out when the turn ends; Steer
// sends one into the running turn, or stops a turn that can't take it first;
// a request for permission; Stop and a failed turn put what waits back in the
// box, and a queued row's Edit its own message; and the agent's own question
// as Needs you's card, a password or a code among them. The shared setup is
// in sidebar-lib.mjs.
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
      rowOf("three").querySelector("button.remove").click();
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

// --- Edit on a queued row -----------------------------------------------------
// The pencil between Steer and ✕ puts the row's message back in the box, as
// Stop puts the whole queue back, and the user goes on with it there.

const QUEUED = `
  // A queued row's three buttons, and the files in the box.
  const buttonsOf = text => {
    const [steer, edit, remove] = rowOf(text).querySelectorAll("button");
    return { steer, edit, remove };
  };
  const files = () => [...$("attachments").querySelectorAll(".attachment")].map(el => [el.querySelector(".name").textContent, ["reading", "ready", "error"].find(state => el.classList.contains(state)) ?? el.className]);
  const box = () => ({ text: $("input").value, caret: [$("input").selectionStart, $("input").selectionEnd], focused: Services.focus.focusedElement === $("input") });
  // Each message goes in the queue while the agent works.
  const queue = async (conv, ...texts) => {
    for (const text of texts) {
      const n = conv.queue.length;
      type(text);
      enter();
      await S.until(() => conv.queue.length === n + 1);
    }
  };
  // The questions the chat shows, once it shows the last one sent: the panel
  // draws a change a moment after the chat has it.
  const shownQuestions = conv => S.until(() => questions().at(-1)?.[0] === lastQuestion(conv) && questions().map(([text]) => text), 5000);
  // One press of the mouse, the clickCount-th of its series, and what a press
  // there would hit: a row's or a file's button, or the box.
  const middle = el => {
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };
  const mouse = ([x, y], clickCount) => {
    for (const [type, buttons] of [["mousemove", 0], ["mousedown", 1], ["mouseup", 0]]) {
      view.synthesizeMouseEvent(type, x, y, { identifier: 0, button: 0, buttons, clickCount: type === "mousemove" ? 0 : clickCount, modifiers: 0, inputSource: 1 }, { isDOMEventSynthesized: false });
    }
  };
  const under = ([x, y]) => {
    const el = doc.elementFromPoint(x, y);
    const of = el?.closest("#queue-list li")?.querySelector(".text") ?? el?.closest(".attachment")?.querySelector(".name");
    return [of?.textContent ?? null, el?.title || el?.id || null];
  };
  // A steer ends the mock's SLOW turn at once; what's queued goes on from there.
  const endTurn = conv => A.steer(conv, { question: "wrap up" });
`;

test("a queued row has Steer, Edit and ✕, in that order: Edit is the pencil a sent message's Edit is, with its title, and the row keeps its size and its one line; at the sidebar's narrowest width, Zen's own floor and the Mac's 168 px alike, the buttons go under the text instead, to the right, where each is in reach, so the text still shows at 4em or more, its files' count beside it", async () => {
  const { file } = ownMock("rowlook");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const sidebar = win.document.getElementById("sidebar-box");
    const was = { width: sidebar.style.width, minWidth: sidebar.style.minWidth };
    const px = n => Math.round(n * 10) / 10;
    const at = el => el.getBoundingClientRect();
    const pencil = button => {
      const mark = view.getComputedStyle(button, "::before");
      return {
        title: button.title,
        name: button.getAttribute("aria-label"),
        picture: mark.maskImage.replace(/^.*\\/|"?\\)$/g, ""),
        mark: [mark.width, mark.height],
        color: view.getComputedStyle(button).color,
        size: [px(at(button).width), px(at(button).height)],
      };
    };
    const chat = await tabChat();
    const { conv } = chat;
    const res = {};
    try {
      sidebar.style.width = "420px";
      // The sent message's Edit, which goes while the agent works.
      type("first");
      enter();
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant"), 15000);
      res.sent = pencil(await S.until(() => $("messages").querySelector(".msg.user .actions button")));
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      const long = ["The third plan needs a page of numbers of its own", "Keep the second one shorter than the first"];
      A.setDraft(conv, { text: "", selection: "", attachments: [{ ...arg.FILE, state: "ready", error: "" }] });
      await queue(conv, ...long);
      const measure = text => {
        const row = rowOf(text);
        const words = row.querySelector(".text");
        const count = row.querySelector(".count");
        const buttons = [...row.querySelectorAll("button")];
        const inner = at(row).right - parseFloat(view.getComputedStyle(row).paddingRight) - parseFloat(view.getComputedStyle(row).borderRightWidth);
        // How many of the text's characters show whole.
        const range = doc.createRange();
        let shown = 0;
        while (shown < text.length) {
          range.setStart(words.firstChild, shown);
          range.setEnd(words.firstChild, shown + 1);
          if (at(range).right > at(words).right + 0.5) break;
          shown++;
        }
        const middle = el => at(el).top + at(el).height / 2;
        return {
          size: [px(at(row).width), px(at(row).height)],
          text: px(at(words).width),
          em: parseFloat(view.getComputedStyle(words).fontSize),
          shown,
          count: count ? { text: count.textContent, beside: Math.abs(middle(count) - middle(words)) < 3 && at(count).left >= at(words).right } : null,
          under: buttons.every(b => at(b).top >= at(words).bottom - 1),
          beside: buttons.every(b => at(b).left >= at(words).right && Math.abs(middle(b) - middle(words)) < 3),
          toTheRight: Math.abs(at(buttons.at(-1)).right - inner) < 1,
          gaps: buttons.slice(1).map((b, i) => px(at(b).left - at(buttons[i]).right)),
          inRow: buttons.every(b => at(b).left >= at(row).left && at(b).right <= at(row).right && at(b).bottom <= at(row).bottom),
          // What the user's click there would press.
          inReach: buttons.map(b => doc.elementFromPoint(at(b).left + at(b).width / 2, at(b).top + at(b).height / 2) === b),
        };
      };
      const narrow = async width => {
        sidebar.style.minWidth = width ? width + "px" : "";
        // Less than any floor: the sidebar takes its min-width.
        sidebar.style.width = "100px";
        await S.until(() => at($("queue")).width < 300);
        await S.sleep(100);
        return { sidebar: px(at(sidebar).width), rows: long.map(measure) };
      };
      const { steer, edit, remove } = buttonsOf(long[0]);
      res.buttons = [steer, edit, remove].map(b => [b.localName, b.textContent, b.title, b.getAttribute("aria-label")]);
      res.edit = pencil(edit);
      res.wide = { sidebar: px(at(sidebar).width), rows: long.map(measure) };
      // The row as it was before Edit: without it, and nothing else.
      edit.parentElement.hidden = true;
      res.without = measure(long[0]).size;
      edit.parentElement.hidden = false;
      res.floor = await narrow(null);
      res.mac = await narrow(168);
      return res;
    } finally {
      Object.assign(sidebar.style, was);
      await closeTab(chat);
    }`, { file, id: "rowlook", url: `${www()}/article.html?rowlook`, FILE });
  const all = JSON.stringify(out);
  assert.deepEqual(out.buttons, [
    ["button", "Steer", "Send it now, into the agent's turn", null],
    ["button", "", "Edit", "Edit"],
    ["button", "✕", "Don't send it", "Don't send it"],
  ]);
  assert.deepEqual(out.edit, out.sent, "the sent message's pencil, title, color and size");
  assert.equal(out.sent.picture, "pencil.svg", all);
  assert.equal(out.wide.sidebar, 420, all);
  assert.deepEqual(out.wide.rows[0].size, out.without, "the row is as large as it was without Edit");
  for (const row of out.wide.rows) {
    assert.deepEqual([row.beside, row.under, row.toTheRight, row.inReach], [true, false, true, [true, true, true]], `one line at 420 px: ${all}`);
  }
  assert.ok(out.floor.sidebar < 300 && out.mac.sidebar === 168, `the sidebar didn't narrow: ${all}`);
  for (const row of [out.wide, out.floor, out.mac].flatMap(({ rows }) => rows)) {
    assert.deepEqual(row.gaps, [6, 6], `the buttons are as far apart as Steer and ✕ were: ${all}`);
  }
  for (const [name, { rows }] of Object.entries({ "Zen's floor": out.floor, "168 px": out.mac })) {
    for (const row of rows) {
      assert.ok(row.text >= row.em * 4 && row.shown >= 6, `at ${name} the row's text doesn't show: ${JSON.stringify(row)}; ${all}`);
      assert.deepEqual([row.inRow, row.toTheRight, row.inReach], [true, true, [true, true, true]], `at ${name} a button is out of reach: ${all}`);
    }
    assert.deepEqual(rows[0].count, { text: "1 file", beside: true }, `at ${name} the files' count stays beside the text: ${all}`);
    assert.equal(rows[0].under, true, `at ${name} the buttons of the row with a count go under its text: ${all}`);
  }
  assert.equal(out.mac.rows[1].under, true, `at 168 px the other row's too: ${all}`);
  await useMock();
});

test("Edit on a queued row puts that message back in the box with its files and its selection, before the words the box holds, a blank line between, with the box focused and the caret at the message's end; another's selection goes in as a quote; the other messages stay queued, in order; sent again while the agent works, it goes to the queue's end, whole, and each goes as a turn ends", async () => {
  const { file, log } = ownMock("rowedit");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const chat = await tabChat();
    const { conv } = chat;
    const attach = (name, text, selection = "") => {
      A.setDraft(conv, { text: "", selection, attachments: [{ ...arg.FILE, name, text, uri: "file:///tmp/" + name, state: "ready", error: "" }] });
      conv.emit({ type: "draft" });
    };
    const chip = () => ($("chip").hidden ? null : $("chip-text").textContent);
    const seen = {};
    try {
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      attach("two.txt", "file two", "first sel");
      await queue(conv, "two", "three");
      A.setDraft(conv, { text: "", selection: "other sel\\nline 2", attachments: [] });
      await queue(conv, "four", "five");
      // What the box holds as Edit is pressed: words, and a file of its own.
      attach("mine.txt", "file mine");
      type("typed\\nand more");
      const asked = conv.messages.length;
      seen.queued = rows();
      buttonsOf("two").edit.click();
      seen.first = { rows: rows(), box: box(), chip: chip(), files: files(), bar: bar() };
      buttonsOf("four").edit.click();
      seen.second = { rows: rows(), box: box(), chip: chip(), files: files() };
      seen.sent = conv.messages.length - asked;
      // The user goes on with it, and sends it again.
      const words = $("input").value.replace("four", "four, longer");
      type(words);
      enter();
      await S.until(() => conv.queue.length === 3);
      seen.again = { rows: rows(), box: $("input").value, chip: chip(), files: files() };
      await endTurn(conv);
      await S.until(() => !conv.busy && !conv.queue.length && lastQuestion(conv) === words, 30000);
      seen.questions = await shownQuestions(conv);
      seen.selection = conv.messages.findLast(m => m.role === "user").selection;
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "rowedit", url: `${www()}/article.html?rowedit`, FILE });
  assert.deepEqual(out.queued, ["two · 1 file", "three", "four", "five"]);
  assert.deepEqual(out.first, {
    rows: ["three", "four", "five"],
    box: { text: "two\n\ntyped\nand more", caret: [3, 3], focused: true },
    chip: "first sel",
    files: [["mine.txt", "ready"], ["two.txt", "ready"]],
    bar: { send: false, steer: true, stop: true },
  }, "only its own message came back, whole, before what was typed");
  const four = "> other sel\n> line 2\n\nfour";
  assert.deepEqual(out.second, {
    rows: ["three", "five"],
    box: { text: `${four}\n\ntwo\n\ntyped\nand more`, caret: [four.length, four.length], focused: true },
    chip: "first sel",
    files: [["mine.txt", "ready"], ["two.txt", "ready"]],
  }, "the box's selection stays, so the other message's is a quote before its words");
  assert.equal(out.sent, 0, "nothing went to the agent");
  const words = `${four}, longer\n\ntwo\n\ntyped\nand more`;
  assert.deepEqual(out.again, { rows: ["three", "five", `${words} · 2 files`], box: "", chip: null, files: [] }, "sent again, it waits after the others");
  assert.deepEqual(out.questions, ["SLOW one", "wrap up", "three", "five", words]);
  assert.equal(out.selection, "first sel");
  const prompts = turnsOf(log).filter(m => m.method === "session/prompt");
  assert.deepEqual(prompts.map(lastLine), ["SLOW one", "three", "five", "and more"], "each went once, as a turn ended");
  assert.deepEqual(
    prompts.map(m => m.params.prompt.filter(b => b.type === "resource" && b.resource.uri.startsWith("file:")).map(b => b.resource.text)),
    [[], [], [], ["File: mine.txt\n\nfile mine", "File: two.txt\n\nfile two"]],
    "with the bytes of its own file and the box's"
  );
  await useMock();
});

test("a message taken back by Edit goes nowhere until the user sends it: the turn ends, the next queued message goes, and it waits in the box; sent again with the agent idle, it goes at once", async () => {
  const { file, log } = ownMock("rowwait");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    try {
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      await queue(conv, "two", "three");
      buttonsOf("two").edit.click();
      await endTurn(conv);
      await S.until(() => !conv.busy && lastQuestion(conv) === "three", 30000);
      await S.sleep(600);
      seen.ended = { busy: conv.busy, rows: rows(), box: box(), questions: questions().map(([text]) => text), bar: bar() };
      type("two, better");
      enter();
      await S.until(() => lastQuestion(conv) === "two, better", 5000);
      seen.sent = { rows: rows(), box: $("input").value };
      await S.until(() => !conv.busy, 15000);
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "rowwait", url: `${www()}/article.html?rowwait` });
  assert.deepEqual(out.ended, {
    busy: false,
    rows: null,
    box: { text: "two", caret: [3, 3], focused: true },
    questions: ["SLOW one", "wrap up", "three"],
    bar: { send: true, steer: false, stop: false },
  });
  assert.deepEqual(out.sent, { rows: null, box: "" }, "at once, with no wait in the queue");
  assert.deepEqual(turnsOf(log).filter(m => m.method === "session/prompt").map(lastLine), ["SLOW one", "three", "two, better"]);
  await useMock();
});

test("Edit as the turn ends: pressed before the next message goes, its message is back in the box and the one after it goes; pressed on a row whose message has gone, by the queue or by its own Steer, it changes nothing: the message goes once, the box keeps its words and its caret, and no row is left", async () => {
  const { file, log } = ownMock("rowrace");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    // Act at one change of the chat's, once: as the agent's turn ends and as
    // the queue moves on, where a press can come between the two.
    const atChange = (when, act) => {
      const off = conv.subscribe(change => {
        if (when(change)) {
          off();
          act();
        }
      });
    };
    try {
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      // Before: the turn is over, and the queue hasn't moved on yet.
      await queue(conv, "two", "three", "SLOW four", "five");
      type("typed");
      const { edit: early } = buttonsOf("two");
      atChange(change => change.type === "busy" && !conv.busy, () => {
        early.click();
        seen.early = { queue: conv.queue.map(m => m.question), box: box() };
      });
      await endTurn(conv);
      await running(conv, "SLOW four");
      seen.earlyAfter = { rows: rows(), box: $("input").value };
      // After: the queue has let the message go, in the same moment.
      type("mine");
      $("input").setSelectionRange(2, 2);
      const { edit: late } = buttonsOf("five");
      atChange(change => change.type === "queue" && !conv.queue.length, () => {
        late.click();
        seen.late = { rows: rows(), box: box().text };
      });
      await endTurn(conv);
      await S.until(() => !conv.busy && lastQuestion(conv) === "five", 30000);
      // And once more, long after.
      late.click();
      seen.lateAfter = { rows: rows(), box: box().text, caret: box().caret };
      // Its own Steer went first: the message is on its way to the agent.
      type("SLOW six");
      enter();
      await running(conv, "SLOW six");
      await queue(conv, "seven");
      const { steer, edit } = buttonsOf("seven");
      steer.click();
      edit.click();
      seen.steered = { rows: rows(), box: $("input").value, queue: conv.queue.length };
      await S.until(() => !conv.busy, 15000);
      seen.steeredAfter = { rows: rows(), box: $("input").value };
      seen.questions = await shownQuestions(conv);
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "rowrace", url: `${www()}/article.html?rowrace` });
  assert.deepEqual(out.early, { queue: ["three", "SLOW four", "five"], box: { text: "two\n\ntyped", caret: [3, 3], focused: true } }, "Edit first: back in the box");
  assert.deepEqual(out.earlyAfter, { rows: ["five"], box: "two\n\ntyped" }, "and it stays there as the others go");
  assert.deepEqual(out.late, { rows: null, box: "mine" }, "the turn's end first: Edit does nothing, and the row is gone");
  assert.deepEqual(out.lateAfter, { rows: null, box: "mine", caret: [2, 2] });
  assert.deepEqual(out.steered, { rows: null, box: "", queue: 0 }, "Steer first: Edit does nothing");
  assert.deepEqual(out.steeredAfter, { rows: null, box: "" });
  assert.deepEqual(out.questions, ["SLOW one", "wrap up", "three", "SLOW four", "wrap up", "five", "SLOW six", "seven"], "each message once, and never 'two'");
  assert.deepEqual(turnsOf(log).map(m => [m.method, lastLine(m)]), [
    ["session/prompt", "SLOW one"],
    ["_session/steering", "wrap up"],
    ["session/prompt", "three"],
    ["session/prompt", "SLOW four"],
    ["_session/steering", "wrap up"],
    ["session/prompt", "five"],
    ["session/prompt", "SLOW six"],
    ["_session/steering", "seven"],
  ], "and once to the agent");
  await useMock();
});

test("a send still waiting for its file to be read, when a queued message comes back into the box, is off, by Edit and by Stop: nothing goes with it, and what the box holds waits for the user's next Enter, which sends it all, files read", async () => {
  const { file, log } = ownMock("rowfiles");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    // A file the panel still reads, in the box with words, and Enter.
    const sendReading = async (name, words) => {
      const read = A.newDraftFile({ name, kind: "text" });
      A.setDraft(conv, { text: "", selection: "", attachments: [read] });
      conv.emit({ type: "draft" });
      type(words);
      enter();
      await S.sleep(200);
      return () => A.fileRead(read, { info: "1 KB", uri: "file:///tmp/" + name, text: "file " + name, truncated: false });
    };
    try {
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      await queue(conv, "two", "three");
      const endRead = await sendReading("late.txt", "with a file");
      seen.waits = { rows: rows(), box: $("input").value, files: files() };
      buttonsOf("two").edit.click();
      endRead();
      await S.sleep(300);
      seen.edited = { rows: rows(), box: box(), files: files() };
      enter();
      await S.until(() => conv.queue.length === 2);
      seen.again = { rows: rows(), box: $("input").value };
      // Stop puts the whole queue back, and nothing goes after it.
      const endLater = await sendReading("later.txt", "and more");
      $("stop").click();
      endLater();
      await S.until(() => !conv.busy, 10000);
      await S.sleep(600);
      seen.stopped = { rows: rows(), box: $("input").value, files: files(), questions: questions().map(([text]) => text) };
      enter();
      await S.until(() => conv.messages.filter(m => m.role === "user").length === 2, 5000);
      await S.until(() => !conv.busy, 15000);
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "rowfiles", url: `${www()}/article.html?rowfiles` });
  assert.deepEqual(out.waits, { rows: ["two", "three"], box: "with a file", files: [["late.txt", "reading"]] }, "Enter waits for the file");
  assert.deepEqual(out.edited, { rows: ["three"], box: { text: "two\n\nwith a file", caret: [3, 3], focused: true }, files: [["late.txt", "ready"]] }, "the file's read sends nothing");
  assert.deepEqual(out.again, { rows: ["three", "two\n\nwith a file · 1 file"], box: "" }, "the next Enter does");
  assert.deepEqual(out.stopped, {
    rows: null,
    box: "three\n\ntwo\n\nwith a file\n\nand more",
    files: [["later.txt", "ready"], ["late.txt", "ready"]],
    questions: ["SLOW one"],
  }, "nothing goes after a Stop");
  const prompts = turnsOf(log).filter(m => m.method === "session/prompt");
  assert.equal(prompts.length, 2);
  assert.deepEqual(prompts[1].params.prompt.filter(b => b.type === "resource" && b.resource.uri.startsWith("file:")).map(b => b.resource.text), ["File: later.txt\n\nfile later.txt", "File: late.txt\n\nfile late.txt"]);
  await useMock();
});

// The panel waits for one send's files at a time (waitingFor), but each
// chat counts the times its queued messages came back into its box
// (conv.backToBox): a send that waited over such a time is off, whichever
// chat the panel showed and whichever chat's send waited after it.
const TWO_CHATS = `
  // Show a chat's tab: the panel shows that chat's box and rows.
  const show = async ({ tab, conv: shown }) => {
    win.gBrowser.selectedTab = tab;
    await S.until(() => g.conversationFor(win.gBrowser.selectedTab) === shown && $("input").value === (shown.draft?.text ?? ""));
  };
  // A file the panel still reads, in the shown chat's box with words, and Enter.
  const sendReading = async (target, name, words) => {
    const read = A.newDraftFile({ name, kind: "text" });
    A.setDraft(target, { text: "", selection: "", attachments: [read] });
    target.emit({ type: "draft" });
    type(words);
    enter();
    await S.sleep(200);
    return () => A.fileRead(read, { info: "1 KB", uri: "file:///tmp/" + name, text: "file " + name, truncated: false });
  };
  const userCount = target => target.messages.filter(m => m.role === "user").length;
`;
const sessionPrompts = (log, sessionId) => turnsOf(log).filter(m => m.method === "session/prompt" && m.params.sessionId === sessionId);
const fileTexts = prompt => prompt.params.prompt.filter(b => b.type === "resource" && b.resource.uri.startsWith("file:")).map(b => b.resource.text);

test("two chats' sends wait for their files, the second chat's after the first's: Edit in the first chat still puts its send off. What came back, the waiting words and both files wait in that chat's box, in order, its other rows stay queued in order, the second chat's box keeps its words and file, and each goes only with the user's next Enter in its chat", async () => {
  const { file, log } = ownMock("twowaits");
  const out = await chrome(`${STEER_PANEL}${QUEUED}${TWO_CHATS}
    const other = await tabChat();
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    try {
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      await queue(conv, "two");
      A.setDraft(conv, { text: "", selection: "", attachments: [{ ...arg.FILE, name: "three.txt", text: "file three", uri: "file:///tmp/three.txt", state: "ready", error: "" }] });
      conv.emit({ type: "draft" });
      await queue(conv, "three", "four");
      const endFirst = await sendReading(conv, "late.txt", "with a file");
      seen.first = { rows: rows(), box: $("input").value, files: files() };
      await show(other);
      const endOther = await sendReading(other.conv, "other.txt", "other words");
      seen.other = { rows: rows(), box: $("input").value, files: files() };
      await show(chat);
      buttonsOf("three").edit.click();
      endFirst();
      await S.sleep(300);
      seen.edited = { rows: rows(), box: box(), files: files() };
      endOther();
      await S.sleep(300);
      seen.still = { rows: rows(), box: $("input").value, files: files(), busy: conv.busy, asked: userCount(conv) };
      // The turn ends: the rows go, each as a turn ends, and the box's words wait.
      await endTurn(conv);
      await S.until(() => !conv.busy && !conv.queue.length, 30000);
      await S.sleep(300);
      seen.drained = { rows: rows(), box: $("input").value, files: files() };
      await show(other);
      seen.otherBack = { rows: rows(), box: $("input").value, files: files(), asked: userCount(other.conv) };
      enter();
      await S.until(() => userCount(other.conv) === 1 && !other.conv.busy, 15000);
      await show(chat);
      enter();
      await S.until(() => conv.messages.findLast(m => m.role === "user")?.text === "three\\n\\nwith a file" && !conv.busy, 15000);
      seen.questions = await shownQuestions(conv);
      seen.sessions = { first: conv.sessionId, other: other.conv.sessionId };
      return seen;
    } finally {
      await closeTab(chat);
      await closeTab(other);
    }`, { file, id: "twowaits", url: `${www()}/article.html?twowaits`, FILE });
  assert.deepEqual(out.first, { rows: ["two", "three · 1 file", "four"], box: "with a file", files: [["late.txt", "reading"]] }, "the first chat's send waits for its file");
  assert.deepEqual(out.other, { rows: null, box: "other words", files: [["other.txt", "reading"]] }, "so does the second chat's, after it");
  assert.deepEqual(out.edited, {
    rows: ["two", "four"],
    box: { text: "three\n\nwith a file", caret: [5, 5], focused: true },
    files: [["late.txt", "ready"], ["three.txt", "ready"]],
  }, "the first chat's file read sends nothing: Edit's message, the waiting words and both files stay in the box");
  assert.deepEqual(out.still, { rows: ["two", "four"], box: "three\n\nwith a file", files: [["late.txt", "ready"], ["three.txt", "ready"]], busy: true, asked: 1 }, "nor does the second chat's read, with the first chat shown");
  assert.deepEqual(out.drained, { rows: null, box: "three\n\nwith a file", files: [["late.txt", "ready"], ["three.txt", "ready"]] }, "the other rows went as the turns ended, and the box still waits");
  assert.deepEqual(out.otherBack, { rows: null, box: "other words", files: [["other.txt", "ready"]], asked: 0 }, "the second chat's box kept its words and file");
  assert.deepEqual(out.questions, ["SLOW one", "wrap up", "two", "four", "three\n\nwith a file"]);
  const first = sessionPrompts(log, out.sessions.first);
  assert.deepEqual(first.map(lastLine), ["SLOW one", "two", "four", "with a file"], "the first chat's rows went in order, and its box's message only with the next Enter");
  assert.deepEqual(first.map(fileTexts), [[], [], [], ["File: late.txt\n\nfile late.txt", "File: three.txt\n\nfile three"]], "with both files, the box's own first");
  const second = sessionPrompts(log, out.sessions.other);
  assert.deepEqual(second.map(lastLine), ["other words"]);
  assert.deepEqual(second.map(fileTexts), [["File: other.txt\n\nfile other.txt"]]);
  await useMock();
});

test("a send waiting for its file is off too when its chat's queued messages come back while the panel shows another chat (a Stop from elsewhere), and the user is back before the file is read: nothing goes until the user's next Enter, which sends it all, once, also when pressed before the file is read", async () => {
  const { file, log } = ownMock("awaywait");
  const out = await chrome(`${STEER_PANEL}${QUEUED}${TWO_CHATS}
    const other = await tabChat();
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    // The send waiting for a file is off once the queue comes back, by a Stop
    // in another window or the task card's, while this panel shows the other chat.
    const awayStop = async (question, toQueue, name, words) => {
      type(question);
      enter();
      await running(conv, question);
      await queue(conv, ...toQueue);
      const endRead = await sendReading(conv, name, words);
      await show(other);
      A.cancel(conv);
      await S.until(() => !conv.busy, 10000);
      const away = { text: conv.draft?.text ?? null, files: (conv.draft?.attachments ?? []).map(item => [item.name, item.state]), otherBox: $("input").value };
      await show(chat);
      return { endRead, away };
    };
    try {
      // The user's Enter after the file is read.
      const first = await awayStop("SLOW one", ["two", "three"], "late.txt", "with a file");
      seen.away = first.away;
      first.endRead();
      await S.sleep(600);
      seen.back = { rows: rows(), box: $("input").value, files: files(), questions: questions().map(([text]) => text) };
      enter();
      await S.until(() => userCount(conv) === 2 && !conv.busy, 15000);
      // The user's Enter before the file is read: the box no longer says it
      // waits, and that Enter's own send goes once the file is read.
      const second = await awayStop("SLOW two", ["four"], "later.txt", "and more");
      seen.hint = $("input").placeholder === "Reading the files\u2026";
      enter();
      await S.sleep(200);
      second.endRead();
      await S.until(() => userCount(conv) === 4 && !conv.busy, 15000).catch(() => {});
      await S.sleep(600);
      seen.pressed = { rows: rows(), box: $("input").value, files: files(), asked: userCount(conv) };
      seen.questions = await shownQuestions(conv);
      seen.session = conv.sessionId;
      return seen;
    } finally {
      await closeTab(chat);
      await closeTab(other);
    }`, { file, id: "awaywait", url: `${www()}/article.html?awaywait` });
  assert.deepEqual(out.away, { text: "two\n\nthree\n\nwith a file", files: [["late.txt", "reading"]], otherBox: "" }, "the queue came back while the other chat was shown");
  assert.deepEqual(out.back, { rows: null, box: "two\n\nthree\n\nwith a file", files: [["late.txt", "ready"]], questions: ["SLOW one"] }, "the file's read sends nothing");
  assert.deepEqual(out.pressed, { rows: null, box: "", files: [], asked: 4 }, "an Enter pressed before the file is read sends it all once the file is");
  assert.equal(out.hint, false, "back in the chat, its box doesn't say it waits for the files: that send is off");
  assert.deepEqual(out.questions, ["SLOW one", "two\n\nthree\n\nwith a file", "SLOW two", "four\n\nand more"]);
  const prompts = sessionPrompts(log, out.session);
  assert.deepEqual(prompts.map(lastLine), ["SLOW one", "with a file", "SLOW two", "and more"], "each went once");
  assert.deepEqual(prompts.map(fileTexts), [[], ["File: late.txt\n\nfile late.txt"], [], ["File: later.txt\n\nfile later.txt"]]);
  await useMock();
});

test("a double or triple click on Edit takes back that row's message alone, though the row above it is under the pointer by the second press; a press of its own there takes that one back too; and the caret is at the message's end whatever line ends the box's words came with", async () => {
  const { file } = ownMock("rowdouble");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    try {
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      await queue(conv, "two", "three");
      const at = middle(buttonsOf("three").edit);
      seen.before = under(at);
      mouse(at, 1);
      seen.first = { under: under(at), rows: rows(), box: $("input").value };
      mouse(at, 2);
      mouse(at, 3);
      seen.series = { rows: rows(), box: box() };
      mouse(at, 1);
      seen.own = { rows: rows(), box: $("input").value };
      // The phone's message can hold one; the box makes it a line end of its
      // own. Back in the box, it's before the next message Edit takes back.
      type("typed");
      A.enqueue(conv, { question: "from\\r\\nthe phone", source: "phone" });
      A.enqueue(conv, { question: "mine" });
      await S.until(() => rows()?.length === 2);
      const edit = () => $("queue-list").querySelector("button.edit").click();
      edit();
      seen.phone = box();
      edit();
      seen.next = box();
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "rowdouble", url: `${www()}/article.html?rowdouble` });
  assert.deepEqual(out.before, ["three", "Edit"]);
  assert.deepEqual(out.first, { under: ["two", "Edit"], rows: ["two"], box: "three" }, "the row above is under the pointer now");
  assert.deepEqual(out.series, { rows: ["two"], box: { text: "three", caret: [5, 5], focused: true } }, "a double click's second press takes nothing back, nor the focus, and a triple's third neither");
  assert.deepEqual(out.own, { rows: null, box: "two\n\nthree" });
  assert.deepEqual(out.phone, { text: "from\nthe phone\n\ntyped", caret: [14, 14], focused: true });
  assert.deepEqual(out.next, { text: "mine\n\nfrom\nthe phone\n\ntyped", caret: [4, 4], focused: true });
  await useMock();
});

test("a double click on Edit leaves the box as one press does: a file that came back stays, though its ✕ is under the pointer by the second press, and the box keeps the focus, with the caret at the end of a message of one line, three or five and nothing selected, after a third press too; the presses after it work as ever: one on the ✕ takes the file off, and two in the box select a word", async () => {
  const { file } = ownMock("rowseries");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const sidebar = win.document.getElementById("sidebar-box");
    const was = sidebar.style.width;
    const chat = await tabChat();
    const { conv } = chat;
    const fill = names => {
      A.setDraft(conv, { text: "", selection: "", attachments: names.map(name => ({ ...arg.FILE, name, uri: "file:///tmp/" + name, state: "ready", error: "" })) });
      conv.emit({ type: "draft" });
    };
    const names = () => files().map(([name]) => name);
    const seen = { tried: [] };
    try {
      sidebar.style.width = "420px";
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      // Where a file's ✕ comes up depends on the font: the first of these
      // names that brings one under the pointer.
      for (const more of ["", " 2", " May", " 2026", " (new)", " Dec 21", " to Paris", " for two", " (draft 2)"]) {
        const second = "Flight confirmation" + more + ".pdf";
        fill(["budget.xlsx", second]);
        await queue(conv, "two");
        const at = middle(buttonsOf("two").edit);
        mouse(at, 1);
        await S.sleep(100);
        const over = under(at);
        seen.tried.push([second, over]);
        if (over[1] === "Remove") {
          mouse(at, 2);
          await S.sleep(100);
          seen.files = { over, text: $("input").value, both: names().join() === ["budget.xlsx", second].join() };
          // A press of its own, on the same ✕.
          mouse(at, 1);
          await S.sleep(100);
          seen.off = !names().includes(over[0]) && names().length === 1;
          break;
        }
        fill([]);
      }
      // The box grows with the message, so the second press lands on the
      // chat, on the box's edge or, from some height on, on its words.
      seen.lines = {};
      for (const n of [1, 3, 5]) {
        fill([]);
        const text = Array.from({ length: n }, (_, i) => "Revised line " + (i + 1) + ", which runs on under the pencil").join("\\n");
        await queue(conv, text);
        const at = middle(buttonsOf(text).edit);
        mouse(at, 1);
        await S.sleep(100);
        const over = under(at)[1];
        const asLeft = () => ({ whole: $("input").value === text, atEnd: box().caret.join() === [text.length, text.length].join(), focused: box().focused });
        mouse(at, 2);
        await S.sleep(100);
        const second = asLeft();
        mouse(at, 3);
        await S.sleep(100);
        seen.lines[n] = { over, second, third: asLeft() };
      }
      // A new double click, on the box's first word.
      const r = $("input").getBoundingClientRect();
      const word = [r.left + 20, r.top + 10];
      mouse(word, 1);
      mouse(word, 2);
      seen.word = $("input").value.slice(...box().caret).trim();
      return seen;
    } finally {
      sidebar.style.width = was;
      await closeTab(chat);
    }`, { file, id: "rowseries", url: `${www()}/article.html?rowseries`, FILE });
  const all = JSON.stringify(out);
  assert.ok(out.files, `no name brought a file's ✕ under the pointer: ${all}`);
  assert.deepEqual([out.files.text, out.files.both], ["two", true], `the second press took no file off: ${all}`);
  assert.equal(out.off, true, `a new press on the ✕ takes its file off: ${all}`);
  assert.equal(out.lines[5].over, "input", `with five lines the second press is over the box's words: ${all}`);
  const left = { whole: true, atEnd: true, focused: true };
  for (const n of [1, 3, 5]) {
    assert.deepEqual([out.lines[n].second, out.lines[n].third], [left, left], `${n} lines: the box keeps the focus, the caret at the end and nothing selected: ${all}`);
  }
  assert.equal(out.word, "Revised", `a new double click selects a word: ${all}`);
  await useMock();
});

test("a double or triple click on a queued row's ✕ drops that message alone, and one on its Steer sends that message alone into the agent's turn, though the row above it is under the pointer by the second press: the other rows stay queued, in order; a press of its own there works as ever, on that row", async () => {
  const { file, log } = ownMock("rowpress");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const chat = await tabChat();
    const { conv } = chat;
    // Three presses in one series on the lowest row's button, then one of its
    // own: what the second was over, and the rows after each.
    const presses = async button => {
      const at = middle(buttonsOf(rows().at(-1))[button]);
      mouse(at, 1);
      await S.sleep(100);
      const over = under(at);
      mouse(at, 2);
      await S.sleep(100);
      const second = rows();
      mouse(at, 3);
      await S.sleep(100);
      const third = rows();
      mouse(at, 1);
      await S.sleep(100);
      return { over, second, third, own: rows() };
    };
    const seen = {};
    try {
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      await queue(conv, "two", "three", "four");
      seen.remove = await presses("remove");
      await queue(conv, "five", "six");
      seen.steer = await presses("steer");
      await S.until(() => questions().length > 2, 5000);
      await S.sleep(300);
      seen.questions = questions();
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "rowpress", url: `${www()}/article.html?rowpress` });
  assert.deepEqual(out.remove, { over: ["three", "Don't send it"], second: ["two", "three"], third: ["two", "three"], own: ["two"] }, "✕ drops one message a click, single, double or triple");
  assert.deepEqual(out.steer, { over: ["five", "Send it now, into the agent's turn"], second: ["two", "five"], third: ["two", "five"], own: ["two"] }, "Steer takes one row a click");
  assert.deepEqual(out.questions, [["HOLDTURN", null], ["six", STEERED], ["five", STEERED]]);
  assert.deepEqual(turnsOf(log).filter(m => m.method === "_session/steering").map(lastLine), ["six", "five"], "and each went to the agent once");
  await useMock();
});

test("a series of presses that began on a queued row's button counts as one for as long as it goes on, over a second in all; a press over a second after its last one works whatever its count, as when a Mac's first click only brought Zen to the front: on Stop, it stops the turn", async () => {
  const { file } = ownMock("rowlater");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    try {
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      await queue(conv, "two", "three", "four");
      const at = middle(buttonsOf("four").remove);
      const from = view.performance.now();
      for (let n = 1; n <= 13; n++) {
        mouse(at, n);
        await S.sleep(100);
      }
      seen.series = { rows: rows(), overASecond: view.performance.now() - from > 1000 };
      await S.sleep(1100);
      seen.busy = conv.busy;
      mouse(middle($("stop")), 2);
      await S.until(() => !conv.busy, 5000);
      seen.stopped = { rows: rows(), box: $("input").value };
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: "rowlater", url: `${www()}/article.html?rowlater` });
  assert.deepEqual(out.series, { rows: ["two", "three"], overASecond: true }, "thirteen presses drop one message");
  assert.equal(out.busy, true, "the turn ran until the press on Stop");
  assert.deepEqual(out.stopped, { rows: null, box: "two\n\nthree" }, "Stop put the queue back in the box");
  await useMock();
});

test("a double click on the ✕ of the box's selection, or of its only file, takes that off alone, though the box shrinks and a queued row's button is under the pointer by the second press: no queued message goes, and a press of its own there works as ever", async () => {
  const { file } = ownMock("rowbox");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const sidebar = win.document.getElementById("sidebar-box");
    const was = sidebar.style.width;
    const chat = await tabChat();
    const { conv } = chat;
    const TEXTS = ["two", "three"];
    const fill = draft => {
      A.setDraft(conv, { text: "", selection: "", attachments: [], ...draft });
      conv.emit({ type: "draft" });
    };
    const seen = { tried: [] };
    // Where the ✕ and the rows come up depends on the font: the first of
    // these widths that brings a row's button under the pointer.
    const doubleClick = async (draft, button) => {
      for (const width of [420, 380, 360, 340, 320, 300, 280, 260, 240]) {
        sidebar.style.width = width + "px";
        fill(draft);
        await S.sleep(100);
        const before = rows();
        const at = middle(button());
        mouse(at, 1);
        await S.sleep(100);
        const over = under(at);
        seen.tried.push([width, ...over]);
        if (TEXTS.includes(over[0]) && over[1]) {
          const off = $("chip").hidden && !files().length;
          mouse(at, 2);
          await S.sleep(100);
          const second = { rows: rows(), box: $("input").value };
          mouse(at, 1);
          await S.sleep(100);
          return { off, before, second, own: rows()?.length ?? 0 };
        }
      }
      return null;
    };
    try {
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      await queue(conv, ...TEXTS);
      seen.selection = await doubleClick({ selection: "words picked on the page" }, () => $("chip-remove"));
      fill({});
      await queue(conv, ...TEXTS.filter(text => !rowOf(text)));
      seen.file = await doubleClick({ attachments: [{ ...arg.FILE, name: "Flight confirmation.pdf", state: "ready", error: "" }] }, () => $("attachments").querySelector("button.remove"));
      return seen;
    } finally {
      sidebar.style.width = was;
      await closeTab(chat);
    }`, { file, id: "rowbox", url: `${www()}/article.html?rowbox`, FILE });
  for (const what of ["selection", "file"]) {
    const all = `${what}: ${JSON.stringify(out)}`;
    assert.ok(out[what], `no width brought a row's button under the pointer: ${all}`);
    const { off, before, second, own } = out[what];
    assert.deepEqual([off, before.length], [true, 2], `the first press takes it off the box: ${all}`);
    assert.deepEqual(second, { rows: before, box: "" }, `the second touches no queued message: ${all}`);
    assert.equal(own, 1, `a press of its own takes the row it's on: ${all}`);
  }
  await useMock();
});

test("Edit from the keyboard, and to a screen reader: Tab reaches it between Steer and ✕, and Shift+Tab goes back to it; Enter and Space on it do what a click does, and an Enter held down sends nothing; each of a row's buttons has its name, then its message as its description, Steer's after what it does", async () => {
  const { file } = ownMock("rowkeys");
  const out = await chrome(`${STEER_PANEL}${QUEUED}
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!tip.beginInputTransactionForTests(win)) throw new Error("no input transaction");
    const CODES = { Tab: ["Tab", 9], Enter: ["Enter", 13], " ": ["Space", 32], Shift: ["ShiftLeft", 16] };
    const keyOf = (key, more = {}) => new win.KeyboardEvent("", { key, code: CODES[key][0], keyCode: CODES[key][1], ...more });
    const press = key => {
      tip.keydown(keyOf(key));
      tip.keyup(keyOf(key));
    };
    const focused = () => Services.focus.focusedElement;
    // The focused button of a row: which row's, and which one.
    const where = () => {
      const el = focused();
      const row = el?.closest?.("#queue-list li");
      return row ? [row.querySelector(".text").textContent, el.textContent || el.title] : (el?.id ?? null);
    };
    const chat = await tabChat();
    const { conv } = chat;
    const seen = {};
    try {
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      await queue(conv, "two", "three", "four\\nin two lines");
      // What a screen reader hears: Gecko's accessibility service, let go of
      // after (a11y.test.mjs).
      const heard = await (async () => {
        const svc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
        const buttons = [...$("queue-list").querySelectorAll("button")];
        await S.until(() => buttons.every(b => svc.getAccessibleFor(b)?.name), 10000);
        return buttons.map(b => {
          const acc = svc.getAccessibleFor(b);
          return [acc.role === Ci.nsIAccessibleRole.ROLE_PUSHBUTTON ? "button" : acc.role, acc.name, acc.description];
        });
      })();
      seen.heard = heard;
      buttonsOf("two").steer.focus();
      seen.tab = [where()];
      for (let i = 0; i < 3; i++) {
        press("Tab");
        seen.tab.push(where());
      }
      tip.keydown(keyOf("Shift"));
      press("Tab");
      press("Tab");
      tip.keyup(keyOf("Shift"));
      seen.back = where();
      // Enter, held: the press edits, and its repeats come to the box.
      tip.keydown(keyOf("Enter"));
      seen.enter = { rows: rows(), box: box() };
      for (let i = 0; i < 3; i++) {
        tip.keydown(keyOf("Enter", { repeat: true }));
        await S.sleep(40);
      }
      tip.keyup(keyOf("Enter"));
      await S.sleep(200);
      seen.held = { rows: rows(), box: box() };
      // Space, on the next row's.
      buttonsOf("three").edit.focus();
      press(" ");
      seen.space = { rows: rows(), box: box() };
      // The box's own Enter still sends.
      press("Enter");
      await S.until(() => conv.queue.length === 2);
      seen.sent = { rows: rows(), box: $("input").value };
      return seen;
    } finally {
      await closeTab(chat);
      // Let the service go: it stops once nothing holds it, after a collection.
      for (let i = 0; i < 50 && Services.appinfo.accessibilityEnabled; i++) {
        Cu.forceGC();
        Cu.forceCC();
        await S.sleep(200);
      }
    }`, { file, id: "rowkeys", url: `${www()}/article.html?rowkeys` });
  const now = "Send it now, into the agent's turn";
  assert.deepEqual(out.heard, ["two", "three", "four in two lines"].flatMap(message => [
    ["button", "Steer", `${now}: ${message}`],
    ["button", "Edit", message],
    ["button", "Don't send it", message],
  ]));
  assert.deepEqual(out.tab, [["two", "Steer"], ["two", "Edit"], ["two", "✕"], ["three", "Steer"]]);
  assert.deepEqual(out.back, ["two", "Edit"]);
  const two = { rows: ["three", "four\nin two lines"], box: { text: "two", caret: [3, 3], focused: true } };
  assert.deepEqual(out.enter, two, "Enter");
  assert.deepEqual(out.held, two, "the same press's repeats send nothing and type nothing");
  assert.deepEqual(out.space, { rows: ["four\nin two lines"], box: { text: "three\n\ntwo", caret: [5, 5], focused: true } }, "Space");
  assert.deepEqual(out.sent, { rows: ["four\nin two lines", "three\n\ntwo"], box: "" });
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
