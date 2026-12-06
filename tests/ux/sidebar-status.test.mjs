// zenius's agent sidebar (docs/agent-sidebar.md), headless: a chat's task,
// and the sidebar's word on it elsewhere. The task a chat links to (a Codex
// chat the idle stop parked, a shell call that echoes another task's name, a
// cut name); zenius's strip and Needs you; the address bar's 'Ask agent' row;
// and the sidebar's first frame, at its own width. The shared setup is in
// sidebar-lib.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { iso } from "./lib.mjs";
import { chrome, CLI, config, dir, h, PREF, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// A work chat follows only the zenius task its own open started, by that
// task's id. On resume that id goes to the agent's zenius server, so a chat
// linked to another task would put its agent in that task's tabs.
const START_CHAT = `
  await S.openPanel();
  const A = win.ucAgentSidebar.AgentService;
  const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
  const uid = await startWorkChat(win, { text: arg.text, source: "urlbar" });
  const conv = A.tasks.get(uid);
  await S.until(() => conv && !conv.busy && conv.messages.some(m => m.role === "tool" && m.status === "completed"), 60000);
  const rec = A.zenRecord(conv);
`;
const END_CHAT = `
  if (rec) {
    try { A.zeniusUI()?.stopByUser(rec); } catch {}
    for (const t of A.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(t, { animate: false });
  }
  A.removeTask(conv);
`;

test("a Work chat on Codex that the idle stop parked goes on in its own task once resumed: the resumed session's zenius server reads the task's page (on a Mac, it had said 'the browser reports no active task')", async () => {
  // The mock dressed as codex-acp (CODEX_PATH): each session starts its
  // zenius server from its own ACP mcpServers, else from CODEX_CONFIG, which
  // every session of the process shares, as codex-acp does (mock_agent.py's
  // zenius_spec).
  const file = join(dir, "config-codex.json");
  const cfg = JSON.parse(readFileSync(config, "utf8"));
  const mock = cfg.agents.mock;
  cfg.agents.mockcodex = { ...mock, name: "Mock Codex", args: [...mock.args.slice(0, 2), join(dir, "logs", "mock-codex.log")], env: { ...mock.env, CODEX_PATH: "codex" } };
  cfg.default = "mockcodex";
  writeFileSync(file, JSON.stringify(cfg, null, 2));
  const name = `resumed codex ${run}`;
  const out = await chrome(`
    const PICK = "uc.agent-sidebar.harness";
    const picked = Services.prefs.prefHasUserValue(PICK) ? Services.prefs.getStringPref(PICK) : null;
    Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg.file);
    // A dev profile names this checkout's CLI (scripts/zen-dev.sh): it goes back after.
    const cliWas = Services.prefs.prefHasUserValue("uc.agent-sidebar.zenius-cli") ? Services.prefs.getStringPref("uc.agent-sidebar.zenius-cli") : null;
    Services.prefs.setStringPref("uc.agent-sidebar.zenius-cli", arg.cli);
    Services.prefs.setStringPref(PICK, "mockcodex");
    try {
      await win.ucAgentSidebar.AgentService.loadConfig();
      ${START_CHAT}
      const res = { harness: conv.harness, task: rec?.id ?? null, session: conv.sessionId };
      // The idle stop (AgentService.sweep): the agent's process ends, and
      // its chats park, to resume at their next question.
      A.stop(conv.conn);
      res.parked = conv.parkedId === res.session;
      const sent = win.ucAgentSidebar.submit(conv, { question: "READAGAIN", selection: "", attachments: [], replace: null });
      sent.catch(() => {});
      await S.until(() => !conv.busy && conv.messages.filter(m => m.role === "tool").length >= 2, 60000);
      const step = conv.messages.filter(m => m.role === "tool").at(-1);
      res.step = { zen: step.zen ?? null, status: step.status };
      res.answer = conv.messages.filter(m => m.role === "assistant").at(-1)?.text ?? null;
      res.resumed = conv.sessionId;
      res.taskAfter = A.zenRecord(conv)?.id ?? null;
      res.tabs = A.zenTabs(conv).length;
      ${END_CHAT}
      return res;
    } finally {
      if (cliWas === null) Services.prefs.clearUserPref("uc.agent-sidebar.zenius-cli");
      else Services.prefs.setStringPref("uc.agent-sidebar.zenius-cli", cliWas);
      if (picked === null) Services.prefs.clearUserPref(PICK);
      else Services.prefs.setStringPref(PICK, picked);
    }
  `, { file, cli: CLI, text: `OPENSTAY:${name}` });
  const log = readFileSync(join(dir, "logs", "mock-codex.log"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  const resume = log.filter(m => m.method === "session/resume").at(-1);
  assert.equal(out.harness, "mockcodex");
  assert.ok(out.task, "the first question opened the chat's task");
  assert.equal(out.parked, true, "the idle stop parked the chat");
  assert.equal(resume?.params.sessionId, out.session, "the next question resumed the parked session");
  assert.equal(out.resumed, out.session);
  assert.deepEqual(out.step, { zen: "read_page", status: "completed" }, `the resumed session read its task's page: ${out.answer}`);
  assert.equal(out.answer, "I read the page again, in the task I had open.");
  assert.equal(out.taskAfter, out.task, "the chat is still in its own task");
  assert.equal(out.tabs, 1, "and no other task or tab came");
  await useMock();
});

test("a shell call that echoes another task's name links the chat to nothing: not taskSpace(\"…\") in its command, nor open's first sentence in its output", async () => {
  await useMock();
  const name = `echo target ${run}`;
  const { id: other } = await h.call("spaces.create", { name });
  try {
    const out = await chrome(`${START_CHAT}
      const res = { zen: conv.zen, title: conv.title, linked: rec?.id ?? null, tabs: A.zenTabs(conv).length };
      ${END_CHAT}
      return res;
    `, { text: `ECHOTASK:${name}` });
    assert.equal(out.zen, null, JSON.stringify(out));
    assert.equal(out.linked, null);
    assert.notEqual(out.title, name);
    assert.equal(out.tabs, 0);
  } finally {
    await h.call("spaces.finish", { space: other, keep: [] }).catch(() => {});
  }
});

test("a cut task name links the chat only to the task its own open started, never to the task whose whole name its agent asked for", async () => {
  await useMock();
  // Another client's task, its name past 60 characters. The chat's agent asks
  // for that whole name: its own task gets it with a number, which the mock
  // cuts at 60 in open's result as an older zenius mcp did, so the other
  // task's name begins as the cut one does.
  const name = `cut name ${run} for a task whose name runs past sixty characters`;
  const { id: other } = await h.call("spaces.create", { name });
  try {
    const out = await chrome(`
      // The other task is older than the chat's open by more than the slack.
      await S.sleep(1500);
      ${START_CHAT}
      const res = { result: conv.messages.find(m => m.role === "tool")?.result ?? null, id: conv.zen?.id ?? null, name: rec?.name ?? null, title: conv.title };
      ${END_CHAT}
      return res;
    `, { text: `OPENCUT:${name}` });
    assert.match(out.result, /^Open [^\n]*\nStarted the task ".{59}…"\. Opened /u, out.result);
    assert.notEqual(out.id, other, "never the other client's task");
    assert.equal(out.name, `${name} 2`, "its own task, which zenius numbered");
    assert.equal(out.title, out.name);
  } finally {
    await h.call("spaces.finish", { space: other, keep: [] }).catch(() => {});
  }
});

test("zenius's strip says what the sidebar does: a task is working while its chat's turn runs and needs the user for the sidebar's reasons, and zenius's own reason reads as its card does, with no Take over on the live card while a refusal stands", async () => {
  await useMock();
  const out = await chrome(`
    const UI = win.ucAgentSidebar.AgentService.zeniusUI();
    const calls = [];
    const real = UI.noteSidebarTask;
    UI.noteSidebarTask = function (id, note) {
      calls.push({ id, ...note });
      return real.call(this, id, note);
    };
    try {
      ${START_CHAT}
      const g = win.ucAgentSidebar;
      // What the strip says: a named line's accessible name has its words in
      // full, whatever of them the sidebar's width shows.
      const strip = () => {
        const el = win.document.getElementById("zenius-agents-strip");
        return el?.getAttribute("aria-label") ?? el?.querySelector(".zenius-strip-text")?.textContent ?? null;
      };
      const mine = () => calls.filter(c => c.id === rec?.id).map(c => ({ running: c.running, needs: c.needs }));
      const res = { linked: !!rec };
      res.asked = { state: conv.task.state, why: conv.task.why, badge: UI.badgeFor(rec)?.state ?? null, strip: strip(), calls: mine() };
      // The user answers: a turn runs, then ends with no question.
      const sent = g.submit(conv, { question: "ECHO thanks", selection: "", attachments: [] });
      sent.catch(() => {});
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant" && String(m.text ?? "").includes("ECHO thanks")), 30000);
      res.answered = { state: conv.task.state, badge: UI.badgeFor(rec)?.state ?? null, calls: mine().slice(2) };
      // zenius's own reason (a Take over that couldn't begin), as its taskBadge says it.
      const needsBefore = A.needsCount();
      A.zenius().emitLocal("taskBadge", { space: rec.id, state: "needs-user" });
      res.refused = { state: conv.task.state, text: conv.task.text, needsAdded: A.needsCount() - needsBefore, calls: mine().length };
      A.zenius().emitLocal("taskBadge", { space: rec.id, state: "idle" });
      res.after = { state: conv.task.state };
      // A Take over zenius refuses for real (the core's userTakeOver stubbed,
      // as the UI's handoff tests do): loading the page afresh would take the
      // user to another site. zenius's card then offers no Try again, and the
      // live card no Take over, until the refusal clears.
      const doc = S.panelDoc();
      const takeOverShown = () => !doc.getElementById("live").hidden && !doc.getElementById("take-over").hidden;
      const Z = A.zenius();
      const ownTake = Object.prototype.hasOwnProperty.call(Z, "userTakeOver");
      const realTake = Z.userTakeOver;
      Z.userTakeOver = async () => {
        throw Object.assign(new Error("The page didn't load afresh (it would have gone to https://other.example/, on another site)."), {
          code: "ZEN_HANDOFF_REFUSED",
          data: { page: "p1", reason: "reloadFailed", offSite: "https://other.example/" },
        });
      };
      try {
        res.cardBefore = !!(await S.until(takeOverShown, 10000));
        doc.getElementById("take-over").click();
        await S.until(() => conv.task.text === "Can't take over this page" && !takeOverShown(), 10000);
        const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
        const card = Z.pages.tabsOf(rec).map(t => N.noticeElement(t, "zenius-takeover-refused")).find(Boolean);
        const buttons = [...(card?.querySelectorAll("button") ?? [])];
        res.refusedForReal = {
          text: conv.task.text,
          cardShown: !doc.getElementById("live").hidden,
          takeOverShown: takeOverShown(),
          zeniusButtons: buttons.map(b => b.textContent).filter(t => /^(Try again|Stop task|Resume agent)$/.test(t)),
        };
        // Resume agent on zenius's card (armed after 400 ms) ends the
        // refusal, and Take over comes back.
        await S.sleep(450);
        buttons.find(b => b.textContent === "Resume agent")?.click();
        await S.until(() => takeOverShown() && conv.task.state === "done", 10000);
        res.resumed = { state: conv.task.state, takeOverShown: takeOverShown() };
      } finally {
        if (ownTake) {
          Z.userTakeOver = realTake;
        } else {
          delete Z.userTakeOver;
        }
        await g.stopWatching();
      }
      ${END_CHAT}
      res.letGo = mine().at(-1);
      return res;
    } finally {
      UI.noteSidebarTask = real;
    }
  `, { text: `OPENASK:strip check ${run}` });
  assert.equal(out.linked, true);
  assert.deepEqual(out.asked, {
    state: "needs",
    why: "question",
    badge: "needs-user",
    strip: `${iso(`strip check ${run}`)} needs an answer`,
    calls: [{ running: true, needs: null }, { running: false, needs: "question" }],
  });
  assert.equal(out.answered.state, "done");
  assert.notEqual(out.answered.badge, "needs-user");
  assert.deepEqual(out.answered.calls, [{ running: true, needs: null }, { running: false, needs: null }]);
  assert.deepEqual(out.refused, { state: "needs", text: "Can't take over this page", needsAdded: 1, calls: 4 }, "zenius's own reason isn't told back to it");
  assert.deepEqual(out.after, { state: "done" });
  assert.equal(out.cardBefore, true, "the live card offers Take over while the agent has the page");
  assert.deepEqual(
    out.refusedForReal,
    { text: "Can't take over this page", cardShown: true, takeOverShown: false, zeniusButtons: ["Stop task", "Resume agent"] },
    "after zenius refuses, its card holds the choices, and the live card's Take over would fail the same way"
  );
  assert.deepEqual(out.resumed, { state: "done", takeOverShown: true });
  assert.deepEqual(out.letGo, { running: false, needs: null });
});

test("a question the agent ends with puts its task under Needs you, and Work's switch counts it in the needs color", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "QUESTION", source: "urlbar" });
    const conv = win.ucAgentSidebar.AgentService.tasks.get(uid);
    try {
      await S.until(() => conv && !conv.busy && conv.messages.length > 1, 60000);
      const doc = S.panelDoc();
      const needs = doc.getElementById("needs");
      // The count follows the task's state a moment after the answer ends.
      await S.until(() => needs && !needs.hidden && Number(needs.textContent) >= 1, 5000);
      win.ucAgentSidebar.toggleDirectory();
      const drawer = V.drawer();
      await S.until(() => drawer && !drawer.hidden);
      const row = await S.until(() => V.row(uid), 5000);
      const res = { group: V.groupOf(row), count: needs && !needs.hidden ? Number(needs.textContent) : 0, inWork: !!needs?.closest("#to-work") };
      win.ucAgentSidebar.closeDirectory();
      return res;
    } finally {
      // A chat left waiting would stay in zenius's strip for every later test.
      if (conv) win.ucAgentSidebar.AgentService.removeTask(conv);
    }
  `);
  assert.equal(out.group, "needs");
  assert.ok(out.count >= 1, "the count shows");
  assert.equal(out.inWork, true, "the count sits in Work's switch");
});

// What taskInfo says of a work chat's last answer: the question it shows
// under Needs you, else its state.
const ANSWERS = [
  // A real answer: the question, then the choices as a numbered
  // list.
  ["Wikivoyage's Kyoto guide lists these day trips. Which one would you like?\n\n1. Nara\n2. Uji\n3. Himeji", "Which one would you like?"],
  ["Which one should I plan?\n\n- **Nara**: deer and Tōdai-ji\n- **Uji**: tea and Byōdō-in\n- **Himeji**: the castle", "Which one should I plan?"],
  ["Which do you prefer?\n1) Nara\n2) Uji", "Which do you prefer?"],
  ["Which do you prefer?\n• Nara\n• Uji", "Which do you prefer?"],
  ["Which do you prefer?\n\n| Trip | By train |\n|---|---|\n| Nara | 45 min |\n| Uji | 20 min |", "Which do you prefer?"],
  // Up to three lines after the list, of any length: a real answer, word for
  // word (its closing line is over 80 characters), and three paragraphs.
  // Items with indented lines of their own.
  ["Which day trip would you like?\n\n1. Nara\n2. Uji\n3. Himeji\n\nLet me know.", "Which day trip would you like?"],
  ["Wikivoyage's Kyoto guide lists these day trips under \"Go next\" — which one would you like?\n\n1. Nara\n2. Uji\n3. Himeji\n\nOnce you pick, I'll look it up with Wikivoyage's search box and give you the train directions.", "Wikivoyage's Kyoto guide lists these day trips under \"Go next\" — which one would you like?"],
  ["Which hotel should I book?\n\n1. Hotel Gracery Shinjuku: ¥18,200 a night, a five-minute walk from the station.\n2. Shibuya Stream Excel: ¥24,500 a night, above the station itself.\n\nBoth have free cancellation until two days before, so you can change your mind later without paying anything.\nThe Gracery is the cheaper of the two, while Shibuya Stream is the better pick if you want to be close to the trains.\nI'll hold off on booking until you tell me.", "Which hotel should I book?"],
  ["Which one would you like?\n\n1. **Nara**\n   Deer and Tōdai-ji.\n2. **Uji**\n   Tea and Byōdō-in.\n\nLet me know which one, and I'll look up the trains.", "Which one would you like?"],
  // Markdown emphasis around the question, alone or before the list.
  ["I found two nonstop flights under $900. **Do you want the morning one or the evening one?**", "Do you want the morning one or the evening one?"],
  ["_Which seat do you want?_", "Which seat do you want?"],
  ["**Which one would you like?**\n\n- Nara\n- Uji\n\n---", "Which one would you like?"],
  ["### Which one would you like?\n\n- Nara\n- Uji", "Which one would you like?"],
  // The question last, as before, with a full-width question mark too.
  ["The guide lists:\n1. Nara\n2. Uji\n\nWhich one would you like?", "Which one would you like?"],
  ["京都から日帰りでどこに行きたいですか？\n1. 奈良\n2. 宇治", "京都から日帰りでどこに行きたいですか？"],
  // A last sentence that waits on the user counts on its own, with or without
  // a question mark.
  ["I found three day trips from Kyoto: Nara, Uji and Himeji. Let me know which one you'd like.", "Let me know which one you'd like."],
  ["Nara, Uji and Himeji are each an hour away or less. When you've chosen, I'll find the trains.", "When you've chosen, I'll find the trains."],
  ["The guide lists three day trips:\n- Nara\n- Uji\n- Himeji\n\nTell me which one, and I'll plan the day.", "Tell me which one, and I'll plan the day."],
  ["Here are the two trains that fit:\n1. 9:10, ¥1,480\n2. 10:05, ¥1,480\n\nOnce you pick one, I'll book it.", "Once you pick one, I'll book it."],
  // "Once you pick" counts with the agent's next step or a request for the
  // user's word, wherever it sits; "let me know" after a word such as "so";
  // a stop that doesn't end the sentence ("e.g.", "a.m." before a lowercase
  // word, a price); and a last line over 400 characters.
  ["Nara, Uji and Himeji all have trains from Kyoto Station. I'll book it once you pick.", "I'll book it once you pick."],
  ["Both trains still have seats. Once you decide, let me know.", "Once you decide, let me know."],
  ["The 9:10 and the 10:05 both have seats. When you're ready, I'll book it.", "When you're ready, I'll book it."],
  ["Nara, Uji and Himeji are each an hour away or less. So let me know which one you want.", "So let me know which one you want."],
  ["The guide lists Nara, Uji and Himeji. Let me know which one, e.g. Nara.", "Let me know which one, e.g. Nara."],
  ["The museum runs two tours a day. Let me know which works, 10 a.m. or 2 p.m.", "Let me know which works, 10 a.m. or 2 p.m."],
  ["The museum runs tours at 10 a.m. and 2 p.m. Let me know which works for you.", "Let me know which works for you."],
  ["Two flights fit. Let me know which one you want, the $899.99 JAL flight or the $850 ANA one.", "Let me know which one you want, the $899.99 JAL flight or the $850 ANA one."],
  ["Here's how they compare. " + "Nara has Tōdai-ji, the deer park and Kasuga Taisha, all a short walk from the station. ".repeat(5) + "Let me know which one you'd like.", "Let me know which one you'd like."],
  ["Here's how they compare. " + "Nara has Tōdai-ji, the deer park and Kasuga Taisha, all a short walk from the station. ".repeat(5) + "Which one would you like?", "Which one would you like?"],
  // "next" and "else" mark an offer only in its own shapes ("anything else",
  // "do next"), not in "next week" or "the next two trains" (the UI).
  ["Let me know which date works next week.", "Let me know which date works next week."],
  ["Let me know whether you want the 9:10 train next Tuesday.", "Let me know whether you want the 9:10 train next Tuesday."],
  ["Let me know which of the next two trains you would like.", "Let me know which of the next two trains you would like."],
  ["Tell me which hotel you prefer, and I will book it next.", "Tell me which hotel you prefer, and I will book it next."],
  // A question followed only by a bare closing, on its line or the next.
  ["Two trains fit: 9:10 and 10:05. Which works for you? Let me know.", "Which works for you?"],
  ["Two trains fit: 9:10 and 10:05. Which works for you?\n\nLet me know.", "Which works for you?"],
  ["Which one should I book? Thanks!", "Which one should I book?"],
  ["Two trains fit. Which works for you? Let me know. Thanks!", "Which works for you?"],
  ["两趟车都有座位。你想坐哪一趟？告诉我。", "你想坐哪一趟？"],
  ["你想坐哪一趟？\n\n谢谢！", "你想坐哪一趟？"],
  // The same waits in Chinese.
  ["从京都可以去奈良、宇治或姬路。你选好后我再查车次。", "你选好后我再查车次。"],
  ["从京都出发的一日游有三个：奈良、宇治、姬路。请告诉我你想去哪一个。", "请告诉我你想去哪一个。"],
  ["两趟车都还有座位。您决定后告诉我，我马上预订。", "您决定后告诉我，我马上预订。"],
  ["两趟车都还有座位。选好后告诉我。", "选好后告诉我。"],
  ["9:10 和 10:05 都有票。你选好了，我就帮你订。", "你选好了，我就帮你订。"],
  ["选好了告诉我。", "选好了告诉我。"],
  ["确认后我再下单。", "确认后我再下单。"],
  ["我给你两个选项，你选好后我再订。", "我给你两个选项，你选好后我再订。"],
  // Leaning to Needs you, a question before a list counts whatever follows, a
  // rhetorical one too.
  ["Which is the cheapest?\n\n1. Nara: ¥1,480\n2. Uji: ¥240\n\nUji is the cheapest by far, so I booked the 9:10 train there and put the tickets in your email.", "Which is the cheapest?"],
  // Choices phrased as questions: the question before them, else the last one.
  ["Which one would you like?\n1. Nara?\n2. Uji?", "Which one would you like?"],
  ["A few things to settle first:\n1. Which date?\n2. How many people?", "How many people?"],
  // Done: a list with no question before it, with an offer after it that
  // doesn't wait on a choice; a question before its findings' lead-in;
  // questions the list answers; and four lines after the list, where the
  // agent went on.
  ["Here are the day trips the guide lists:\n\n1. Nara\n2. Uji\n3. Himeji", "done"],
  ["I booked it. Details:\n- Train at 9:10\n- Seat 4A\n\nLet me know if you need anything else.", "done"],
  ["Which one would you like?\n\n1. Nara\n2. Uji\n\nNara is the closest.\nUji has the tea houses.\nI went with Nara, since it's the closest.\nThe tickets are in your email.", "done"],
  ["Why did the search fail? Here's what I found:\n- The page changed its layout.\n- The results load late.", "done"],
  ["Here's what I checked:\n- Is the museum open on Mondays? No.\n- Is there a student discount? Yes, ¥500.", "done"],
  // Done: the sign-offs that end many finished tasks, an offer of more, a
  // "when you" with nothing waiting on it, and a report of what a site
  // didn't say, in English and in Chinese.
  ["I booked the 9:10 train to Nara and put the tickets in your email. Let me know what you think.", "done"],
  ["The tickets are in your email. Let me know how it goes.", "done"],
  ["Your table at Kikunoi is booked for 7 pm. Let me know what you would like to do next.", "done"],
  ["I booked it. Let me know whether you need anything else.", "done"],
  ["I opened the timetable. When you select a row, the table updates.", "done"],
  ["Your booking went through. After you confirmed, the site emailed the tickets.", "done"],
  ["The site didn't tell me which seat it gave you, so I picked 4A.", "done"],
  ["票已经发到你的邮箱了。有问题随时告诉我。", "done"],
  ["我订好了 9:10 的车票。告诉我你的想法。", "done"],
  ["座位图已经打开了。你选好座位后，系统会发确认邮件。", "done"],
  ["网站没有告诉我是否发了票，所以我又查了一次邮箱。", "done"],
  // The agent's own finished step, and an offer of more (the UI).
  ["预定好了，我会把行程发给你。", "done"],
  ["已经确认好了，我会在出发前一天提醒你。", "done"],
  ["确认好了，我会在出发前一天提醒你。", "done"],
  ["请告诉我是否还有其他需要。", "done"],
  // The agent's own step done for the user (帮你, 替你, 给你, 为你).
  ["我帮你选好了座位，我会把确认邮件转给你。", "done"],
  ["已经帮你确认好了，我会在出发前一天提醒你。", "done"],
  ["我替你决定好了，我就订这一班。", "done"],
  // Done: an offer of more after a finished task, a closing after an
  // answered question, and a closing after a result.
  ["I booked the 9:10 train. Let me know if you'd like me to book the return too.", "done"],
  ["Is Nara worth the trip? Absolutely: the deer park alone is. Thanks!", "done"],
  ["I booked it and put the tickets in your email.\n\nThanks!", "done"],
];

test("Needs you finds the question an answer asks before its list of choices, whatever up to three lines follow the list, a last sentence that waits on the user (the agent's next step once the user picks, or 'let me know which'), in English or Chinese, a question followed only by a bare closing ('Let me know.'), and a question in Markdown emphasis; an answer that lists without asking stays Done, and so does a sign-off such as 'Let me know what you think'", async () => {
  const out = await chrome(`
    const { taskInfo } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    return arg.answers.map(text => {
      const info = taskInfo({ messages: [{ role: "user", text: "Plan a day trip from Kyoto" }, { role: "assistant", text }], busy: false });
      return info.state === "needs" ? info.text : info.state;
    });
  `, { answers: ANSWERS.map(([answer]) => answer) });
  for (const [i, [answer, expected]] of ANSWERS.entries()) {
    assert.equal(out[i], expected, JSON.stringify(answer));
  }
});

test("an agent that asks, lists the choices, then says what it does once the user picks (a real answer, word for word) puts its task under Needs you: the directory, Work's count and zenius's strip", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const A = win.ucAgentSidebar.AgentService;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const before = A.zeniusUI().needsCount();
    const uid = await startWorkChat(win, { text: "CHOICES", source: "urlbar" });
    const conv = A.tasks.get(uid);
    try {
      await S.until(() => conv && !conv.busy && conv.messages.length > 1, 60000);
      // zenius hears it a moment after the answer ends.
      await S.until(() => A.zeniusUI().needsCount() === before + 1, 5000).catch(() => null);
      const needs = S.panelDoc().getElementById("needs");
      await S.until(() => needs && !needs.hidden && Number(needs.textContent) >= 1, 5000).catch(() => null);
      win.ucAgentSidebar.toggleDirectory();
      const drawer = V.drawer();
      await S.until(() => drawer && !drawer.hidden);
      const row = await S.until(() => V.row(uid), 5000);
      const res = {
        task: { state: conv.task.state, text: conv.task.text, why: conv.task.why },
        group: V.groupOf(row),
        work: needs && !needs.hidden ? Number(needs.textContent) : 0,
        zenius: A.zeniusUI().needsCount() - before,
      };
      win.ucAgentSidebar.closeDirectory();
      return res;
    } finally {
      if (conv) A.removeTask(conv);
    }
  `);
  assert.deepEqual(out.task, { state: "needs", text: 'Wikivoyage\'s Kyoto guide lists these day trips under "Go next" — which one would you like?', why: "question" });
  assert.equal(out.group, "needs", "the directory");
  assert.ok(out.work >= 1, "Work's count");
  assert.equal(out.zenius, 1, "zenius's strip");
});

