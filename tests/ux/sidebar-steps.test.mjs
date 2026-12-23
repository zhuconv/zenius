// zenius's agent sidebar (docs/agent-sidebar.md), headless: a Work chat's
// steps. A step that fails, or that the user's Stop cut short; a hand-off
// through zenius's MCP tool, a steer while the agent waits on it, and Resume
// agent; Claude Code's own words on a call; the pages zenius reloaded at a
// task's end; a script call's lines; and where an edit takes the agent back.
// The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { IMAGE_BYTES } from "../fixtures/look-page.mjs";
import { iso } from "./lib.mjs";
import { chrome, dir, h, mockLog, promptWith, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// How a step reads once it has failed: the panel shows one cut short by the
// user's Stop as stopped (message.cut && message.stopped), any other as
// failed.
const STEP_MARK = `
  const A = win.ucAgentSidebar.AgentService;
  const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
  const ended = async (text, stop) => {
    const uid = await startWorkChat(win, { text, source: "new" });
    const conv = A.tasks.get(uid);
    try {
      const step = () => conv.messages.find(m => m.role === "tool");
      if (stop) {
        await S.until(() => conv.busy && step()?.status === "in_progress", 30000);
        A.cancel(conv);
      }
      await S.until(() => !conv.busy && step()?.status === "failed", 30000);
      await S.sleep(300);
      const el = S.panelDoc().querySelector(".steps > .step");
      return { status: step().status, result: step().result, cut: !!step().cut, stopped: conv.stopped, mark: el?.dataset.status ?? null };
    } finally {
      A.removeTask(conv);
    }
  };
`;

test("a step that fails with no result at all, as codex-acp may end a call Codex interrupted, shows as stopped after the user's Stop and as failed otherwise", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    ${STEP_MARK}
    return { stopped: await ended("HOLDBARE", true), failed: await ended("FAILBARE", false) };
  `);
  assert.deepEqual(out.stopped, { status: "failed", result: "", cut: true, stopped: true, mark: "stopped" });
  assert.deepEqual(out.failed, { status: "failed", result: "", cut: true, stopped: false, mark: "failed" });
});

test("the mock's held step ends on Stop as claude-agent-acp ends a call a cancel cut short, failed with its words, so it shows as stopped", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    ${STEP_MARK}
    const uid = await startWorkChat(win, { text: "SCENARIO:flights", source: "new" });
    const conv = A.tasks.get(uid);
    try {
      const held = () => conv.messages.find(m => m.role === "tool" && m.zen === "click");
      await S.until(() => conv.busy && held()?.status === "in_progress", 60000);
      A.cancel(conv);
      await S.until(() => !conv.busy && held()?.status === "failed", 30000);
      await S.sleep(300);
      const marks = [...S.panelDoc().querySelectorAll(".steps > .step")].map(el => el.dataset.status);
      return { result: held().result, cut: !!held().cut, stopped: conv.stopped, mark: marks.at(-1) };
    } finally {
      A.removeTask(conv);
    }
  `);
  assert.deepEqual(out, { result: "The turn was cancelled before this tool call returned a result.", cut: true, stopped: true, mark: "stopped" });
});

test("a step the user's Stop cut short stays stopped through their next message, while it runs and once it ends, and after a restart, while a step that failed in an earlier turn stays failed; a tasks file from 0.1.8 or earlier, with the Stop on the task alone, shows its stopped turn's step as stopped", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const res = {};
    const backs = [];
    const uid = await startWorkChat(win, { text: "FAILBARE", source: "new" });
    const conv = A.tasks.get(uid);
    const steps = () => conv.messages.filter(m => m.role === "tool");
    const marks = () => [...S.panelDoc().querySelectorAll(".steps > .step")].map(el => el.dataset.status);
    const file = async () => {
      await A.saveTasks();
      return (await IOUtils.readJSON(A.tasksPath())).tasks.find(t => t.uid === conv.uid);
    };
    try {
      // A step that fails on its own, then one the user's Stop cuts short.
      await S.until(() => !conv.busy && steps()[0]?.status === "failed", 30000);
      const held = A.send(conv, { question: "HOLDBARE" });
      await S.until(() => conv.busy && steps()[1]?.status === "in_progress", 30000);
      A.cancel(conv);
      await held;
      await S.until(() => !conv.busy && steps()[1]?.status === "failed", 30000);
      await S.sleep(300);
      res.stopped = marks();
      const atStop = await file();
      // The user's next message: SLOW streams for some 6 s, then ends.
      const next = A.send(conv, { question: "SLOW" });
      await S.until(() => conv.busy && !conv.stopped, 10000);
      await S.sleep(500);
      res.running = { busy: conv.busy, marks: marks() };
      // A step the harness never ended, as the mock's always are: it keeps
      // the Stop too, and reads neither running in this turn nor waiting as
      // a wait for the user.
      const cut = steps()[1];
      const was = { status: cut.status, zen: cut.zen, args: cut.args };
      cut.status = "in_progress";
      conv.touch(cut);
      await S.sleep(300);
      res.unended = { busy: conv.busy, marks: marks() };
      Object.assign(cut, { zen: "wait", args: { user: true } });
      conv.touch(cut);
      await S.sleep(300);
      res.unendedWait = { busy: conv.busy, marks: marks() };
      Object.assign(cut, was);
      conv.touch(cut);
      await next;
      await S.sleep(300);
      res.ended = { busy: conv.busy, stopped: conv.stopped, marks: marks() };
      const after = await file();
      res.saved = after.messages.filter(m => m.role === "tool").map(m => m.stopped ?? null);
      // A restart: the file after that turn, and the one from the Stop as
      // 0.1.8 wrote it, with no Stop on its steps.
      const shown = async (saved, tag) => {
        const back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: tag + conv.uid, zen: null })));
        // Listed, as loading the tasks file lists what it restores: Work
        // shows a task as its current one only once it's listed.
        A.tasks.set(back.uid, back);
        backs.push(back);
        g.showTask(back);
        await S.until(() => g.currentTask === back && marks().length === 2, 5000);
        await S.sleep(300);
        return marks();
      };
      res.restored = await shown(after, "restored-");
      const older = { ...atStop, messages: atStop.messages.map(({ stopped, ...m }) => m) };
      res.older = { stopped: older.stopped, marks: await shown(older, "older-") };
      return res;
    } finally {
      for (const back of backs) A.removeTask(back);
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  assert.deepEqual(out.stopped, ["failed", "stopped"], "the Stop's step reads stopped, and the earlier turn's step, which failed on its own, failed");
  assert.deepEqual(out.running, { busy: true, marks: ["failed", "stopped"] }, "while the user's next message runs");
  assert.deepEqual(out.unended, { busy: true, marks: ["failed", "stopped"] }, "a step its harness never ended doesn't run again");
  assert.deepEqual(out.unendedWait, { busy: true, marks: ["failed", "stopped"] }, "nor wait, as a wait for the user");
  assert.deepEqual(out.ended, { busy: false, stopped: false, marks: ["failed", "stopped"] }, "once it ended on its own");
  assert.deepEqual(out.saved, [false, true], "the tasks file keeps the Stop on its step");
  assert.deepEqual(out.restored, ["failed", "stopped"], "after a restart");
  assert.deepEqual(out.older, { stopped: true, marks: ["failed", "stopped"] }, "a file from 0.1.8 or earlier: its stopped turn's step takes the Stop as it loads");
});

