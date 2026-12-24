// zenius's agent sidebar (docs/agent-sidebar.md), headless: the live card and
// the ways in. The card draws only while the user can see it, and paints only
// an agent's page of its chat's own task; a finished task's card shows only
// its foot; and the sidebar's ways in are zenius's watch: a directory tab and
// the card's Watch, with Ctrl+Tab back. The shared setup is in
// sidebar-lib.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chrome, h, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

test("the live card draws only while the user can see it; Watch moves the window only on its click, and ⌃Tab back only while watching; Take over is zenius's own, until its Resume agent", async t => {
  await useMock();
  const before = await h.call("dev.viewState");
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    const P = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebarPictureParent.sys.mjs");
    await S.openPanel();
    const userSpace = win.gZenWorkspaces.activeWorkspace;
    const userTab = win.gBrowser.selectedTab;
    const atUser = () => win.gZenWorkspaces.activeWorkspace === userSpace && win.gBrowser.selectedTab === userTab;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    // The flights scene holds its last click, so the agent keeps working.
    const uid = await startWorkChat(win, { text: "SCENARIO:flights", source: "urlbar" });
    const conv = AS.tasks.get(uid);
    const doc = S.panelDoc();
    const live = doc.getElementById("live");
    const drawn = () => Number(live.dataset.drawn ?? 0);
    const ctrlTab = () => win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Tab", code: "Tab", keyCode: 9, ctrlKey: true, bubbles: true, cancelable: true }));
    const res = { space: null };
    try {
      await S.until(() => conv.busy && AS.zenRecord(conv) && AS.zenFrontTab(conv) && !live.hidden && live.dataset.live === "true", 30000);
      const rec = AS.zenRecord(conv);
      res.space = rec.id;
      // The agent's run opened and filled its page: the window stayed put.
      res.during = { atUser: atUser(), watching: g.watching };
      // A picture every 2 s while the card shows; none in Chat, where Work's
      // card can't be seen; again once it shows.
      let mark = drawn();
      await S.sleep(4500);
      res.shown = drawn() - mark;
      g.setMode("chat");
      await S.sleep(300);
      mark = drawn();
      await S.sleep(4500);
      res.unseen = drawn() - mark;
      g.showTask(uid);
      await S.until(() => doc.documentElement.dataset.mode === "work" && !live.hidden, 5000);
      mark = drawn();
      await S.sleep(4500);
      res.again = drawn() - mark;
      // ⌃Tab while not watching isn't the sidebar's.
      res.ctrlTabUnwatched = { notStopped: ctrlTab(), atUser: atUser() };
      // Watch, on its click: the task's Space; the card says ⌃Tab is the way
      // back where Watch was, and zenius's strip says
      // "Watching <task> [⌃Tab]" (the chip shows only where the strip can't be read).
      doc.getElementById("watch").click();
      await S.until(() => g.watching === uid, 10000);
      res.watch = { space: win.gZenWorkspaces.activeWorkspace === rec.uuid, watchShown: !doc.getElementById("watch").hidden, hint: doc.getElementById("watch-hint").hidden ? null : doc.getElementById("watch-hint").textContent, card: doc.getElementById("live").dataset.watching, chip: !(win.document.getElementById("zenius-watch-pill")?.hidden ?? true), strip: win.document.getElementById("zenius-agents-strip").getAttribute("watching"), attr: win.document.documentElement.getAttribute("data-zenius-watching") === uid };
      // The user's ⌃Tab goes back to their Space and tab.
      res.ctrlTabWatched = { stopped: !ctrlTab() };
      await S.until(() => g.watching === null && atUser(), 5000);
      res.back = { atUser: atUser(), watching: g.watching, button: doc.getElementById("watch").hidden ? null : doc.getElementById("watch").textContent, hintShown: !doc.getElementById("watch-hint").hidden, card: doc.getElementById("live").dataset.watching };
      // Take over: zenius's own (the tasks panel's), then a watch; the
      // button's call says whether the user has the task.
      const realTakeOver = g.takeOver;
      let taking = null;
      g.takeOver = (...args) => (taking = realTakeOver(...args));
      try {
        doc.getElementById("take-over").click();
        await S.until(() => taking, 5000);
        res.took = await taking;
      } finally {
        g.takeOver = realTakeOver;
      }
      await S.until(() => AS.isHeld(conv) === "takeover" && g.watching === uid, 10000);
      await S.until(() => /^You have control/.test(doc.getElementById("live-text").textContent), 5000);
      res.takeover = { held: AS.isHeld(conv), ownership: rec.ownership, watching: g.watching === uid, text: doc.getElementById("live-text").textContent.split(" on ")[0], takeOverShown: !doc.getElementById("take-over").hidden };
      // While the user has the page, where they may type a password, the
      // card paints nothing: it keeps its last picture.
      mark = drawn();
      res.heldPicture = await P.drawPicture(conv, AS.zenFrontTab(conv), { width: 320, height: 160 });
      await S.sleep(2500);
      res.heldDrawn = drawn() - mark;
      // zenius's Resume agent, on its control card over the page, hands it
      // back. The card takes clicks 400 ms after it shows (notices.sys.mjs's
      // ARM_MS: a double click on Take over mustn't land on it).
      const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
      const card = await S.until(() => [...win.gBrowser.tabs].map(tab => N.noticeElement(tab, "zenius-control")).find(Boolean), 5000);
      await S.sleep(600);
      [...(card?.querySelectorAll("button") ?? [])].find(b => b.textContent === "Resume agent")?.click();
      await S.until(() => !AS.isHeld(conv) && rec.ownership === "agent", 10000);
      res.resumed = { held: AS.isHeld(conv), ownership: rec.ownership };
    } finally {
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000);
      if (g.watching) await g.stopWatching();
      if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
      if (userTab.isConnected) win.gBrowser.selectedTab = userTab;
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  t.diagnostic(`live card: ${out.shown} pictures in 4.5 s shown, ${out.unseen} unseen, ${out.again} again`);
  assert.deepEqual(out.during, { atUser: true, watching: null }, "the agent's run never moves the window");
  assert.ok(out.shown >= 1 && out.shown <= 3, `pictures while shown: ${out.shown}`);
  assert.equal(out.unseen, 0, "no picture while the card can't be seen");
  assert.ok(out.again >= 1, `pictures once it shows again: ${out.again}`);
  assert.deepEqual(out.ctrlTabUnwatched, { notStopped: true, atUser: true }, "⌃Tab while not watching is Zen's");
  const ctrlTabLabel = process.platform === "darwin" ? "⌃Tab" : "Ctrl+Tab";
  assert.deepEqual(out.watch, { space: true, watchShown: false, hint: `${ctrlTabLabel} back to your tabs`, card: "true", chip: false, strip: "true", attr: true });
  assert.deepEqual(out.ctrlTabWatched, { stopped: true });
  assert.deepEqual(out.back, { atUser: true, watching: null, button: "Watch", hintShown: false, card: "false" });
  assert.equal(out.took, true, "the Take over button's call says the user has the task");
  assert.deepEqual(out.takeover, { held: "takeover", ownership: "agentDelegatedToUser", watching: true, text: "You have control", takeOverShown: false });
  assert.equal(out.heldPicture, null, "no picture of the page while the user has it");
  assert.equal(out.heldDrawn, 0, "the card draws nothing while the user has the page");
  assert.deepEqual(out.resumed, { held: false, ownership: "agent" });
  const after = await h.call("dev.viewState");
  assert.equal(after.windows[0].activeWorkspace, before.windows[0].activeWorkspace, "the user's Space at the end");
});
test("the card paints only an agent's page of its chat's own task, checked before the actor is made: never the user's tab, a tab they opened from the task's page, or another task's page; a picture is raw pixels of the size asked; a page too busy to answer costs only itself, and the card keeps what it has", async () => {
  await useMock();
  const other = await h.createSpace({ name: `UI sidebar other ${run}` });
  let out;
  try {
    await h.call("page.goto", { space: other.id, page: "p1", url: `${www()}/zen-ux/hidden.html?other` });
    out = await chrome(
      `
      const g = win.ucAgentSidebar;
      const AS = g.AgentService;
      const P = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebarPictureParent.sys.mjs");
      await S.openPanel();
      const userSpace = win.gZenWorkspaces.activeWorkspace;
      const userTab0 = win.gBrowser.selectedTab;
      const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
      const uid = await startWorkChat(win, { text: "SCENARIO:flights", source: "urlbar" });
      const conv = AS.tasks.get(uid);
      const doc = S.panelDoc();
      const live = doc.getElementById("live");
      const drawn = () => Number(live.dataset.drawn ?? 0);
      const actorIn = tab => tab.linkedBrowser.browsingContext?.currentWindowGlobal?.getExistingActor("AgentSidebarPicture") ?? null;
      const size = { width: 320, height: 160 };
      const principal = Services.scriptSecurityManager.getSystemPrincipal();
      const loaded = tab => S.until(() => !tab.hasAttribute("busy") && tab.linkedBrowser.currentURI.spec.startsWith("http"), 10000);
      const opened = [];
      const res = { space: null };
      try {
        await S.until(() => conv.busy && AS.zenRecord(conv) && AS.zenFrontTab(conv) && !live.hidden && live.dataset.live === "true" && drawn() > 0, 30000);
        const rec = AS.zenRecord(conv);
        res.space = rec.id;
        const agentTab = AS.zenFrontTab(conv);
        const zp = AS.zenius().pages;
        // The agent's page: pixels exactly as wide as asked, no taller.
        const pic = await P.drawPicture(conv, agentTab, size);
        res.agent = { width: pic?.width, tall: pic?.height >= 1 && pic?.height <= size.height, bytes: pic?.pixels?.byteLength === size.width * pic?.height * 4, actor: !!actorIn(agentTab) };
        const refusal = async tab => {
          const picture = await P.drawPicture(conv, tab, size);
          return { picture: picture && picture.width + "x" + picture.height, paintable: P.paintable(conv, tab), actor: actorIn(tab) };
        };
        // The user's own tab, in no task, and another client's task.
        const userTab = win.gBrowser.addTab(arg.user, { triggeringPrincipal: principal, inBackground: true });
        opened.push(userTab);
        await loaded(userTab);
        const otherTab = win.gBrowser.getTabForBrowser(ctx.resolvePage({ space: arg.other, page: "p1" }).browser);
        res.refused = { user: await refusal(userTab), other: await refusal(otherTab) };
        // Take over (zenius's own), and a tab the user opens from the page
        // they hold (a middle-click): it joins the task as theirs, with no
        // page of the agent's (zenius's noteOpenedTab; the snapshot layer's red
        // team, 1b). While they hold the task, nothing is painted.
        await g.takeOver(uid);
        await S.until(() => AS.isHeld(conv) === "takeover", 10000);
        const fromTask = win.gBrowser.addTab(arg.user + "?from-task", { triggeringPrincipal: principal, openerBrowser: agentTab.linkedBrowser, inBackground: true });
        opened.push(fromTask);
        await loaded(fromTask);
        res.fromTaskJoined = zp.tabsOf(rec).includes(fromTask) && !zp.forTab(fromTask);
        res.held = await refusal(agentTab);
        // zenius's Resume agent, on its control card (armed 400 ms after it shows).
        const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
        const card = await S.until(() => [...win.gBrowser.tabs].map(tab => N.noticeElement(tab, "zenius-control")).find(Boolean), 5000);
        await S.sleep(600);
        [...card.querySelectorAll("button")].find(b => b.textContent === "Resume agent").click();
        await S.until(() => !AS.isHeld(conv) && rec.ownership === "agent", 10000);
        // The agent has the task again; the user's tab in it is still theirs.
        res.refused.fromTask = await refusal(fromTask);
        // The card shows again (a picture now) with the user's tab as the
        // task's front tab (they picked it): none; with the agent's: one.
        const showAgain = async () => {
          g.setMode("chat");
          await S.sleep(200);
          const mark = drawn();
          g.showTask(uid);
          await S.until(() => doc.documentElement.dataset.mode === "work" && !live.hidden, 5000);
          await S.sleep(1500);
          return drawn() - mark;
        };
        zp.noteFront(fromTask);
        await S.until(() => AS.zenFrontTab(conv) === fromTask, 5000);
        res.frontUser = { drawn: await showAgain(), actor: actorIn(fromTask) };
        zp.noteFront(agentTab);
        await S.until(() => AS.zenFrontTab(conv) === agentTab, 5000);
        res.frontAgent = await showAgain();
        // The agent's page too busy to answer (6 s of its own script): the
        // ask gives up, the parent's main thread runs on, and the card,
        // asking as it shows again, keeps what it has.
        Services.prefs.setIntPref("uc.agent-sidebar.picture-timeout", 1500);
        const busy = ctx.content(agentTab.linkedBrowser.browsingContext, "dev#evalContent", { code: "const end = Date.now() + 6000; while (Date.now() < end) {} return true;", privileged: true }).catch(() => null);
        await S.sleep(200);
        let gap = 0;
        let last = win.performance.now();
        const ticker = win.setInterval(() => {
          const now = win.performance.now();
          gap = Math.max(gap, now - last);
          last = now;
        }, 10);
        const t0 = win.performance.now();
        const busyPicture = await P.drawPicture(conv, agentTab, size);
        res.busy = { picture: busyPicture, ms: Math.round(win.performance.now() - t0) };
        g.setMode("chat");
        await S.sleep(200);
        g.showTask(uid);
        await S.until(() => live.dataset.every === "kept", 5000);
        win.clearInterval(ticker);
        res.busy.every = live.dataset.every;
        res.busy.gap = Math.round(gap);
        await busy;
        // The user's own tab from before the chat has no picture actor
        // either. (A page the card painted while it was the agent's keeps
        // its idle actor once its task ends, until it unloads: an earlier
        // test's kept page.)
        res.ownTab = { paintable: P.paintable(conv, userTab0), actor: actorIn(userTab0) };
      } finally {
        Services.prefs.clearUserPref("uc.agent-sidebar.picture-timeout");
        AS.cancel(conv);
        await S.until(() => !conv.busy, 10000).catch(() => {});
        for (const tab of opened) {
          if (tab.isConnected) win.gBrowser.removeTab(tab, { animate: false });
        }
        if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
        if (userTab0.isConnected) win.gBrowser.selectedTab = userTab0;
        g.setMode("chat");
      }
      return res;
    `,
      { user: `${www()}/zen-ux/hidden.html`, other: other.id }
    );
  } finally {
    await h.call("spaces.finish", { space: other.id, keep: [] }).catch(() => {});
  }
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  assert.deepEqual(out.agent, { width: 320, tall: true, bytes: true, actor: true }, "the agent's page");
  assert.equal(out.fromTaskJoined, true, "the tab the user opened from the page they held is the task's, with no page of the agent's");
  assert.deepEqual(out.held, { picture: null, paintable: false, actor: out.held.actor }, "nothing painted while the user holds the task");
  const none = { picture: null, paintable: false, actor: null };
  assert.deepEqual(out.refused, { user: none, other: none, fromTask: none });
  assert.deepEqual(out.frontUser, { drawn: 0, actor: null }, "the user's tab as the task's front tab");
  assert.ok(out.frontAgent >= 1, `the agent's page as the front tab again: ${out.frontAgent} pictures`);
  assert.equal(out.busy.picture, null);
  assert.ok(out.busy.ms >= 1400 && out.busy.ms < 3000, `the busy page's ask gave up after ${out.busy.ms} ms`);
  assert.equal(out.busy.every, "kept");
  assert.ok(out.busy.gap < 250, `the parent's main thread ran on: its longest gap was ${out.busy.gap} ms`);
  assert.deepEqual(out.ownTab, { paintable: false, actor: null }, "the user's own tab from before the chat");
});