test("the address bar: with '>', 'Ask agent' is the first row and Enter starts a work chat with the text; without it, no row is the sidebar's and the address bar searches as usual", async () => {
  await useMock();
  const out = await chrome(`
    const sidebar = win.ucAgentSidebar;
    const calls = [];
    const real = sidebar.startWorkChat;
    sidebar.startWorkChat = async (text, opts) => {
      calls.push({ text, source: opts?.source });
      return "uid-test";
    };
    const bar = win.gURLBar;
    // As typed: gURLBar.search() would take '>' for Firefox's Actions token.
    // The rows once the query ended (lastQueryContextPromise). In a Zen that
    // has just started, the box drops the first text typed into it about
    // 20 ms later, and that query ends with no rows (seen when this test
    // runs alone): then it types once more.
    const type = async value => {
      for (let attempt = 1; ; attempt++) {
        bar.view.close();
        bar.focus();
        bar.value = value;
        bar.inputField.setSelectionRange(value.length, value.length);
        bar.inputField.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: value.slice(-1) }));
        await S.until(() => (bar.view.isOpen && bar.view.visibleResults.length) || bar.value !== value, 5000);
        await bar.lastQueryContextPromise;
        if (bar.value === value && bar.view.isOpen && bar.view.visibleResults.length) {
          break;
        }
        if (attempt === 2) {
          throw new Error("no rows for " + JSON.stringify(value) + ": the box holds " + JSON.stringify(bar.value) + ", its view " + (bar.view.isOpen ? "open" : "closed"));
        }
      }
      const rows = [...bar.view.panel.querySelectorAll(".urlbarView-row")].filter(r => !r.hidden);
      return {
        first: bar.view.visibleResults.slice(0, 2).map((r, i) => ({ i, provider: r.providerName, heuristic: !!r.heuristic, dynamic: rows[i]?.getAttribute("dynamicType") ?? null })),
        ours: bar.view.visibleResults.filter(r => r.providerName.startsWith("ZeniusAskAgent")).map(r => r.providerName),
        dynamic: rows.filter(r => r.getAttribute("dynamicType") === "zeniusAskAgent").length,
      };
    };
    try {
      // Plain input first: once a row is picked, the address bar reverts
      // its text a moment later.
      const plain = await type("compare nonstop flights to Tokyo");
      const prefixed = await type("> compare nonstop flights to Tokyo");
      const selected = bar.view.selectedResult?.providerName ?? null;
      bar.handleCommand(new win.KeyboardEvent("keydown", { key: "Enter" }));
      await S.until(() => calls.length, 3000);
      return { prefixed, selected, plain, calls };
    } finally {
      sidebar.startWorkChat = real;
      bar.view.close();
      bar.handleRevert?.();
    }
  `);
  assert.deepEqual(out.prefixed.first[0], { i: 0, provider: "ZeniusAskAgent", heuristic: true, dynamic: "zeniusAskAgent" });
  assert.deepEqual(out.prefixed.ours, ["ZeniusAskAgent"], "one row, the first");
  assert.equal(out.selected, "ZeniusAskAgent", "Enter picks it");
  assert.deepEqual(out.calls, [{ text: "compare nonstop flights to Tokyo", source: "urlbar" }]);
  assert.equal(out.plain.first[0].heuristic, true, "the address bar's own first row: Enter searches");
  assert.deepEqual(out.plain.ours, [], "no row of the sidebar's without '>'");
  assert.equal(out.plain.dynamic, 0);
});