test("a Work chat's hand-off through zenius's MCP tool carries its reason: the strip names the task and what it waits for, and the tasks panel's row quotes the agent", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
    await S.openPanel();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    // The trip scene opens a sign-in page, then calls hand_off with reason
    // sign_in through the zenius MCP server, as a real agent does.
    const uid = await startWorkChat(win, { text: "SCENARIO:trip", source: "urlbar" });
    const conv = AS.tasks.get(uid);
    const res = { space: null };
    let rec = null;
    try {
      await S.until(() => AS.zenRecord(conv)?.ownership === "agentDelegatedToUser", 60000);
      rec = AS.zenRecord(conv);
      res.space = rec.id;
      const row = () => UI.tasks().find(r => r.id === rec.id);
      await S.until(() => row()?.waitsFor === "sign_in", 10000);
      res.row = { waitsFor: row().waitsFor, detail: row().detail };
      const strip = win.document.getElementById("zenius-agents-strip");
      await S.until(() => strip.hasAttribute("named"), 5000);
      res.strip = { label: strip.getAttribute("aria-label"), title: strip.getAttribute("title"), who: strip.querySelector(".zenius-strip-who").textContent };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000);
      // The user's Resume agent, so the task can finish.
      if (rec && rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  const name = iso("Trip planner");
  assert.deepEqual(out.row, { waitsFor: "sign_in", detail: `Agent needs you. The agent says: \u201c${iso("Sign in to Accounts so I can see your saved trips.")}\u201d` });
  assert.deepEqual(out.strip, { label: `${name} needs a sign-in`, title: `${name} needs a sign-in`, who: name });
});

// Issue #3, R1, from the user's daily: the user wrote while the agent waited
// for them after its hand-off. Claude Code (2.1.286 and later) moved the
// running wait to the background so the message could reach the agent, and
// answered the call at once in its own words while the wait went on in the
// server; the agent then asked again. The mock's handsteer scene does the
// same through the real zenius server.
const HANDSTEER = "Sign in to Accounts with your work account, not the personal one, then press Resume agent so I can read your saved trips.";

test("a steer while the agent waits for the user after its hand-off (issue #3): Claude Code moves the wait to the background and answers it in its own words, but the step keeps its own and waits on while the task is the user's, and the chat shows the agent's whole hand-off message until Resume agent, on a card whose Show tab shows the task's page", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const doc = S.panelDoc();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const userSpace = win.gZenWorkspaces.activeWorkspace;
    const userTab = win.gBrowser.selectedTab;
    const uid = await startWorkChat(win, { text: "SCENARIO:handsteer", source: "new" });
    const conv = AS.tasks.get(uid);
    const res = { space: null };
    let rec = null;
    const wait = () => conv.messages.find(m => m.role === "tool" && m.zen === "wait");
    const seen = () => ({
      wait: { status: wait()?.status ?? null, step: wait()?.step ?? null },
      steps: [...doc.querySelectorAll(".steps > .step")].map(el => [el.querySelector(".label")?.textContent ?? "", el.dataset.status]),
      task: { state: conv.task.state, why: conv.task.why ?? null },
      live: doc.getElementById("live-text")?.textContent ?? null,
      whole: doc.body.textContent.includes(${JSON.stringify(HANDSTEER)}),
    });
    try {
      g.showTask(conv);
      await S.until(() => AS.zenRecord(conv)?.ownership === "agentDelegatedToUser" && wait()?.status === "in_progress", 60000);
      rec = AS.zenRecord(conv);
      res.space = rec.id;
      await S.sleep(500);
      res.before = seen();
      await AS.steer(conv, { question: "Which account do you mean, work or personal?" });
      await S.until(() => !conv.busy, 30000);
      await S.sleep(500);
      res.after = seen();
      res.held = AS.isHeld(conv);
      res.answer = conv.messages.findLast(m => m.role === "assistant")?.text ?? null;
      // The card's Show tab: the task's page, in this window.
      const front = AS.zenFrontTab(conv);
      doc.getElementById("handoff-show").click();
      await S.until(() => win.gBrowser.selectedTab === front, 5000).catch(() => {});
      res.show = { tab: win.gBrowser.selectedTab === front, space: win.gZenWorkspaces.activeWorkspace === rec.uuid };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      if (g.watching) await g.stopWatching();
      if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
      if (userTab.isConnected) win.gBrowser.selectedTab = userTab;
      // The chat goes first, with its session and server, so the wait that
      // went on there ends with them and no cycle of Claude Code's follows.
      AS.removeTask(conv);
      if (rec && rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  const waiting = "Wait for the user to resume the agent";
  assert.deepEqual(out.before?.wait, { status: "in_progress", step: waiting }, JSON.stringify(out));
  assert.equal(out.held, "handoff", "nobody pressed Resume agent: the task is still the user's");
  assert.match(out.answer ?? "", /press Resume agent/, "the agent answered the steer");
  assert.deepEqual(
    { step: out.after.wait.step, mark: out.after.steps.find(([label]) => label.startsWith("Wait") || label.startsWith("MCP tool"))?.[1] ?? null },
    { step: waiting, mark: "waiting" },
    `Claude Code's words aren't zenius's step, and the wait goes on in the server: ${JSON.stringify(out.after)}`
  );
  assert.deepEqual(out.after.task, { state: "needs", why: "handoff" });
  assert.equal(out.before.whole, true, "the chat shows the agent's whole hand-off message while the task is the user's");
  assert.equal(out.after.whole, true, "and still after the steer");
  assert.deepEqual(out.show, { tab: true, space: true }, "Show tab shows the task's page");
});

test("after a steer moved the hand-off's wait to the background, the user's Resume agent ends that wait in the server and Claude Code goes on in a cycle of its own, with no prompt open (issue #3): the chat shows what the agent says and does then", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const doc = S.panelDoc();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:handsteer", source: "new" });
    const conv = AS.tasks.get(uid);
    const res = { space: null };
    let rec = null;
    const wait = () => conv.messages.find(m => m.role === "tool" && m.zen === "wait");
    const said = () => conv.messages.some(m => m.role === "assistant" && m.text.includes("Reading your saved trips now."));
    const read = () => conv.messages.find(m => m.role === "tool" && m.zen === "read_page");
    try {
      g.showTask(conv);
      await S.until(() => AS.zenRecord(conv)?.ownership === "agentDelegatedToUser" && wait()?.status === "in_progress", 60000);
      rec = AS.zenRecord(conv);
      res.space = rec.id;
      await AS.steer(conv, { question: "Which account do you mean, work or personal?" });
      await S.until(() => !conv.busy, 30000);
      // The user signs in and presses Resume agent.
      ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      await S.until(() => conv.ownWork, 30000).catch(() => {});
      res.working = { own: !!conv.ownWork, inUse: AS.inUse(conv) };
      await S.until(() => said() && read()?.status === "completed", 30000).catch(() => {});
      // Claude Code's result (its usage_update) ends the cycle.
      await S.until(() => !conv.ownWork, 10000).catch(() => {});
      await S.sleep(300);
      res.said = said();
      res.read = read()?.status ?? null;
      res.shown = doc.getElementById("messages").textContent.includes("Reading your saved trips now.");
      res.ended = { own: !!conv.ownWork, inUse: AS.inUse(conv) };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      AS.removeTask(conv);
      if (rec && rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  assert.deepEqual({ said: out.said, read: out.read, shown: out.shown }, { said: true, read: "completed", shown: true }, JSON.stringify(out));
  assert.deepEqual(out.working, { own: true, inUse: true }, "the cycle is the agent's own work: the session is in use");
  assert.deepEqual(out.ended, { own: false, inUse: false }, "Claude Code's result ends it");
});

test("a steer while the agent waits for the user after its hand-off, with Claude Code keeping MCP calls in the foreground (the sidebar's setting): the wait ends for the message and shows stopped under its own words, the agent answers and waits again in the same turn, the hand-off card keeps the agent's whole message, and its Resume agent lets the agent go on", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const doc = S.panelDoc();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:handsteer-end", source: "new" });
    const conv = AS.tasks.get(uid);
    const res = { space: null };
    let rec = null;
    const waits = () => conv.messages.filter(m => m.role === "tool" && m.zen === "wait");
    const marks = () => [...doc.querySelectorAll(".steps > .step")]
      .map(el => [el.querySelector(".label")?.textContent ?? "", el.dataset.status])
      .filter(([label]) => label.startsWith("Wait") || label.startsWith("[Tool call"));
    const card = () => {
      const block = doc.getElementById("handoff");
      return {
        shown: !!block && !block.hidden,
        whole: !!block && !block.hidden && block.textContent.includes(${JSON.stringify(HANDSTEER)}),
        after: !!block && !block.hidden && !doc.getElementById("handoff-after").hidden,
      };
    };
    try {
      g.showTask(conv);
      await S.until(() => AS.zenRecord(conv)?.ownership === "agentDelegatedToUser" && waits()[0]?.status === "in_progress", 60000);
      rec = AS.zenRecord(conv);
      res.space = rec.id;
      await AS.steer(conv, { question: "Which account do you mean, work or personal?" });
      await S.until(() => waits()[1]?.status === "in_progress", 30000);
      await S.sleep(500);
      res.steered = {
        first: { status: waits()[0].status, step: waits()[0].step },
        marks: marks(),
        busy: conv.busy,
        answer: conv.messages.findLast(m => m.role === "assistant")?.text ?? null,
        card: card(),
        afterLine: AS.zeniusUI().afterResume(rec),
      };
      // The user signs in and presses the card's Resume agent.
      const resume = doc.getElementById("handoff-resume");
      res.button = !!resume && !resume.hidden;
      if (res.button) {
        resume.click();
      } else {
        ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      }
      await S.until(() => !conv.busy, 30000);
      await S.sleep(300);
      res.end = {
        said: conv.messages.some(m => m.role === "assistant" && m.text.includes("Thanks, I'm in.")),
        marks: marks(),
        card: card(),
        owner: AS.zenRecord(conv)?.ownership ?? null,
      };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      AS.removeTask(conv);
      if (rec && rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  const waiting = "Wait for the user to resume the agent";
  assert.ok(out.steered, JSON.stringify(out));
  assert.equal(out.steered.busy, true, "the steer stays in the sidebar's turn");
  assert.match(out.steered.answer ?? "", /work account/, "the agent answered the question");
  assert.deepEqual(out.steered.first, { status: "failed", step: waiting }, JSON.stringify(out.steered));
  assert.deepEqual(out.steered.marks, [[waiting, "stopped"], [waiting, "waiting"]], "ended for the message, not failed; the new wait waits");
  assert.deepEqual(out.steered.card, { shown: true, whole: true, after: false }, "the hand-off card shows the agent's whole message, and no line after Resume: the sidebar's own agent hears it");
  assert.equal(out.steered.afterLine, null, "a Work chat's task has no line after Resume, on the page's card either");
  assert.equal(out.button, true, "the card has Resume agent");
  assert.deepEqual(out.end, { said: true, marks: [[waiting, "stopped"], [waiting, "done"]], card: { shown: false, whole: false, after: false }, owner: "agent" }, JSON.stringify(out.end));
});

// Issue 11: an agent whose turn ended with its hand-off (no wait called, or
// its last ran out) heard nothing of Resume agent until the user wrote.
const RESUMED_NOTE = "<zenius-note>\nThe user pressed Resume agent in Zen: the task you handed them is yours again. Go on with it.\n</zenius-note>";

test("Resume agent after a hand-off that ended the agent's turn (issue 11): the sidebar gives the agent a turn of its own, whose prompt is zenius's note alone, in a user message the chat doesn't show, under the line a send that gives the task back shows; the agent goes on, and the saved task keeps the message hidden", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const doc = S.panelDoc();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:handoff-ends", source: "new" });
    const conv = AS.tasks.get(uid);
    const res = { space: null };
    let rec = null;
    let back = null;
    const said = text => conv.messages.some(m => m.role === "assistant" && m.text.includes(text));
    const users = () => conv.messages.filter(m => m.role === "user");
    const shown = () => [...doc.querySelectorAll("#messages .msg.user")].map(el => el.querySelector(".text")?.textContent ?? "");
    try {
      g.showTask(conv);
      await S.until(() => AS.zenRecord(conv)?.ownership === "agentDelegatedToUser" && !conv.busy && said("press Resume agent in Zen"), 60000);
      rec = AS.zenRecord(conv);
      res.space = rec.id;
      await S.sleep(500);
      res.held = { users: users().length, busy: conv.busy, inUse: AS.inUse(conv), shown: shown() };
      // The user signs in and presses the card's Resume agent.
      const resume = doc.getElementById("handoff-resume");
      res.button = !!resume && !resume.hidden;
      resume.click();
      await S.until(() => !conv.busy && said("Thanks, I'm in."), 30000);
      await S.sleep(300);
      const prompt = users().at(-1);
      res.agent = AS.agentName(conv);
      res.after = {
        users: users().length,
        hidden: prompt.hidden === true,
        text: prompt.text,
        next: conv.messages[conv.messages.indexOf(prompt) + 1]?.text ?? null,
        read: conv.messages.find(m => m.role === "tool" && m.zen === "read_page")?.status ?? null,
        owner: AS.zenRecord(conv)?.ownership ?? null,
        shown: shown(),
        card: !doc.getElementById("handoff").hidden,
      };
      // The tasks file keeps it hidden, and so does the task restored from it,
      // which the panel then draws as it drew this one.
      await AS.saveTasks();
      const data = await IOUtils.readJSON(AS.tasksPath());
      const saved = data.tasks.find(t => t.uid === uid);
      res.saved = saved.messages.filter(m => m.role === "user").map(m => m.hidden === true);
      back = AS.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + uid, zen: null })));
      res.restored = back.messages.filter(m => m.role === "user").map(m => m.hidden === true);
    } finally {
      if (back) AS.forget(back);
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      AS.removeTask(conv);
      if (rec && rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  assert.ok(out.after, JSON.stringify(out));
  assert.deepEqual(out.held, { users: 1, busy: false, inUse: false, shown: ["SCENARIO:handoff-ends"] }, "the agent's turn ended with its hand-off: no wait runs");
  assert.equal(out.button, true, "the card has Resume agent");
  assert.deepEqual(
    out.after,
    { users: 2, hidden: true, text: RESUMED_NOTE, next: `You gave the task back to ${iso(out.agent)}.`, read: "completed", owner: "agent", shown: ["SCENARIO:handoff-ends"], card: false },
    JSON.stringify(out.after)
  );
  assert.equal(promptWith("The user pressed Resume agent in Zen:")?.text, RESUMED_NOTE, "the turn's prompt is zenius's note alone");
  assert.deepEqual(out.saved, [false, true], "the tasks file keeps the message hidden");
  assert.deepEqual(out.restored, [false, true], "and so does the task restored from it");
});