// The card keeps its last picture only for its own task. drawPicture paints
// a page only while the agent has it, so a finished task's card kept the
// picture of the task shown before it: another task's page.
test("the card shows only its own task's page: from a working task's card to a finished task's, which it doesn't paint, the card shows only its foot, never the other task's picture; back on the working task, its own picture comes again", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    await S.openPanel();
    const doc = S.panelDoc();
    const live = doc.getElementById("live");
    const canvas = doc.getElementById("live-shot");
    const drawn = () => Number(live.dataset.drawn ?? 0);
    // The card's picture: a hash of its pixels, or "blank".
    const picture = () => {
      const { width, height } = canvas;
      if (!width || !height) return "blank";
      const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
      let hash = 0;
      let any = false;
      for (let i = 0; i < data.length; i += 4) {
        any ||= data[i + 3] > 0;
        hash = (Math.imul(hash, 31) + data[i] + data[i + 1] * 7 + data[i + 2] * 13 + data[i + 3] * 17) >>> 0;
      }
      return any ? String(hash) : "blank";
    };
    const made = [];
    try {
      const doneUid = await startWorkChat(win, { text: "SCENARIO:weather", source: "urlbar" });
      const done = AS.tasks.get(doneUid);
      made.push(done);
      await S.until(() => !done.busy && done.messages.some(m => m.role === "assistant") && AS.zenFrontTab(done), 60000);
      const uid = await startWorkChat(win, { text: "SCENARIO:flights", source: "urlbar" });
      const working = AS.tasks.get(uid);
      made.push(working);
      await S.until(() => working.busy && AS.zenFrontTab(working) && !live.hidden && live.dataset.live === "true" && drawn() > 0, 30000);
      await S.sleep(300);
      const theirs = picture();
      const mark = drawn();
      g.showTask(doneUid);
      await S.until(() => doc.documentElement.dataset.mode === "work" && !live.hidden && live.dataset.live === "false", 5000);
      await S.sleep(1500);
      const shown = picture();
      const drew = drawn() - mark;
      // A blank card shows only its foot, not an empty picture.
      const emptyArea = shown === "blank" && doc.defaultView.getComputedStyle(canvas).display !== "none";
      const res = { theirs: theirs !== "blank", finished: { same: shown === theirs, ownOrBlank: shown === "blank" ? drew === 0 : drew > 0, emptyArea } };
      g.showTask(uid);
      await S.until(() => !live.hidden && live.dataset.live === "true", 5000);
      res.back = !!(await S.until(() => picture() !== "blank", 5000).catch(() => false));
      return res;
    } finally {
      for (const c of made) {
        const rec = AS.zenRecord(c);
        if (rec) {
          try { AS.zeniusUI()?.stopByUser(rec); } catch {}
          for (const t of AS.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(t, { animate: false });
        }
        AS.removeTask(c);
      }
      g.setMode("chat");
    }
  `);
  assert.equal(out.theirs, true, "the working task's card has its picture");
  assert.deepEqual(out.finished, { same: false, ownOrBlank: true, emptyArea: false }, "the finished task's card: its foot only, or its own page, never the working task's picture");
  assert.equal(out.back, true, "back on the working task, its own picture comes again");
});

test("the sidebar's ways in are zenius's watch: a directory tab and the card's Watch, with Ctrl+Tab back from each. Where the strip can't be read, the chip says 'Watching <task> [Ctrl+Tab]' in the shown page's corner, capped, and every click on it reaches the page, while watching and after Take over", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const AS = g.AgentService;
    const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
    await S.openPanel();
    const userSpace = win.gZenWorkspaces.activeWorkspace;
    const userTab0 = win.gBrowser.selectedTab;
    const atUser = () => win.gZenWorkspaces.activeWorkspace === userSpace && win.gBrowser.selectedTab === userTab0;
    const key = type => win.dispatchEvent(new win.KeyboardEvent(type, { key: "Tab", code: "Tab", keyCode: 9, ctrlKey: true, bubbles: true, cancelable: true }));
    const ctrlTab = () => {
      const stopped = !key("keydown");
      key("keyup");
      return stopped;
    };
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:flights", source: "urlbar" });
    const conv = AS.tasks.get(uid);
    const doc = S.panelDoc();
    const live = doc.getElementById("live");
    // Where a click at a point lands, by the window's own hit test (which
    // skips pointer-events: none): the page (its <browser>) or chrome.
    const landsOn = (x, y) => {
      const el = win.document.elementFromPoint(x, y);
      if (!el) return "nothing";
      if (el.localName === "browser") return "page";
      if (el.closest?.("#zenius-watch-pill")) return "chip";
      return el.id || el.localName;
    };
    const look = () => {
      const pill = win.document.getElementById("zenius-watch-pill");
      if (!pill || pill.hidden) return { shown: false };
      // The shown page: the selected tab's <browser> (watch.sys.mjs's placeChip).
      const a = win.gBrowser.selectedBrowser.getBoundingClientRect();
      const p = pill.getBoundingClientRect();
      const name = pill.querySelector(".zenius-watch-name");
      const n = name.getBoundingClientRect();
      const k = pill.querySelector(".zenius-watch-key").getBoundingClientRect();
      return {
        shown: true,
        topCenter: [12, 20, 36].map(dy => landsOn(a.left + a.width / 2, a.top + dy)),
        onName: landsOn(n.left + Math.min(40, n.width / 2), n.top + n.height / 2),
        onKey: landsOn(k.left + k.width / 2, k.top + k.height / 2),
        capped: p.width <= 280.5 && p.width <= Math.max(120, a.width * 0.4) + 0.5,
        corner: p.left - a.left >= 0 && p.left - a.left < 20 && p.top - a.top >= 0 && p.top - a.top < 20,
        cut: name.scrollWidth > name.clientWidth,
        key: pill.querySelector(".zenius-watch-key").textContent,
        buttons: pill.querySelectorAll("button").length,
      };
    };
    const res = { space: null };
    try {
      await S.until(() => conv.busy && AS.zenRecord(conv) && AS.zenFrontTab(conv) && !live.hidden, 30000);
      const rec = AS.zenRecord(conv);
      res.space = rec.id;
      // The directory: one of the shown task's tabs.
      g.showTask(uid);
      g.toggleDirectory();
      const chipTab = await S.until(() => V.row(uid)?.querySelector(".asb-dir-tab"), 5000);
      chipTab.click();
      await S.until(() => UI.watching(win) === rec.id && g.watching === uid, 10000);
      res.directory = { attr: win.document.documentElement.getAttribute("data-zenius-watching") === uid, strip: win.document.getElementById("zenius-agents-strip").getAttribute("watching") };
      res.directoryBack = { stopped: ctrlTab() };
      await S.until(() => g.watching === null && atUser(), 5000);
      res.directoryBack.atUser = atUser();
      g.closeDirectory();
      // The chip shows where the strip can't be read: a collapsed sidebar.
      Services.prefs.setBoolPref("zen.view.sidebar-expanded", false);
      await S.until(() => win.document.documentElement.getAttribute("zen-sidebar-expanded") !== "true", 5000);
      // The strip and the chip name a chat's task by the chat. The longest
      // name one can have is a Rename, which keeps 80 characters.
      AS.renameTask(conv, "Compare the prices of round-trip flights from Denver to Tokyo in late March across every airline and booking site, including fees for seats and bags");
      res.nameLength = Array.from(rec.displayName).length;
      doc.getElementById("watch").click();
      await S.until(() => g.watching === uid, 10000);
      await S.sleep(400);
      res.watching = look();
      res.cardBack = { stopped: ctrlTab() };
      await S.until(() => g.watching === null && atUser(), 5000);
      res.cardBack.atUser = atUser();
      // Take over watches too: the user's own click at the page's top
      // center goes to the page, not to the chip.
      await g.takeOver(uid);
      await S.until(() => AS.isHeld(conv) === "takeover" && g.watching === uid, 10000);
      await S.sleep(400);
      res.takeover = look();
      const a = win.gBrowser.selectedBrowser.getBoundingClientRect();
      const hits = [];
      const onDown = e => hits.push(e.originalTarget?.localName ?? null);
      win.addEventListener("mousedown", onDown, true);
      try {
        const x = a.left + a.width / 2;
        const y = a.top + 20;
        for (const type of ["mousedown", "mouseup"]) {
          win.synthesizeMouseEvent(type, x, y, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: 1 }, { isDOMEventSynthesized: false });
        }
        await S.sleep(300);
      } finally {
        win.removeEventListener("mousedown", onDown, true);
      }
      res.click = { hits, watching: g.watching === uid };
      // zenius's Resume agent, on its control card (armed 400 ms after it shows).
      const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
      const card = await S.until(() => [...win.gBrowser.tabs].map(tab => N.noticeElement(tab, "zenius-control")).find(Boolean), 5000);
      await S.sleep(600);
      [...card.querySelectorAll("button")].find(b => b.textContent === "Resume agent").click();
      await S.until(() => !AS.isHeld(conv), 10000);
    } finally {
      Services.prefs.setBoolPref("zen.view.sidebar-expanded", true);
      AS.renameTask(conv, "");
      AS.cancel(conv);
      await S.until(() => !conv.busy, 10000).catch(() => {});
      if (g.watching) await g.stopWatching();
      if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
      if (userTab0.isConnected) win.gBrowser.selectedTab = userTab0;
      g.closeDirectory();
      g.setMode("chat");
    }
    return res;
  `);
  if (out.space) {
    await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
  }
  assert.deepEqual(out.directory, { attr: true, strip: "true" }, "the directory's tab is zenius's watch");
  assert.deepEqual(out.directoryBack, { stopped: true, atUser: true }, "Ctrl+Tab back from the directory's watch");
  assert.deepEqual(out.cardBack, { stopped: true, atUser: true }, "Ctrl+Tab back from the card's watch");
  assert.equal(out.nameLength, 80);
  // The key as the platform shows it (watch.sys.mjs's BACK_KEY).
  const backKey = process.platform === "darwin" ? "⌃Tab" : "Ctrl+Tab";
  const chip = { shown: true, topCenter: ["page", "page", "page"], onName: "page", onKey: "page", capped: true, corner: true, cut: true, key: backKey, buttons: 0 };
  assert.deepEqual(out.watching, chip, "while watching");
  assert.deepEqual(out.takeover, chip, "after Take over");
  assert.deepEqual(out.click, { hits: ["browser"], watching: true }, "the user's click at the page's top center went to the page, and the watch went on");
});