test("Enter on the address bar's 'Ask agent' row closes the box in that same moment: no frame shows the open box with the page's URL back in it (frame captures showed it for a few frames); the closed box shows the page's URL and the page has focus", async () => {
  await useMock();
  const out = await chrome(`
    const sidebar = win.ucAgentSidebar;
    const calls = [];
    const real = sidebar.startWorkChat;
    // The box alone (the next case has the sidebar's side). Like the real
    // one, it returns a moment later, once the sidebar is open.
    sidebar.startWorkChat = async (text, opts) => {
      calls.push({ text, source: opts?.source });
      await S.sleep(200);
      return "uid-test";
    };
    const bar = win.gURLBar;
    const tab = await S.openTab(arg.url);
    // The page's URL as the closed box shows it.
    bar.handleRevert();
    const pageValue = bar.value;
    const state = () => ({ open: bar.view.isOpen, extended: bar.hasAttribute("breakout-extend"), value: bar.value, focused: bar.focused });
    const frames = [];
    let sampling = true;
    const sample = () => {
      if (sampling) {
        frames.push(state());
        win.requestAnimationFrame(sample);
      }
    };
    try {
      // As typed: gURLBar.search() would take '>' for Firefox's Actions token.
      const value = "> compare nonstop flights to Tokyo";
      bar.view.close();
      bar.focus();
      bar.value = value;
      bar.inputField.setSelectionRange(value.length, value.length);
      bar.inputField.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: "o" }));
      await S.until(() => bar.view.isOpen && bar.view.selectedResult?.providerName === "ZeniusAskAgent", 5000);
      const before = state();
      win.requestAnimationFrame(sample);
      bar.handleCommand(new win.KeyboardEvent("keydown", { key: "Enter" }));
      // What the next frame paints: Enter's own task is over.
      const atOnce = state();
      await S.until(() => calls.length, 3000);
      await S.sleep(400);
      sampling = false;
      return { pageValue, before, atOnce, frames, calls, pageFocused: win.document.activeElement === win.gBrowser.selectedBrowser };
    } finally {
      sampling = false;
      sidebar.startWorkChat = real;
      bar.view.close();
      bar.handleRevert?.();
      win.gBrowser.removeTab(tab, { animate: false });
    }
  `, { url: `${www()}/article.html?bar` });
  const all = JSON.stringify({ ...out, frames: out.frames.length });
  assert.ok(out.pageValue && !out.pageValue.startsWith(">"), all);
  assert.deepEqual([out.before.open, out.before.value], [true, "> compare nonstop flights to Tokyo"], all);
  assert.deepEqual([out.atOnce.open, out.atOnce.extended, out.atOnce.value, out.atOnce.focused], [false, false, out.pageValue, false], `once Enter's task ends, the box is closed with the page's URL: ${all}`);
  assert.ok(out.frames.length >= 3, `too few frames to tell: ${all}`);
  const wrong = out.frames.filter(f => (f.open || f.extended) && f.value === out.pageValue);
  assert.deepEqual(wrong, [], `frames with the open box showing the page's URL: ${all}`);
  assert.deepEqual(out.calls, [{ text: "compare nonstop flights to Tokyo", source: "urlbar" }]);
  assert.equal(out.pageFocused, true, "the page has focus, as the dispatch leaves it");
});