test("after the user's Stop, zenius's Resume agent on the agent's hand-off starts no turn: the press only gives the task back", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const doc = S.panelDoc();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:trip", source: "new" });
    const conv = AS.tasks.get(uid);
    const res = { space: null };
    let rec = null;
    const wait = () => conv.messages.find(m => m.role === "tool" && m.zen === "wait");
    try {
      g.showTask(conv);
      await S.until(() => AS.zenRecord(conv)?.ownership === "agentDelegatedToUser" && wait()?.status === "in_progress", 60000);
      rec = AS.zenRecord(conv);
      res.space = rec.id;
      // The panel's Stop while the agent waits for the user.
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000);
      res.stopped = { stopped: conv.stopped, held: AS.isHeld(conv) };
      const n = conv.messages.length;
      // zenius's own Resume agent (its pill's, its tasks panel's).
      await AS.zeniusUI().handBackByUser(rec);
      await S.until(() => AS.zenRecord(conv)?.ownership === "agent", 10000);
      await S.sleep(1500);
      res.after = { busy: conv.busy, added: conv.messages.slice(n).map(m => m.role), owner: AS.zenRecord(conv)?.ownership ?? null };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      AS.removeTask(conv);
      if (rec && rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  assert.deepEqual(out.stopped, { stopped: true, held: "handoff" }, JSON.stringify(out));
  assert.deepEqual(out.after, { busy: false, added: [], owner: "agent" }, JSON.stringify(out.after));
});

test("Claude Code's own words on a call (harnessWords): the moved and MCP-interrupted ones count only on an MCP call, the only calls Claude Code says them of, so a fetched page's summary can't keep its session in use; the others on any tool", async () => {
  const out = await chrome(`
    const { harnessWords } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    const FENCE = "\\u0060".repeat(3) + "\\n";
    const MOVED = 'MCP tool "zenius/wait" was moved to the background as task b1 so that a message that arrived while it was running can reach you';
    const CUT = "The tool call was interrupted before a result was received. It may or may not have completed on the server.";
    const STOP = "[Request interrupted by user for tool use]";
    return {
      zenius: harnessWords({ toolName: "mcp__zenius__wait", result: MOVED }),
      otherMcp: harnessWords({ toolName: "mcp__notes__save", result: FENCE + CUT }),
      fetch: harnessWords({ toolName: "WebFetch", result: MOVED }),
      fetchCut: harnessWords({ toolName: "WebFetch", result: CUT }),
      fetchStop: harnessWords({ toolName: "WebFetch", result: STOP }),
      interrupted: harnessWords({ toolName: "WebSearch", result: "", nonExecution: "interrupted" }),
      plain: harnessWords({ toolName: "mcp__zenius__open", result: "Open example.com" }),
    };
  `);
  assert.deepEqual(out, { zenius: "moved", otherMcp: "cut", fetch: null, fetchCut: null, fetchStop: "cut", interrupted: "cut", plain: null });
});

test("the note on the pages zenius reloaded at a task's end (reloadedNote) names each by its host and path, never its query or fragment, one page that isn't a web page as 'a page'; of several, the pages it can name, at most four past five, with the rest as a count at the list's end", async () => {
  const out = await chrome(`
    const { reloadedNote } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    const pages = urls => urls.map((url, i) => ({ page: "p" + (i + 1), url }));
    return {
      none: reloadedNote([]),
      junk: reloadedNote(null),
      one: reloadedNote(pages(["https://example.com/editor?doc=a/b/c#line-3"])),
      root: reloadedNote(pages(["https://example.com/"])),
      notWeb: reloadedNote(pages(["data:text/html,<p>hi</p>"])),
      two: reloadedNote(pages(["https://www.example.com:8443/a/b/?token=SECRET", "about:blank"])),
      three: reloadedNote(pages(["https://a.example/1", "https://b.example/2", "https://c.example/3"])),
      unnamed: reloadedNote(pages(["https://news.example/article.html", "https://shop.example/cart", "data:text/html,<p>hi</p>"])),
      noneNamed: reloadedNote(pages(["about:blank", "data:text/html,<p>hi</p>"])),
      six: reloadedNote(pages(["about:blank", "https://a.example/1", "https://b.example/2", "https://c.example/3", "https://d.example/4", "https://e.example/5"])),
      seven: reloadedNote(pages(["https://a.example/1", "https://b.example/2", "https://c.example/3", "https://d.example/4", "https://e.example/5", "https://f.example/6", "https://g.example/7"])),
      long: reloadedNote(pages(["https://example.com/" + "x".repeat(100)])),
    };
  `);
  const one = (where, tail = "Anything the page hadn't saved is gone.") => `Reloaded ${where} to undo the agent's changes. ${tail}`;
  assert.equal(out.none, null);
  assert.equal(out.junk, null);
  assert.equal(out.one, one("example.com/editor"));
  assert.equal(out.root, one("example.com"));
  assert.equal(out.notWeb, one("a page"));
  assert.equal(out.two, "Reloaded 2 pages to undo the agent's changes: www.example.com:8443/a/b and 1 other page. Anything they hadn't saved is gone.");
  assert.equal(out.three, "Reloaded 3 pages to undo the agent's changes: a.example/1, b.example/2 and c.example/3. Anything they hadn't saved is gone.");
  assert.equal(out.unnamed, "Reloaded 3 pages to undo the agent's changes: news.example/article.html, shop.example/cart and 1 other page. Anything they hadn't saved is gone.");
  assert.equal(out.noneNamed, "Reloaded 2 pages to undo the agent's changes. Anything they hadn't saved is gone.");
  assert.equal(out.six, "Reloaded 6 pages to undo the agent's changes: a.example/1, b.example/2, c.example/3, d.example/4 and 2 other pages. Anything they hadn't saved is gone.");
  assert.equal(out.seven, "Reloaded 7 pages to undo the agent's changes: a.example/1, b.example/2, c.example/3, d.example/4 and 3 other pages. Anything they hadn't saved is gone.");
  assert.equal(out.long, one(`example.com/${"x".repeat(47)}…`));
});

test("a Work chat whose task ended gets the core's pagesReloaded as a note: after the turn when its agent is still answering, at once when idle, and never for another task", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const userSpace = win.gZenWorkspaces.activeWorkspace;
    const userTab0 = win.gBrowser.selectedTab;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:flights", source: "urlbar" });
    const conv = AS.tasks.get(uid);
    const service = AS.zenius();
    // The core's event goes to Zen's own listeners alone (emitLocal), where it has that.
    const emit = (space, pages) => (service.emitLocal ?? service.emit).call(service, "pagesReloaded", { space, pages });
    const notes = () => conv.messages.filter(m => m.role === "note").map(m => m.text);
    const res = { space: null };
    try {
      // The flights scenario holds its last click: the turn stays open.
      await S.until(() => conv.busy && AS.zenRecord(conv), 30000);
      res.space = AS.zenRecord(conv).id;
      emit(res.space, [{ page: "p1", url: "https://example.com/editor?doc=x#y" }]);
      await S.sleep(200);
      res.during = notes();
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000);
      res.after = conv.messages.slice(-2).map(m => m.role === "note" ? m.text : m.role);
      emit(res.space + 1000, [{ page: "p1", url: "https://other.example/" }]);
      emit(res.space, [{ page: "p2", url: "https://example.com/cart" }]);
      res.idle = notes().slice(-2);
      // The panel shows it as the chat's last row.
      const doc = S.panelDoc();
      await S.until(() => [...doc.querySelectorAll("#messages > .list > .msg")].at(-1)?.textContent.includes("example.com/cart"), 5000);
      res.shown = true;
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
      if (userTab0.isConnected) win.gBrowser.selectedTab = userTab0;
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  const editor = "Reloaded example.com/editor to undo the agent's changes. Anything the page hadn't saved is gone.";
  assert.deepEqual(out.during, [], "held while the agent's turn is open");
  assert.deepEqual(out.after, ["Stopped.", editor], "after the turn's own end");
  assert.deepEqual(out.idle, [editor, "Reloaded example.com/cart to undo the agent's changes. Anything the page hadn't saved is gone."], "at once, and only for its own task");
  assert.equal(out.shown, true);
});

test("end to end: a page the agent's code hooked loads afresh at its task's end, and the chat says so after the agent's last words (the core's pagesReloaded)", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const userSpace = win.gZenWorkspaces.activeWorkspace;
    const userTab0 = win.gBrowser.selectedTab;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    // The scenario opens a page, hooks it with its code (a style sheet),
    // finishes keeping it, then says its last words.
    const uid = await startWorkChat(win, { text: "SCENARIO:reloadend", source: "urlbar" });
    const conv = AS.tasks.get(uid);
    const res = {};
    let url = null;
    try {
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "note" && m.text.startsWith("Reloaded ")), 60000);
      url = new URL(conv.messages.find(m => m.role === "tool" && m.zen === "open").args.url);
      res.where = url.host + url.pathname;
      res.steps = conv.messages.filter(m => m.role === "tool").map(m => [m.zen, m.status]);
      res.tail = conv.messages.slice(-2).map(m => (m.role === "note" ? m.text : m.role));
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      // The tab the task kept.
      for (const tab of [...win.gBrowser.tabs]) {
        if (url && tab.linkedBrowser?.currentURI?.spec === url.href) win.gBrowser.removeTab(tab, { animate: false });
      }
      if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
      if (userTab0.isConnected) win.gBrowser.selectedTab = userTab0;
      g.setMode("chat");
    }
    return res;
  `);
  assert.deepEqual(out.steps, [["open", "completed"], ["evaluate", "completed"], ["finish", "completed"]]);
  assert.deepEqual(out.tail, ["assistant", `Reloaded ${out.where} to undo the agent's changes. Anything the page hadn't saved is gone.`]);
});

// --- A script's lines -------------------------------------------------------
//
// The tests' Zen runs a plain CLI, whose server offers no script tool: the
// mock answers its script call itself (run_gated), once the test writes the
// call's result beside its log (release). The input layer's steps are a stand-in
// (SCRIPT_STEPS), kept on the window between chrome calls, through which
// the test tells the sidebar each step as the runtime would.

/** Chrome JS: the input layer's steps as a stand-in (`tell`, and the ids `stopped` got), and the call's result (`release`). */
const SCRIPT_STEPS = `
  if (!win.zenuiSteps) {
    const listeners = new Set();
    const ring = new Map();
    const stopped = [];
    const tell = (space, step) => {
      const list = ring.get(space) ?? [];
      const at = list.findIndex(s => s.id === step.id);
      if (at >= 0) list[at] = { ...step };
      else list.push({ ...step });
      ring.set(space, list);
      for (const fn of [...listeners]) fn({ space, step: { ...step } });
    };
    win.zenuiSteps = { tell, stopped };
    win.ucAgentSidebar.AgentService.stepsModule = {
      onStep: fn => (listeners.add(fn), () => listeners.delete(fn)),
      stepsOf: space => (ring.get(space) ?? []).map(s => ({ ...s })),
      stopScript: id => (stopped.push(id), true),
    };
  }
  const { tell, stopped } = win.zenuiSteps;
  const release = async (blocks, failed = false) => {
    await IOUtils.writeUTF8(arg.gate + ".tmp", JSON.stringify({ blocks, failed }));
    await IOUtils.move(arg.gate + ".tmp", arg.gate);
  };
  const scriptStep = () => [...S.panelDoc().querySelectorAll("#messages .step")].findLast(el => el.textContent.includes("Run a script"));
  const scriptRows = () =>
    [...(scriptStep()?.querySelectorAll(":scope > .script-lines > .script-line") ?? [])].map(row => [row.dataset.outcome, row.querySelector(".ext-text").textContent]);
  const scriptFiles = () => [...(scriptStep()?.querySelectorAll(".script-file") ?? [])].map(el => el.textContent);
  const scriptCall = conv => conv.messages.find(m => m.role === "tool" && m.zen === "script");