test("the agent sidebar paints at its own width from its first frame, without the browser's header, so the page beside it reflows once, on every open: a profile's first open through the '>' dispatch's startWorkChat (420 px, not Zen's default), a later open as the toolbar opens it, and an open after a restart, at the width the user dragged the splitter to (before this, the browser's 'Agent ×' header on every open, 216 px first, and 216 px for good after a restart)", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const C = win.SidebarController;
    const box = win.document.getElementById("sidebar-box");
    const header = win.document.getElementById("sidebar-header");
    const splitter = win.document.getElementById("sidebar-splitter");
    const shown = el => {
      if (!el || el.hidden) {
        return false;
      }
      const r = el.getBoundingClientRect();
      const cs = win.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const width = el => Math.round(el.getBoundingClientRect().width);
    // Each frame, from before an open until the panel is in and a little
    // after: the box's width (0 while it's hidden), whether the browser's
    // header shows, and the page's width.
    const watchOpen = async open => {
      const frames = [];
      let on = true;
      const sample = () => {
        if (on) {
          frames.push({ box: shown(box) ? width(box) : 0, header: shown(header), page: width(win.gBrowser.selectedBrowser) });
          win.requestAnimationFrame(sample);
        }
      };
      win.requestAnimationFrame(sample);
      await S.sleep(100);
      const value = await open();
      await S.until(() => g.panel);
      await S.sleep(400);
      on = false;
      return { frames, final: width(box), value };
    };
    const close = async () => {
      C.hide();
      await S.until(() => !C.isOpen && !g.panel);
      await S.sleep(300);
    };
    const PREF = "uc.agent-sidebar.width";
    const prefWas = Services.prefs.prefHasUserValue(PREF) ? Services.prefs.getIntPref(PREF) : null;
    const widthWas = box.style.width;
    const tab = await S.openTab(arg.url);
    let uid = null;
    const res = {};
    try {
      // A profile's first open: no width kept, the box at Zen's own.
      if (C.isOpen) {
        await close();
      }
      Services.prefs.clearUserPref(PREF);
      box.style.width = "";
      res.first = await watchOpen(() => g.startWorkChat("SCENARIO:weather", { source: "urlbar" }));
      uid = res.first.value;
      res.first.kept = Services.prefs.getIntPref(PREF, 0);
      // A later open, as the toolbar button opens it.
      await close();
      res.again = await watchOpen(() => C.show("viewAgentSidebar"));
      // The user drags the splitter 80 px toward the page.
      const r = splitter.getBoundingClientRect();
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
      const toPage = C._positionStart ? 80 : -80;
      const mouse = (type, at, buttons) => win.synthesizeMouseEvent(type, at, y, { button: 0, buttons, clickCount: type === "mousemove" ? 0 : 1 }, { isDOMEventSynthesized: false });
      mouse("mousedown", x, 1);
      for (let i = 1; i <= 8; i++) {
        mouse("mousemove", x + (toPage * i) / 8, 1);
        await S.sleep(16);
      }
      mouse("mouseup", x + toPage, 0);
      await S.sleep(300);
      res.dragged = { box: width(box), inline: box.style.width, kept: Services.prefs.getIntPref(PREF, 0) };
      // A restart: the browser's inline width is gone, the kept one isn't.
      await close();
      box.style.width = "";
      res.restarted = await watchOpen(() => C.show("viewAgentSidebar"));
      return res;
    } finally {
      const conv = uid && A.tasks.get(uid);
      if (conv) {
        if (conv.busy) {
          A.cancel(conv);
        }
        A.removeTask(conv);
      }
      win.gBrowser.removeTab(tab, { animate: false });
      if (prefWas === null) {
        Services.prefs.clearUserPref(PREF);
      } else {
        Services.prefs.setIntPref(PREF, prefWas);
      }
      box.style.width = widthWas;
    }
  `, { url: `${www()}/article.html?firstopen` });
  const opens = { first: out.first, again: out.again, restarted: out.restarted };
  const widths = run => [...new Set(run.frames.map(f => `${f.box}/${f.page}`))].join(" → ");
  console.log(`# the box's and the page's widths, frame by frame: ${Object.entries(opens).map(([name, run]) => `${name} ${widths(run)}`).join("; ")}; dragged ${JSON.stringify(out.dragged)}`);
  for (const [name, run] of Object.entries(opens)) {
    const all = `${name}: ${JSON.stringify(run)}`;
    const open = run.frames.filter(f => f.box);
    assert.ok(run.frames[0].box === 0 && open.length >= 3, `the case can't tell: ${all}`);
    assert.deepEqual([...new Set(open.map(f => f.box))], [run.final], `the box's first painted width isn't its final width: ${all}`);
    assert.deepEqual(run.frames.filter(f => f.header), [], `the browser's own header painted: ${all}`);
    assert.equal(new Set(run.frames.map(f => f.page)).size, 2, `the page reflowed other than once: ${all}`);
  }
  assert.deepEqual([out.first.final, out.first.kept, out.again.final], [420, 420, 420], "420 px on a profile's first open, and kept");
  assert.ok(out.dragged.box > 450 && out.dragged.kept === out.dragged.box, `the dragged width isn't kept: ${JSON.stringify(out.dragged)}`);
  assert.equal(out.restarted.final, out.dragged.box, "after a restart, the panel opens at the width the user dragged to");
});