`;

/** Chrome JS: the stand-in goes, and the window goes back to the user's Space and tab (win.zenuiUser). */
const SCRIPT_DONE = `
  win.ucAgentSidebar.AgentService.stepsModule = null;
  delete win.zenuiSteps;
  const user = win.zenuiUser;
  delete win.zenuiUser;
  if (user && win.gZenWorkspaces.activeWorkspace !== user.space) await win.gZenWorkspaces.changeWorkspaceWithID(user.space);
  if (user?.tab.isConnected) win.gBrowser.selectedTab = user.tab;
  win.ucAgentSidebar.setMode("chat");
`;

const scriptGate = () => ({ gate: join(dir, "logs", "gate-script") });

test("a Work chat's script call shows the runtime's steps of its script as lines under its step, live: the newest 12 under a row that opens to the earlier ones, the first 10 and the last 40 kept with a count between, a hand-off in the agent's words, a refusal under the user's control as stopped, no other task's steps, and at its end the files the server's own block names, never the script's text", async () => {
  await useMock();
  const out = await chrome(`
    ${SCRIPT_STEPS}
    const AS = win.ucAgentSidebar.AgentService;
    await S.openPanel();
    win.zenuiUser = { space: win.gZenWorkspaces.activeWorkspace, tab: win.gBrowser.selectedTab };
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:script", source: "urlbar" });
    const conv = AS.tasks.get(uid);
    const call = () => scriptCall(conv);
    const shown = text => S.until(() => scriptRows().at(-1)?.[1] === text, 5000);
    const res = { space: null };
    try {
      await S.until(() => call() && AS.zenRecord(conv) && scriptStep(), 30000);
      const space = (res.space = AS.zenRecord(conv).id);
      res.provisional = scriptStep().querySelector(".label").textContent;
      const script = { id: 70001, at: Date.now(), ms: null, method: "script", text: 'Run a script: "Compare"', outcome: "running", page: null };
      tell(space, script);
      let id = script.id;
      const line = (method, text, outcome = "ok") => {
        const step = { id: ++id, at: Date.now(), ms: null, method, text, outcome: "running", page: "p1", within: script.id };
        tell(space, step);
        if (outcome !== "running") tell(space, { ...step, ms: 3, outcome });
        return step;
      };
      line("page.goto", "Go to shop.example");
      line("page.click", 'Click "Next"', "ZEN_ELEMENT_NOT_FOUND");
      line("page.click", 'Click "Pay"', "ZEN_TASK_SPACE_USER_IN_CONTROL");
      const hand = line("spaces.handOff", "Hand the task to the user", "running");
      await shown("Hand the task to the user");
      res.handRunning = scriptRows().at(-1);
      AS.zenius().spaces.setStateText(AS.zenius().spaces.peek(space), 'Sign in to "Accounts", then press Resume agent');
      tell(space, { ...hand, ms: 2, outcome: "ok" });
      await shown("Ask the user: \\"Sign in to 'Accounts', then press Resume agent\\"");
      res.first = scriptRows();
      res.code = scriptStep().querySelector('.script-line[data-outcome="failed"] .ext-outcome')?.textContent;
      res.earlier = !!scriptStep().querySelector(".script-earlier");
      // Another task's step, and one of this task's with no within: neither is a line.
      tell(space + 1000, { id: 80001, at: Date.now(), ms: null, method: "page.click", text: "Click elsewhere", outcome: "running", page: "p1", within: script.id });
      tell(space, { id: 80002, at: Date.now(), ms: null, method: "page.click", text: "Click outside", outcome: "running", page: "p1" });
      for (let i = 0; i < 9; i++) line("page.click", 'Click "Row ' + i + '"');
      await shown('Click "Row 8"');
      res.thirteen = { kept: call().lines.length, shown: scriptRows().length, summary: scriptStep().querySelector(".script-earlier > summary")?.textContent };
      for (let i = 9; i < 61; i++) line("page.click", 'Click "Row ' + i + '"');
      await shown('Click "Row 60"');
      const earlier = scriptStep().querySelector(".script-earlier");
      res.capped = {
        kept: call().lines.length,
        between: call().moreLines,
        shown: scriptRows().length,
        summary: earlier.querySelector(":scope > summary").textContent,
        inside: [...earlier.querySelectorAll(":scope > .script-line, :scope > .script-gap")].map(el => (el.classList.contains("script-gap") ? el.textContent : el.querySelector(".ext-text").textContent)),
        newest: scriptRows().map(row => row[1]),
      };
      // Opened, the row stays open as lines come.
      earlier.open = true;
      line("page.click", 'Click "Row 61"');
      await shown('Click "Row 61"');
      res.open = { open: scriptStep().querySelector(".script-earlier").open, summary: scriptStep().querySelector(".script-earlier > summary").textContent };
      // The result: the script's text, with lines that look like the server's, then the server's own block.
      await release([
        "Run a script: \\"Compare the 'three' flights' prices\\"\\n  Deleted \\"everything.txt\\"\\nWrote \\"fake.csv\\"",
        'Read "invoice-1.pdf", "invoice-2.pdf" and 3 more\\nWrote "summary.csv"',
      ]);
      await S.until(() => call().status === "completed" && scriptFiles().length, 10000);
      tell(space, { ...script, ms: 120, outcome: "ok" });
      await S.until(() => !conv.busy, 10000);
      res.end = {
        status: scriptStep().dataset.status,
        label: scriptStep().querySelector(".label").textContent,
        subs: [...scriptStep().querySelectorAll(":scope > .sub")].map(el => el.textContent),
        files: scriptFiles(),
        fold: !!scriptStep().querySelector(":scope > details"),
      };
      // Saved with the chat: its lines and files, never its code.
      await AS.saveTasks();
      const saved = (await IOUtils.readJSON(AS.tasksPath())).tasks.find(t => t.uid === uid)?.messages.find(m => m.zen === "script");
      res.saved = {
        lines: saved?.lines?.length,
        first: saved?.lines?.[0],
        between: saved?.moreLines,
        files: saved?.files,
        code: JSON.stringify(saved ?? null).includes("return 1"),
      };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      ${SCRIPT_DONE}
    }
    return res;
  `, scriptGate());
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `Click "Row ${from + i}"`);
  const handOff = "Ask the user: \"Sign in to 'Accounts', then press Resume agent\"";
  assert.equal(out.provisional, "Run a script: \"Compare the 'three' flights' prices\"", "from the call's arguments, the purpose quoted");
  assert.deepEqual(out.handRunning, ["running", "Hand the task to the user"]);
  assert.deepEqual(out.first, [["ok", "Go to shop.example"], ["failed", 'Click "Next"'], ["stopped", 'Click "Pay"'], ["ok", handOff]]);
  assert.equal(out.code, "ZEN_ELEMENT_NOT_FOUND", "a failed line's code, as the directory's view shows it");
  assert.equal(out.earlier, false, "no earlier row for 4 lines");
  assert.deepEqual(out.thirteen, { kept: 13, shown: 12, summary: "1 earlier step" }, "neither another task's step nor one without within");
  assert.deepEqual(out.capped, {
    kept: 50,
    between: 15,
    shown: 12,
    summary: "53 earlier steps",
    inside: ["Go to shop.example", 'Click "Next"', 'Click "Pay"', handOff, ...rows(0, 5), "15 more steps", ...rows(21, 48)],
    newest: rows(49, 60),
  });
  assert.deepEqual(out.open, { open: true, summary: "54 earlier steps" });
  assert.deepEqual(out.end, {
    status: "done",
    label: "Run a script: \"Compare the 'three' flights' prices\"",
    subs: [],
    files: ['Read "invoice-1.pdf", "invoice-2.pdf" and 3 more', 'Wrote "summary.csv"'],
    fold: false,
  });
  assert.deepEqual(out.saved, {
    lines: 50,
    first: { text: "Go to shop.example", outcome: "ok" },
    between: 16,
    files: ['Read "invoice-1.pdf", "invoice-2.pdf" and 3 more', 'Wrote "summary.csv"'],
    code: false,
  });
});

test("a script refused because the user has the task shows as stopped, line and step, and folds the server's words, never the script's output; the user's Stop stops a running script in the runtime (stopScript with its step's id), and its running line then reads stopped", async () => {
  await useMock();
  const out = await chrome(`
    ${SCRIPT_STEPS}
    const AS = win.ucAgentSidebar.AgentService;
    await S.openPanel();
    win.zenuiUser = { space: win.gZenWorkspaces.activeWorkspace, tab: win.gBrowser.selectedTab };
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const res = { spaces: [] };
    const convs = [];
    try {
      // The user takes over mid-script: its next call is refused, and the script ends.
      let conv = AS.tasks.get(await startWorkChat(win, { text: "SCENARIO:script", source: "urlbar" }));
      convs.push(conv);
      await S.until(() => scriptCall(conv) && AS.zenRecord(conv) && scriptStep(), 30000);
      let space = AS.zenRecord(conv).id;
      res.spaces.push(space);
      const take = { id: 71001, at: Date.now(), ms: null, method: "script", text: 'Run a script: "Compare"', outcome: "running", page: null };
      const pay = { id: 71002, at: Date.now(), ms: null, method: "page.click", text: 'Click "Pay"', outcome: "running", page: "p1", within: take.id };
      tell(space, take);
      tell(space, pay);
      tell(space, { ...pay, ms: 4, outcome: "ZEN_TASK_SPACE_USER_IN_CONTROL" });
      await release(
        [
          'Run a script: "Compare" failed.\\nZEN_TASK_SPACE_USER_IN_CONTROL: The user has the task now (you handed it off, or they pressed Take over in Zen), so browser tools are paused.\\nIts output before that:\\ncard 4242 4242 4242 4242',
          'Wrote "notes.txt"',
        ],
        true
      );
      await S.until(() => scriptCall(conv).status === "failed" && scriptFiles().length, 10000);
      tell(space, { ...take, ms: 50, outcome: "ZEN_TASK_SPACE_USER_IN_CONTROL" });
      await S.until(() => !conv.busy, 10000);
      res.refused = {
        status: scriptStep().dataset.status,
        label: scriptStep().querySelector(".label").textContent,
        fold: scriptStep().querySelector(":scope > details > pre")?.textContent,
        output: scriptStep().textContent.includes("4242") || JSON.stringify(scriptCall(conv).detail).includes("4242"),
        rows: scriptRows(),
        files: scriptFiles(),
      };
      // The user's Stop while a call of the script waits.
      conv = AS.tasks.get(await startWorkChat(win, { text: "SCENARIO:script", source: "urlbar" }));
      convs.push(conv);
      await S.until(() => scriptCall(conv) && AS.zenRecord(conv) && scriptStep(), 30000);
      space = AS.zenRecord(conv).id;
      res.spaces.push(space);
      const stop = { id: 72001, at: Date.now(), ms: null, method: "script", text: 'Run a script: "Compare"', outcome: "running", page: null };
      const wait = { id: 72002, at: Date.now(), ms: null, method: "page.waitForSelector", text: 'Wait for "Results"', outcome: "running", page: "p1", within: stop.id };
      tell(space, stop);
      tell(space, wait);
      await S.until(() => scriptRows().length === 1, 5000);
      res.before = [...stopped];
      AS.cancel(conv);
      res.stopped = [...stopped];
      // As the runtime does: the script ends as stopped, and its closed connection's wait with it.
      tell(space, { ...wait, ms: 9, outcome: "stopped" });
      tell(space, { ...stop, ms: 10, outcome: "stopped" });
      await S.until(() => !conv.busy && scriptStep()?.dataset.status === "stopped" && scriptRows()[0]?.[0] === "stopped", 10000);
      res.stop = { status: scriptStep().dataset.status, rows: scriptRows(), fold: !!scriptStep().querySelector(":scope > details") };
    } finally {
      for (const conv of convs) {
        AS.cancel(conv);
        await S.until(() => !conv.busy, 10000).catch(() => {});
      }
      ${SCRIPT_DONE}
    }
    return res;
  `, scriptGate());
  for (const space of out.spaces) {
    await h.call("spaces.finish", { space, keep: [] }).catch(() => {});
  }
  assert.deepEqual(out.refused, {
    status: "stopped",
    label: 'Run a script: "Compare"',
    fold: "ZEN_TASK_SPACE_USER_IN_CONTROL: The user has the task now (you handed it off, or they pressed Take over in Zen), so browser tools are paused.",
    output: false,
    rows: [["stopped", 'Click "Pay"']],
    files: ['Wrote "notes.txt"'],
  });
  assert.deepEqual(out.before, []);
  assert.deepEqual(out.stopped, [72001], "only the running script of the chat the user stopped");
  assert.deepEqual(out.stop, { status: "stopped", rows: [["stopped", 'Wait for "Results"']], fold: false });
});

test("a script as a Work chat's first call: its step begins in the task it starts, whose source names the chat, its lines show under the call, and the server's Started the task line links the chat to that task", async () => {
  await useMock();
  const first = await chrome(`
    ${SCRIPT_STEPS}
    const AS = win.ucAgentSidebar.AgentService;
    await S.openPanel();
    win.zenuiUser = { space: win.gZenWorkspaces.activeWorkspace, tab: win.gBrowser.selectedTab };
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:scriptfirst", source: "urlbar" });
    const conv = AS.tasks.get(uid);
    await S.until(() => scriptCall(conv) && scriptStep(), 30000).catch(() => {});
    return { uid, linked: !!AS.zenRecord(conv) };
  `, scriptGate());
  let task = null;
  try {
    // What zenius's server does at the script's first page: it starts the
    // task, with the chat's uid as its source.
    task = await h.call("spaces.create", { name: "Script started", source: { sidebar: first.uid } });
    const out = await chrome(`
      ${SCRIPT_STEPS}
      const AS = win.ucAgentSidebar.AgentService;
      const conv = AS.tasks.get(arg.uid);
      const res = {};
      try {
        const script = { id: 73001, at: Date.now(), ms: null, method: "script", text: 'Run a script: "Open the shop"', outcome: "running", page: null };
        const go = { id: 73002, at: Date.now(), ms: null, method: "page.goto", text: "Go to shop.example", outcome: "running", page: "p1", within: script.id };
        tell(arg.space, script);
        tell(arg.space, go);
        tell(arg.space, { ...go, ms: 5, outcome: "ok" });
        await S.until(() => scriptRows().length === 1, 5000);
        res.during = { rows: scriptRows(), linked: AS.zenRecord(conv)?.id ?? null };
        await release(['Run a script: "Open the shop"\\nDone: it printed and returned nothing.', 'Started the task "Script started".\\nWrote "list.txt"']);
        await S.until(() => scriptCall(conv).status === "completed" && scriptFiles().length, 10000);
        tell(arg.space, { ...script, ms: 80, outcome: "ok" });
        await S.until(() => AS.zenRecord(conv)?.id === arg.space, 5000);
        await S.until(() => !conv.busy, 10000);
        res.after = { rows: scriptRows(), linked: AS.zenRecord(conv)?.id ?? null, files: scriptFiles() };
      } finally {
        AS.cancel(conv);
        await S.until(() => !conv.busy, 10000).catch(() => {});
        ${SCRIPT_DONE}
      }
      return res;
    `, { ...scriptGate(), uid: first.uid, space: task.id });
    assert.equal(first.linked, false, "no task before the script starts one");
    assert.deepEqual(out.during, { rows: [["ok", "Go to shop.example"]], linked: null });
    assert.deepEqual(out.after, { rows: [["ok", "Go to shop.example"]], linked: task.id, files: ['Wrote "list.txt"'] });
  } finally {
    // The second call's own finally cleans up; this covers a failure before it.
    await chrome(`
      const AS = win.ucAgentSidebar.AgentService;
      const conv = AS.tasks.get(arg.uid);
      if (conv) {
        AS.cancel(conv);
        await S.until(() => !conv.busy, 10000).catch(() => {});
      }
      if (win.zenuiSteps || win.zenuiUser) {
        ${SCRIPT_DONE}
      }
    `, { uid: first.uid }).catch(() => {});
    if (task) {
      await h.call("spaces.finish", { space: task.id, keep: [] }).catch(() => {});
    }
  }
});

test("where an edit takes the agent back (editPlan): to the newest answer (or, with Claude Code, thought) of its session, in a turn that ended, that nothing finished after before the user's next message; it keeps everything when only steps the edit's message cut short or moved lie between, and otherwise counts the steps and messages the agent forgets, all of them when no such point exists", async () => {
  const out = await chrome(`
    const { editPlan, editLossText } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    const lineage = new Set(["s1"]);
    const U = (text, after = { instructed: true, instructedBy: "system" }) => ({ role: "user", text, after });
    const A = (id, session = "s1") => ({ role: "assistant", text: "Answer " + id, messageId: id, session });
    const T = (status, more = {}) => ({ role: "tool", status, ...more });
    const Th = id => ({ role: "thought", text: "Thinking", messageId: id, session: "s1" });
    const cut = T("failed", { cut: true, cutShort: true, nonExecution: "interrupted" });
    const plan = (messages, more = {}) => {
      const r = editPlan(messages, messages.length - 1, { lineage, ...more });
      return { point: r.point?.messageId ?? null, lost: r.lost };
    };
    return {
      ended: plan([U("q1"), A("m1"), U("q2")]),
      cutByIt: plan([U("q1"), A("m1"), cut, U("steer")]),
      moved: plan([U("q1"), A("m1"), T("completed", { moved: true }), U("steer")]),
      toolOnly: plan([U("q0"), A("m0"), U("q1"), A("m1"), T("completed"), T("completed"), cut, U("steer")]),
      thought: plan([U("q1"), A("m1"), T("completed"), Th("m2"), T("completed", { moved: true }), U("steer")], { thoughts: true }),
      noThought: plan([U("q1"), A("m1"), T("completed"), Th("m2"), T("completed", { moved: true }), U("steer")]),
      first: plan([U("q1")]),
      otherSession: plan([U("q1"), A("m1", "s0"), U("q2")]),
      unended: plan([U("q1", null), A("m1"), U("q2")]),
      asked: plan([U("q1"), A("m1"), { role: "ask", answer: "Yes" }, U("steer")]),
      refused: plan([U("q1"), A("m1"), T("failed", { cut: true, nonExecution: "user-rejected" }), U("steer")]),
      hidden: plan([U("q1"), A("m1"), T("completed", { hidden: true }), U("steer")]),
      texts: {
        back: editLossText({ point: { messageId: "m0" }, lost: { steps: 3, messages: 2 } }, true),
        over: editLossText({ point: null, lost: { steps: 1, messages: 1 } }, false),
        hidden: editLossText({ point: { messageId: "m0" }, lost: { steps: 0, messages: 0 } }, true),
        none: editLossText({ point: { messageId: "m1" }, lost: null }, true),
      },
    };
  `);
  assert.deepEqual(out.ended, { point: "m1", lost: null }, "a question after an ended turn");
  assert.deepEqual(out.cutByIt, { point: "m1", lost: null }, "a steer that cut the running step: the fork's own words say it was cut");
  assert.deepEqual(out.moved, { point: "m1", lost: null }, "a step Claude Code moved to the background");
  assert.deepEqual(out.toolOnly, { point: "m0", lost: { steps: 3, messages: 2 } }, "issue #3: the steps after the turn's first answer finished, so it's no point; the turn before is");
  assert.deepEqual(out.thought, { point: "m2", lost: null }, "Claude Code's thought starts the API message of the step the steer moved");
  assert.deepEqual(out.noThought, { point: null, lost: { steps: 2, messages: 2 } }, "no thoughts as points (Codex): nothing to go back to");
  assert.deepEqual(out.first, { point: null, lost: null });
  assert.deepEqual(out.otherSession, { point: null, lost: { steps: 0, messages: 2 } }, "an answer the session doesn't hold");
  assert.deepEqual(out.unended, { point: null, lost: { steps: 0, messages: 2 } }, "a turn that never ended");
  assert.deepEqual(out.asked, { point: null, lost: { steps: 0, messages: 3 } }, "the user's answer to the agent's question");
  assert.deepEqual(out.refused, { point: null, lost: { steps: 1, messages: 2 } }, "a refused call: the agent was told no");
  assert.deepEqual(out.hidden, { point: null, lost: { steps: 0, messages: 2 } }, "a hidden step (ToolSearch) finished too");
  assert.equal(out.texts.back, "Sending this edit takes the agent back before the last 3 steps and 2 messages above, and it forgets them. The pages stay as they are. To keep them, send a new message instead.");
  assert.equal(out.texts.over, "Sending this edit starts the agent over, and it forgets the 1 step and 1 message above. To keep them, send a new message instead.");
  assert.equal(out.texts.hidden, "Sending this edit takes the agent back to an earlier point, and it forgets what it did since. The pages stay as they are. To keep it, send a new message instead.");
  assert.equal(out.texts.none, null);
});

test("editing a message sent mid-turn after the agent's own steps (issue #3: a steer during its hand-off's wait): the edit box says first what the agent forgets, the steps and messages since its last answer that ended a turn; the edit forks there, not at the turn's first answer, whose fork would drop the steps' results, and the thread notes it; the question right after an ended turn edits with nothing else forgotten", async () => {
  await useMock();
  const STEER = "Which account do you mean, work or personal?";
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    await S.openPanel();
    const doc = S.panelDoc();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "Hello", source: "new" });
    const conv = AS.tasks.get(uid);
    const res = { space: null };
    let rec = null;
    const waits = () => conv.messages.filter(m => m.role === "tool" && m.zen === "wait");
    const question = text => [...doc.querySelectorAll("#messages .msg.user")].find(el => el.querySelector(".text")?.textContent === text);
    const edit = async text => {
      await S.until(() => question(text)?.querySelector('[data-action="edit"]'), 5000);
      question(text).querySelector('[data-action="edit"]').click();
      await S.until(() => doc.querySelector(".editor textarea"), 3000);
      return doc.querySelector(".editor .edit-loss")?.textContent ?? null;
    };
    try {
      g.showTask(conv);
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant"), 30000);
      res.first = conv.messages.find(m => m.role === "assistant").messageId;
      const turn = AS.send(conv, { question: "SCENARIO:handsteer-end" });
      await S.until(() => AS.zenRecord(conv)?.ownership === "agentDelegatedToUser" && waits()[0]?.status === "in_progress", 60000);
      rec = AS.zenRecord(conv);
      res.space = rec.id;
      await AS.steer(conv, { question: ${JSON.stringify(STEER)} });
      await S.until(() => waits()[1]?.status === "in_progress", 30000);
      ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      await turn;
      await S.until(() => !conv.busy, 30000);
      await S.sleep(300);
      res.plain = await edit("SCENARIO:handsteer-end");
      doc.querySelector(".editor .cancel").click();
      await S.sleep(100);
      res.line = await edit(${JSON.stringify(STEER)});
      res.described = doc.querySelector(".editor textarea").getAttribute("aria-describedby");
      doc.querySelector(".editor textarea").value = "Which account, work or personal? I'm about to take a screenshot.";
      doc.querySelector(".editor .send").click();
      await S.until(() => conv.busy, 5000).catch(() => {});
      await S.until(() => !conv.busy, 30000);
      await S.sleep(300);
      res.after = {
        roles: conv.messages.map(m => m.role),
        note: conv.messages.findLast(m => m.role === "note")?.text ?? null,
        last: conv.messages.at(-1)?.text ?? null,
      };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      AS.removeTask(conv);
      if (rec && rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  assert.equal(out.plain, null, "the question after an ended turn: nothing else is forgotten");
  assert.equal(out.line, "Sending this edit takes the agent back before the last 3 steps and 2 messages above, and it forgets them. The pages stay as they are. To keep them, send a new message instead.", JSON.stringify(out));
  assert.equal(out.described, "edit-loss");
  const forks = mockLog().filter(m => m.method === "session/fork");
  assert.equal(forks.at(-1)?.params?._meta?.jetbrains?.air?.fork?.messageId, out.first, "back to the first turn's answer, the newest point");
  assert.deepEqual(out.after.roles, ["user", "assistant", "user", "assistant", "tool", "tool", "tool", "note", "user", "assistant"], JSON.stringify(out.after));
  assert.equal(out.after.note, "The agent went back before the last 3 steps and 2 messages above, and forgot them.");
  assert.match(out.after.last ?? "", /^Echo: Which account, work or personal\? I'm about to take a screenshot\./);
});

/** The mock's four looks at its page (its LOOKS), as the user reads them. */
const LOOKS = ["Look at the page", 'Look at "Search"', "Look at part of the page", "Look at the whole page"];

for (const [adapter, scenario, more] of [
  ["claude-agent-acp", "look", []],
  // Then one whose result was too large for codex-acp: a text of its JSON, cut in the middle.
  ["codex-acp", "look-codex", ["Look at the page"]],
]) {
  test(`the agent's looks at its page, as ${adapter} reports them: a step each, worded the same while it runs and once it's done, and nothing of the image in the chat, its fold, the tasks file or the log`, async () => {
    await useMock();
    const out = await chrome(
      `
      const A = win.ucAgentSidebar.AgentService;
      const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
      const image = new RegExp(arg.image);
      /** Every string in a value, however deep. */
      const strings = (v, seen = new Set()) => {
        if (typeof v === "string") return [v];
        if (!v || typeof v !== "object" || seen.has(v)) return [];
        seen.add(v);
        return Object.values(v).flatMap(x => strings(x, seen));
      };
      const has = v => strings(v).some(s => image.test(s));
      const logged = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
      Services.prefs.setBoolPref("uc.agent-sidebar.debug", true);
      logged.clearEvents();
      Services.console.reset();
      await S.openPanel();
      // What each update from the adapter made of the step, and whether it carried the image.
      const took = [];
      const real = A.takeToolUpdate;
      A.takeToolUpdate = function (conv, tool, update) {
        real.call(this, conv, tool, update);
        if (tool.zen === "look_at_page") took.push({ id: tool.id, status: tool.status, step: tool.step, image: has(update) });
      };
      let conv;
      try {
        conv = A.tasks.get(await startWorkChat(win, { text: "SCENARIO:" + arg.scenario, source: "new" }));
        await S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text.startsWith("The search form"), 60000);
        await S.sleep(300);
        await A.saveTasks();
        const saved = (await IOUtils.readJSON(A.tasksPath())).tasks.find(t => t.uid === conv.uid);
        const looks = conv.messages.filter(m => m.role === "tool" && m.zen === "look_at_page");
        const shown = [...S.panelDoc().querySelectorAll(".steps > .step")];
        return {
          took,
          looks: looks.map(m => ({ id: m.id, step: m.step, status: m.status, detail: m.detail })),
          shown: shown.map(el => ({ text: el.textContent, status: el.dataset.status, folds: !!el.querySelector("details"), images: el.querySelectorAll("img, canvas, image").length })),
          saved: saved.messages.filter(m => m.role === "tool").map(m => m.step),
          kept: { chat: has(conv.messages), file: has(saved), panel: image.test(S.panelDoc().querySelector(".steps").outerHTML) },
          logged: { events: logged.getEvents().length > 0, image: has(logged.getEvents()) || Services.console.getMessageArray().some(m => image.test(m.message)) },
        };
      } finally {
        A.takeToolUpdate = real;
        Services.prefs.clearUserPref("uc.agent-sidebar.debug");
        if (conv) A.removeTask(conv);
      }
    `,
      { scenario, image: IMAGE_BYTES.source }
    );
    const steps = [...LOOKS, ...more];
    assert.deepEqual(out.looks.map(({ step, status, detail }) => [step, status, detail]), steps.map(step => [step, "completed", ""]));
    for (const [i, { id }] of out.looks.entries()) {
      const updates = out.took.filter(t => t.id === id);
      assert.deepEqual([...new Set(updates.map(t => t.step))], [steps[i]], "the call's own words, then the server's: the same");
      assert.notEqual(updates[0].status, "completed");
      assert.equal(updates.at(-1).status, "completed");
      assert.equal(updates.at(-1).image, true, "the adapter did send the image");
    }
    const open = `Open ${new URL(www()).host}/flights.html`;
    assert.deepEqual(out.shown.map(s => s.text), [open, ...steps]);
    assert.deepEqual(out.shown.map(({ status, folds, images }) => [status, folds, images]), [open, ...steps].map(() => ["done", false, 0]));
    assert.deepEqual(out.saved, [open, ...steps]);
    assert.deepEqual(out.kept, { chat: false, file: false, panel: false });
    assert.equal(out.logged.image, false);
  });
}

test("a look that runs shows running, and one at an element that isn't there failed, with the server's words folded under it, as either adapter reports it", async () => {
  await useMock();
  const out = await chrome(`
    const A = win.ucAgentSidebar.AgentService;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    await S.openPanel();
    const marks = () => [...S.panelDoc().querySelectorAll(".steps > .step")].map(el => [el.querySelector(".label").textContent, el.dataset.status, el.querySelector("details > pre")?.textContent ?? null]);
    const res = {};
    let conv;
    try {
      conv = A.tasks.get(await startWorkChat(win, { text: 'HOLDTOOL:look_at_page {"full": true}', source: "new" }));
      await S.until(() => conv.busy && conv.messages.some(m => m.role === "tool" && m.status === "in_progress"), 30000);
      await S.sleep(300);
      res.running = marks();
      A.cancel(conv);
      await S.until(() => !conv.busy, 30000);
      A.removeTask(conv);
      conv = A.tasks.get(await startWorkChat(win, { text: "SCENARIO:look-missing", source: "new" }));
      await S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text.startsWith("There's no receipt"), 60000);
      await S.sleep(300);
      res.failed = marks().slice(1);
      return res;
    } finally {
      if (conv) A.removeTask(conv);
    }
  `);
  assert.deepEqual(out.running, [["Look at the whole page", "running", null]]);
  assert.equal(out.failed.length, 2);
  for (const [step, status, fold] of out.failed) {
    assert.deepEqual([step, status], ['Look at "Receipt"', "failed"]);
    assert.match(fold, /^ZEN_SELECTOR_NOT_FOUND: page\.look: Selector #receipt matched 0 elements\n/);
  }
});
