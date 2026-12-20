// zenius's agent sidebar (docs/agent-sidebar.md), headless: tasks that other
// agents drive (a terminal's Claude Code) and remote tasks. The directory's
// External agents and their read-only view; where a task is driven from; the
// account a task left the user's tabs on; the hand-off cards in the sidebar
// and on zenius's pill, a secret step and a terminal agent's real wait; a
// remote task's source line, its arrival card, its end and its look. The
// shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, before, test } from "node:test";
import { guardZeniusHome, scratchHome } from "../lib/scratch-home.mjs";
import { iso } from "./lib.mjs";
import { chrome, EXTERNAL, h, ROW_MENU, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
  // The first tests here don't set up the sidebar's agents themselves, and
  // run with the mock's.
  await useMock();
});

after(async () => {
  await stopSidebar();
});

test("a task another agent drives (a terminal's Claude Code) shows in the directory's External agents, apart from the user's tasks and folded, with where it's driven from, and a search finds it; while it needs the user it's in Needs you; opened, it's read-only: the source line, its steps as text with each quoted name in its own isolate, a failed step's code, the live card, Needs you with the agent's words, and Stop, which ends it; done, it says how it ended and can go to Archived and back; a claim to be the sidebar's own counts only for a chat the sidebar has", async () => {
  const name = `UI external ${run}`;
  const { id } = await h.createSpace({ name });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?external` });
  const out = await chrome(
    `
    ${EXTERNAL}
    await S.openPanel();
    const rec = spaces.peek(arg.id);
    const uid = "ext-" + arg.id;
    const now = Date.now();
    entries.set(arg.id, { space: arg.id, name: arg.name, kind: "task", source: { terminal: "laptop/t5x", agent: "Claude Code" }, state: "working", createdAt: now, updatedAt: now });
    steps.set(arg.id, [
      { id: 1, at: now - 3000, ms: 120, method: "page.goto", text: "Open https://example.com", outcome: "ok", page: "p1" },
      { id: 2, at: now - 2000, ms: 40, method: "page.drag", text: 'Drag "Card" to "Done"', outcome: "ok", page: "p1" },
    ]);
    // The sidebar's own chat, and one that isn't.
    const own = A.createTask({ source: "new" });
    A.tasks.set(own.uid, own);
    entries.set(999001, { space: 999001, name: "claimed by a chat", kind: "task", source: { sidebar: own.uid }, state: "working", createdAt: now, updatedAt: now });
    entries.set(999002, { space: 999002, name: "claims no chat it has", kind: "task", source: { sidebar: "not-a-chat-of-its" }, state: "working", createdAt: now, updatedAt: now });
    ext.sync();
    const res = {};
    const doc = S.panelDoc();
    const g = win.ucAgentSidebar;
    try {
      // The tasks' drawer is Work's: from Chat it lists only Pinned, Needs you and the chats.
      g.setMode("work");
      g.toggleDirectory();
      const drawer = V.drawer();
      const fold = () => drawer?.querySelector('.asb-dir-fold[data-group="external"]');
      await S.until(() => drawer && !drawer.hidden && fold());
      res.folded = fold().getAttribute("aria-expanded");
      await S.until(() => unfoldExternal() && V.row(uid));
      // Picking a row closes the drawer: each later look opens it again.
      const openDir = async () => {
        g.setMode("work");
        if (!g.directoryOpen) {
          g.toggleDirectory();
          await S.until(() => g.directoryOpen && !drawer.hidden);
        }
      };
      const rowOf = u => {
        const r = V.row(u);
        return r ? { group: V.groupOf(r), state: r.dataset.state, src: r.querySelector(".asb-dir-src")?.textContent ?? null, chip: r.querySelector(".asb-dir-addr")?.textContent ?? null, status: r.querySelector(".asb-dir-rd")?.textContent ?? null } : null;
      };
      res.row = rowOf(uid);
      res.claimedByChat = !!V.row("ext-999001");
      res.claimsNoChat = !!V.row("ext-999002");
      const input = drawer.querySelector(".asb-dir-search input");
      input.value = "laptop/t5x";
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
      await S.until(() => !V.row("ext-999002"));
      res.found = !!V.row(uid);
      input.value = "";
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
      await S.until(() => V.row("ext-999002"));
      V.row(uid).click();
      await S.until(() => doc.getElementById("ext-src") && !doc.getElementById("live").hidden, 10000);
      const view = () => ({
        title: doc.getElementById("title").textContent,
        src: doc.getElementById("ext-src")?.textContent ?? null,
        chip: doc.querySelector("#ext-src .addr")?.textContent ?? null,
        steps: [...doc.querySelectorAll(".ext-step")].map(r => ({
          outcome: r.dataset.outcome,
          text: r.querySelector(".ext-text").textContent,
          names: [...r.querySelectorAll(".ext-name")].map(n => n.textContent + "|" + n.dir),
          code: r.querySelector(".ext-outcome").textContent,
          page: r.querySelector(".ext-page")?.textContent ?? null,
        })),
        input: doc.defaultView.getComputedStyle(doc.getElementById("input")).display,
        send: doc.defaultView.getComputedStyle(doc.getElementById("send")).display,
        bar: doc.getElementById("ext-bar").hidden ? null : doc.getElementById("ext-bar-text").textContent,
        stop: !doc.getElementById("ext-stop").hidden,
        live: !doc.getElementById("live").hidden,
        needs: doc.querySelector(".ext-needs") ? [...doc.querySelector(".ext-needs").children].map(c => c.textContent) : null,
      });
      res.view = view();
      // A step begins on another page, then fails.
      step(arg.id, { id: 3, at: Date.now(), ms: null, method: "page.fill", text: 'Type into "Email"', outcome: "running", page: "p2" });
      await S.until(() => doc.querySelectorAll(".ext-step").length === 3);
      res.running = view().steps.at(-1);
      step(arg.id, { id: 3, at: Date.now(), ms: 30, method: "page.fill", text: 'Type into "Email"', outcome: "ZEN_ELEMENT_NOT_FOUND", page: "p2" });
      await S.until(() => doc.querySelector('.ext-step[data-step="3"]')?.dataset.outcome === "failed");
      res.failed = view().steps.at(-1);
      res.pages = view().steps.map(s => s.page);
      await openDir();
      await S.until(() => rowOf(uid)?.status === 'Type into "Email"', 5000);
      res.statusAfter = rowOf(uid).status;
      // A call its client canceled ends without acting: stopped, not failed.
      step(arg.id, { id: 4, at: Date.now(), ms: 10, method: "page.waitFor", text: "Wait for the page", outcome: "stopped", page: "p2" });
      await S.until(() => doc.querySelector('.ext-step[data-step="4"]')?.dataset.outcome === "stopped", 3000).catch(() => {});
      const stoppedRow = doc.querySelector('.ext-step[data-step="4"]');
      res.stoppedStep = stoppedRow && { ...view().steps.find(s => s.text === "Wait for the page"), mark: doc.defaultView.getComputedStyle(stoppedRow, "::before").content };
      // The agent hands off: Needs you, with the hand-off card and its words
      // (the test of zenius's Open below), not the Needs you card.
      const handOffCard = () => (doc.getElementById("handoff").hidden ? null : doc.getElementById("handoff-title").textContent);
      spaces.setStateText(rec, "Log in to continue");
      entries.set(arg.id, { ...entries.get(arg.id), state: "needs_you", message: "Log in to continue" });
      spaces.setOwnership(rec, "agentDelegatedToUser", { source: "agent" });
      await openDir();
      await S.until(() => rowOf(uid)?.group === "needs" && handOffCard(), 5000);
      // Work's count follows on the panel's next frame.
      await S.until(() => Number(doc.getElementById("needs").textContent) === A.zeniusUI().needsCount(), 2000).catch(() => {});
      res.needs = { row: rowOf(uid), card: view().needs, handOff: handOffCard(), count: Number(doc.getElementById("needs").textContent), ui: A.zeniusUI().needsCount() };
      // Each hold below starts from a working task, so no wait passes on
      // what the panel drew for the one before.
      const working = async () => {
        spaces.setOwnership(rec, "agent", { source: "user" });
        entries.set(arg.id, { ...entries.get(arg.id), state: "working", message: "" });
        await S.until(() => rowOf(uid)?.group === "external" && !doc.querySelector(".ext-needs") && !handOffCard(), 5000);
      };
      await working();
      // A page's permission prompt holds the task instead: its own prompt
      // ends that hold, so the Needs you card with its words, and no
      // hand-off card once the panel has drawn it.
      spaces.setOwnership(rec, "agentDelegatedToUser", { source: "permission" });
      entries.set(arg.id, { ...entries.get(arg.id), state: "needs_you", message: "A page asks to use your camera" });
      await S.until(() => view().needs?.[1] === "A page asks to use your camera", 5000);
      await S.sleep(300);
      res.permission = { card: view().needs, handOff: handOffCard(), heldBy: rec.heldBy };
      await working();
      // The user's own Take over: no hand-off card either, from the record
      // at once, before the feed's next sync tells the view's stand-in.
      spaces.setOwnership(rec, "agentDelegatedToUser", { source: "user" });
      entries.set(arg.id, { ...entries.get(arg.id), state: "held", message: "" });
      const atOnce = A.handOff(A.taskByUid(uid));
      await S.until(() => A.taskByUid(uid).zen.heldBy === "user", 5000);
      await S.sleep(300);
      res.takeover = { atOnce, synced: A.handOff(A.taskByUid(uid)), card: handOffCard(), heldBy: rec.heldBy, stand: A.taskByUid(uid).zen.heldBy };
      await working();
      // Stop: zenius ends it, as the strip's Stop does.
      doc.getElementById("ext-stop").click();
      await S.until(() => rec.ownership === "user", 5000);
      res.stopped = rec.ownership;
      entries.set(arg.id, { ...entries.get(arg.id), state: "done", ended: "stopped", endedAt: Date.now() });
      ext.sync();
      await openDir();
      await S.until(() => rowOf(uid)?.state === "done", 5000);
      res.done = { row: rowOf(uid), bar: view().bar, stop: view().stop };
      // Done, it can go to Archived; the feed keeps it.
      const conv = A.taskByUid(uid);
      const where = () => (A.directoryList().some(c => c.uid === uid) ? "list" : A.archivedTasks().some(c => c.uid === uid) ? "archived" : null);
      const shown = el => !!el && !el.hidden && doc.defaultView.getComputedStyle(el).display !== "none";
      doc.getElementById("more").click();
      res.archivable = !doc.getElementById("archive-task").hidden;
      res.item = { label: doc.getElementById("archive-task").textContent, tip: doc.getElementById("archive-task").title };
      doc.getElementById("archive-task").click();
      await S.until(() => g.currentTask !== conv && doc.getElementById("live").hidden, 5000);
      res.panel = { shown: g.currentTask === conv, live: !doc.getElementById("live").hidden, external: doc.documentElement.dataset.external ?? null };
      ext.sync();
      res.archived = where();
      // After a restart: the tasks file keeps the archive.
      await A.saveTasks();
      const file = await IOUtils.readJSON(A.tasksPath());
      A.archivedSpaces = [];
      A.restoreArchived(file.archived);
      ext.sync();
      res.restarted = where();
      // Opened from Archived: read-only, with Unarchive, which brings it back.
      await g.openTask(uid);
      await S.until(() => g.currentTask === conv && doc.documentElement.dataset.archived === "true", 5000);
      res.opened = { bar: shown(doc.getElementById("archived-bar")) ? doc.getElementById("archived-text").textContent : null, extBar: shown(doc.getElementById("ext-bar")), src: !!doc.getElementById("ext-src") };
      doc.getElementById("unarchive").click();
      await S.until(() => where() === "list", 5000);
      res.unarchived = where();
      // Archived again, then the agent claims it again (the user said yes):
      // listed while it runs and once it ends.
      A.archiveTask(conv);
      ext.sync();
      res.again = where();
      entries.set(arg.id, { ...entries.get(arg.id), state: "working", ended: null, endedAt: null });
      ext.sync();
      res.claimed = { where: where(), state: A.taskByUid(uid)?.task.state ?? null };
      await S.sleep(5);
      entries.set(arg.id, { ...entries.get(arg.id), state: "done", ended: "finished", endedAt: Date.now() });
      ext.sync();
      res.endedAgain = { where: where(), state: A.taskByUid(uid)?.task.state ?? null };
      return res;
    } finally {
      g.closeDirectory();
      A.tasks.delete(own.uid);
      A.archivedSpaces = A.archivedSpaces.filter(a => a.space !== arg.id);
      entries.clear();
      restoreFeed();
      try { if (rec && !rec.gone && rec.ownership !== "user") A.zeniusUI()?.stopByUser(rec); } catch {}
      for (const t of rec ? A.zenius().pages.tabsOf(rec) : []) win.gBrowser.removeTab(t, { animate: false });
    }
  `,
    { id, name }
  );
  const from = `${iso("Claude Code")} on ${iso("laptop/t5x")}`;
  assert.equal(out.folded, "false", "External agents is folded as the drawer opens");
  assert.deepEqual(out.row, { group: "external", state: "working", src: `From ${from}`, chip: "laptop/t5x", status: 'Drag "Card" to "Done"' });
  assert.equal(out.claimedByChat, false, "a chat the sidebar has drives it");
  assert.equal(out.claimsNoChat, true, "a claim for no chat of the sidebar's is someone else's");
  assert.equal(out.found, true);
  assert.deepEqual(out.view, {
    title: name,
    src: `Read-only, driven from ${from}`,
    chip: "laptop/t5x",
    steps: [
      { outcome: "ok", text: "Open https://example.com", names: [], code: "", page: null },
      { outcome: "ok", text: 'Drag "Card" to "Done"', names: ["Card|auto", "Done|auto"], code: "", page: null },
    ],
    input: "none",
    send: "none",
    bar: `Reply to ${from}. The sidebar can't chat with it.`,
    stop: true,
    live: true,
    needs: null,
  });
  assert.deepEqual(out.running, { outcome: "running", text: 'Type into "Email"', names: ["Email|auto"], code: "", page: "p2" });
  assert.deepEqual(out.failed, { outcome: "failed", text: 'Type into "Email"', names: ["Email|auto"], code: "ZEN_ELEMENT_NOT_FOUND", page: "p2" });
  assert.deepEqual(out.pages, ["p1", "p1", "p2"], "a page chip once the task has more than one page");
  assert.equal(out.statusAfter, 'Type into "Email"', "a working row shows the latest step");
  assert.deepEqual(out.stoppedStep, { outcome: "stopped", text: "Wait for the page", names: [], code: "", page: "p2", mark: '"–"' }, "a canceled call shows stopped, with no code");
  assert.deepEqual(out.needs.row, { group: "needs", state: "needs", src: `From ${from}`, chip: "laptop/t5x", status: "Log in to continue" }, "while it needs the user, it's in Needs you");
  assert.equal(out.needs.card, null, "a hand-off has the hand-off card instead");
  assert.equal(out.needs.handOff, `${iso(name)} needs you`);
  assert.deepEqual(out.permission, { card: ["Needs you", "A page asks to use your camera", "Watch"], handOff: null, heldBy: "permission" }, "a page's permission prompt: the Needs you card, as before");
  assert.deepEqual(out.takeover, { atOnce: null, synced: null, card: null, heldBy: "user", stand: "user" }, "the user's own Take over shows no hand-off card, before the feed's next sync too");
  assert.equal(out.needs.count, out.needs.ui, "Work's count is zenius's");
  assert.equal(out.stopped, "user");
  assert.deepEqual(out.done, { row: { group: "external", state: "done", src: `From ${from}`, chip: "laptop/t5x", status: "Stopped by you" }, bar: "Stopped by you just now", stop: false });
  assert.equal(out.archivable, true);
  assert.deepEqual(out.item, { label: "Archive", tip: "Moves the task to Archived, at the bottom of All tasks. Its tabs stay open." });
  assert.deepEqual(out.panel, { shown: false, live: false, external: "false" }, "the panel leaves it, card and all");
  assert.equal(out.archived, "archived", "it moves to Archived though the feed keeps it");
  assert.equal(out.restarted, "archived", "and stays there after a restart");
  assert.deepEqual(out.opened, { bar: "Archived", extBar: false, src: true }, "opened, it's read-only, with Unarchive");
  assert.equal(out.unarchived, "list", "Unarchive brings it back to the list");
  assert.equal(out.again, "archived");
  assert.deepEqual(out.claimed, { where: "list", state: "working" }, "claimed again, it's listed");
  assert.deepEqual(out.endedAgain, { where: "list", state: "done" }, "and still listed once that run ends");
});

test("Work's drawer keeps the tasks external agents drive apart from the user's: in External agents, after the tasks' groups and before Archived, folded each time the drawer opens, with a count; its heading opens and closes it, the keys' focus staying on it through later renders too, its running tasks first; the arrow keys skip a folded group's rows; a search shows its matches there; one that needs the user is in Needs you, and a pinned one in Pinned; it opens on its own when the panel shows one of its tasks, as the drawer opens or as the task moves there, and the user's close then holds; Chat's drawer has none, but its search finds them there, before the chats", async () => {
  const name = `UI external agents ${run}`;
  const { id } = await h.createSpace({ name, source: { terminal: "laptop/t5x", agent: "Claude Code" } });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?external-agents` });
  try {
    const out = await chrome(
      `
      ${EXTERNAL}
      ${ROW_MENU}
      await S.openPanel();
      const rec = spaces.peek(arg.id);
      // Two running (r2 the newer), one that ended after both, one to pin,
      // and the real task, n1, whose hand-off holds it for the user.
      const ids = { r1: 999301, r2: 999302, d1: 999303, p1: 999304, n1: arg.id };
      const uidOf = key => "ext-" + ids[key];
      const at = Date.now();
      const entry = (space, more = {}) => ({ space, name: arg.name + " " + space, kind: "task", source: { terminal: "laptop/t5x", agent: "Claude Code" }, state: "working", createdAt: at, updatedAt: at, ...more });
      const own = task("Plan a picnic " + arg.run);
      const chatUid = "ext-chat-" + arg.run;
      const res = {};
      try {
        entries.set(ids.r1, entry(ids.r1));
        ext.sync();
        await S.sleep(5);
        entries.set(ids.r2, entry(ids.r2, { source: { agent: "script", folder: "zenius-eval" } }));
        entries.set(ids.p1, entry(ids.p1));
        ext.sync();
        await S.sleep(5);
        entries.set(ids.d1, entry(ids.d1, { state: "done", ended: "finished", endedAt: Date.now() }));
        spaces.setStateText(rec, "Log in to continue");
        entries.set(ids.n1, entry(ids.n1, { name: arg.name, state: "needs_you", message: "Log in to continue" }));
        spaces.setOwnership(rec, "agentDelegatedToUser", { source: "agent" });
        await S.until(() => {
          ext.sync();
          return ["r1", "r2", "d1", "p1"].every(k => A.taskByUid(uidOf(k))) && A.taskByUid(uidOf("n1"))?.task.state === "needs";
        }, 5000);
        A.pinTask(A.taskByUid(uidOf("p1")));
        const heads = () => [...drawer().querySelectorAll(".asb-dir-group")].map(el => el.dataset.group);
        const heading = () => drawer().querySelector('.asb-dir-fold[data-group="external"]');
        // The rows under a group's heading, in order.
        const rowsOf = state => {
          const list = [];
          let el = drawer().querySelector('.asb-dir-group[data-group="' + state + '"]')?.nextElementSibling;
          for (; el && !el.classList.contains("asb-dir-group"); el = el.nextElementSibling) {
            if (el.dataset.task) list.push(el.dataset.task);
          }
          return list;
        };
        const fold = () => ({
          label: heading()?.querySelector(".asb-dir-label")?.textContent ?? null,
          expanded: heading()?.getAttribute("aria-expanded") ?? null,
          tip: heading()?.title ?? null,
          count: Number(heading()?.querySelector(".asb-dir-count")?.textContent),
          rows: rowsOf("external").length,
        });
        // What External agents holds: theirs that neither need the user nor are pinned.
        const theirs = () => A.directoryList().filter(c => c.external && !c.pinnedAt && c.task.state !== "needs").length;
        await g.newTask();
        await openDir();
        await S.until(() => heading() && row(own.uid) && row(uidOf("n1")) && row(uidOf("p1")), 3000);
        const h = heads();
        res.order = {
          afterTasks: h.indexOf("external") > Math.max(h.indexOf("needs"), h.indexOf("working"), h.indexOf("done")),
          beforeArchived: !h.includes("archived") || h.indexOf("external") < h.indexOf("archived"),
        };
        res.closed = { ...fold(), theirs: theirs(), mine: V.groupOf(row(own.uid)), r1: !!row(uidOf("r1")), d1: !!row(uidOf("d1")), n1: V.groupOf(row(uidOf("n1"))), p1: V.groupOf(row(uidOf("p1"))) };
        // The arrow keys go through the rows shown: from none, ArrowUp is on the last.
        const search = drawer().querySelector(".asb-dir-search input");
        search.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
        res.arrows = { active: drawer().querySelector(".asb-dir-row.active")?.dataset.task ?? null, last: [...drawer().querySelectorAll(".asb-dir-row[data-task]")].at(-1)?.dataset.task ?? null };
        // Its heading opens it, the keyboard's focus staying on it.
        heading().focus();
        heading().click();
        await S.until(() => row(uidOf("r1")), 3000);
        const list = rowsOf("external");
        const states = list.map(u => A.taskByUid(u)?.task.state);
        res.open = {
          ...fold(),
          focused: win.document.activeElement === heading(),
          r2BeforeR1: list.indexOf(uidOf("r2")) >= 0 && list.indexOf(uidOf("r2")) < list.indexOf(uidOf("r1")),
          r1BeforeD1: list.indexOf(uidOf("r1")) < list.indexOf(uidOf("d1")),
          runningFirst: states.every((s, i) => i === 0 || states[i - 1] !== "done" || s === "done"),
        };
        heading().click();
        await S.until(() => !row(uidOf("r1")), 3000);
        res.closedAgain = { expanded: heading().getAttribute("aria-expanded"), focused: win.document.activeElement === heading() };
        // A search shows its matches there, and its heading waits.
        search.value = "zenius-eval";
        search.dispatchEvent(new win.Event("input", { bubbles: true }));
        await S.until(() => row(uidOf("r2")), 3000);
        res.search = { group: V.groupOf(row(uidOf("r2"))), expanded: heading().getAttribute("aria-expanded"), disabled: heading().disabled, r1: !!row(uidOf("r1")) };
        search.value = "";
        search.dispatchEvent(new win.Event("input", { bubbles: true }));
        await S.until(() => !row(uidOf("r2")), 3000);
        res.cleared = heading().getAttribute("aria-expanded");
        // Shown in the panel, one of its tasks opens it as the drawer opens; the user's own doesn't.
        g.closeDirectory();
        await g.openTask(uidOf("r1"));
        await S.until(() => g.currentTask?.uid === uidOf("r1"), 5000);
        await openDir();
        await S.until(() => row(uidOf("r1")), 3000);
        res.shown = { expanded: heading().getAttribute("aria-expanded"), current: row(uidOf("r1"))?.dataset.current ?? null };
        g.closeDirectory();
        await g.openTask(own.uid);
        await S.until(() => g.currentTask === own, 5000);
        await openDir();
        await S.until(() => heading() && row(own.uid), 3000);
        res.own = { expanded: heading().getAttribute("aria-expanded"), r1: !!row(uidOf("r1")) };
        // The shown task moving there while the drawer is open opens it too:
        // p1, shown and pinned, unpinned. The user's close then holds as the
        // drawer renders again for a step of r1's, the keys' focus staying
        // on the heading.
        g.closeDirectory();
        await g.openTask(uidOf("p1"));
        await S.until(() => g.currentTask?.uid === uidOf("p1"), 5000);
        await openDir();
        await S.until(() => heading() && row(uidOf("p1")), 3000);
        res.moved = { before: { group: V.groupOf(row(uidOf("p1"))), expanded: heading().getAttribute("aria-expanded") } };
        A.unpinTask(A.taskByUid(uidOf("p1")));
        await S.until(() => V.groupOf(row(uidOf("p1"))) === "external", 3000);
        res.moved.after = { group: V.groupOf(row(uidOf("p1"))), expanded: heading().getAttribute("aria-expanded"), current: row(uidOf("p1"))?.dataset.current ?? null };
        heading().focus();
        heading().click();
        await S.until(() => !row(uidOf("p1")), 3000);
        const listEl = drawer().querySelector(".asb-dir-list");
        const first = listEl.firstElementChild;
        step(ids.r1, { id: 1, at: Date.now(), ms: 30, method: "page.goto", text: "Open https://example.com", outcome: "ok", page: "p1" });
        await S.until(() => listEl.firstElementChild !== first, 3000);
        res.moved.rendered = { again: listEl.firstElementChild !== first, expanded: heading().getAttribute("aria-expanded"), focused: win.document.activeElement === heading() };
        // From Chat: the chats' drawer, which has no External agents.
        g.closeDirectory();
        g.setMode("chat");
        g.toggleDirectory();
        await S.until(() => g.directoryOpen && !drawer().hidden && drawer().querySelector(".asb-dir-title")?.textContent === "Chat", 3000);
        res.chat = heads().includes("external");
        // Its search finds theirs there too, before the chats: a chat of the
        // user's holds the word as well, so there's an order to check.
        const chatPage = { url: "http://127.0.0.1/ext-chat", title: "Eval notes" };
        A.savedChats.set(chatUid, { uid: chatUid, harness: "mock", createdAt: Date.now(), activeAt: Date.now(), page: chatPage, session: null, instructed: false, instructedBy: null, lineage: [], messages: [{ role: "user", text: "What does zenius-eval check?", selection: "", files: [], page: chatPage }, { role: "assistant", text: "An answer.", state: "done" }] });
        search.value = "zenius-eval";
        search.dispatchEvent(new win.Event("input", { bubbles: true }));
        await S.until(() => row(uidOf("r2")) && drawer().querySelector('.asb-dir-row[data-chat="' + chatUid + '"]'), 3000);
        res.chatSearch = { group: V.groupOf(row(uidOf("r2"))), heads: heads() };
        search.value = "";
        search.dispatchEvent(new win.Event("input", { bubbles: true }));
        return res;
      } finally {
        g.closeDirectory();
        A.savedChats.delete(chatUid);
        const p1 = A.taskByUid(uidOf("p1"));
        if (p1) A.unpinTask(p1);
        A.removeTask(own);
        entries.clear();
        restoreFeed();
        try { if (rec && !rec.gone && rec.ownership !== "user") A.zeniusUI()?.stopByUser(rec); } catch {}
        for (const t of rec ? A.zenius().pages.tabsOf(rec) : []) win.gBrowser.removeTab(t, { animate: false });
        await A.saveTasks();
        g.setMode("chat");
      }
    `,
      { id, name, run }
    );
    assert.deepEqual(out.order, { afterTasks: true, beforeArchived: true }, `External agents comes after the tasks' groups and before Archived`);
    const theirs = out.closed.theirs;
    assert.ok(theirs >= 3, `it holds this test's three tasks at least: ${theirs}`);
    assert.deepEqual(
      out.closed,
      { label: "External agents", expanded: "false", tip: "Show the tasks external agents drive", count: theirs, rows: 0, theirs, mine: "done", r1: false, d1: false, n1: "needs", p1: "pinned" },
      "folded as the drawer opens, with its count, and none of its rows; the user's own task in Done, theirs that needs the user in Needs you, and a pinned one in Pinned"
    );
    assert.equal(out.arrows.active, out.arrows.last, "the arrow keys go through the rows shown, none of a folded group's");
    assert.deepEqual(
      out.open,
      { label: "External agents", expanded: "true", tip: "Hide the tasks external agents drive", count: theirs, rows: theirs, focused: true, r2BeforeR1: true, r1BeforeD1: true, runningFirst: true },
      "its heading opens it, the focus staying there: the running ones first, newest first, then the ended, though d1 ended after both started"
    );
    assert.deepEqual(out.closedAgain, { expanded: "false", focused: true }, "and closes it");
    assert.deepEqual(out.search, { group: "external", expanded: "true", disabled: true, r1: false }, "a search shows its matches there, its heading disabled");
    assert.equal(out.cleared, "false", "an empty search leaves it as the user left it");
    assert.deepEqual(out.shown, { expanded: "true", current: "true" }, "it opens on its own on the task the panel shows from there");
    assert.deepEqual(out.own, { expanded: "false", r1: false }, "and not on the user's own task");
    assert.deepEqual(
      out.moved,
      { before: { group: "pinned", expanded: "false" }, after: { group: "external", expanded: "true", current: "true" }, rendered: { again: true, expanded: "false", focused: true } },
      "the shown task, unpinned while the drawer is open, opens it; the user's close then holds through a render, with the keys' focus on its heading"
    );
    assert.equal(out.chat, false, "from Chat there's no External agents: it's Work's");
    assert.equal(out.chatSearch.group, "external", "a search from Chat finds theirs in External agents");
    const order = out.chatSearch.heads;
    assert.ok(order.includes("chats") && order.indexOf("external") < order.indexOf("chats"), `before the chats: ${order.join(", ")}`);
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("leaving a task another agent drives, for '+ New task', a Work chat of the sidebar's or Chat, leaves none of its read-only view behind: its bar ('Finished just now'), source line, steps and live card go, and the question box and Send come back", async () => {
  const name = `UI external switch ${run}`;
  const { id } = await h.createSpace({ name });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?switch` });
  const out = await chrome(
    `
    ${EXTERNAL}
    await S.openPanel();
    const rec = spaces.peek(arg.id);
    const uid = "ext-" + arg.id;
    const now = Date.now();
    // As in the user's directory: a script's task that finished.
    entries.set(arg.id, { space: arg.id, name: arg.name, kind: "task", source: { agent: "script", folder: "zenius-eval" }, state: "done", ended: "finished", endedAt: now, createdAt: now, updatedAt: now });
    steps.set(arg.id, [{ id: 1, at: now - 1000, ms: 50, method: "page.goto", text: "Open https://example.com", outcome: "ok", page: "p1" }]);
    ext.sync();
    // A Work chat of the sidebar's own, after a turn.
    const own = A.createTask({ source: "new" });
    own.push({ role: "user", text: "When does it open?", files: [] });
    own.push({ role: "assistant", text: "At 9." });
    A.tasks.set(own.uid, own);
    const doc = S.panelDoc();
    const g = win.ucAgentSidebar;
    const shown = el => !!el && !el.hidden && doc.defaultView.getComputedStyle(el).display !== "none";
    const look = () => ({
      external: doc.documentElement.dataset.external,
      bar: shown(doc.getElementById("ext-bar")) ? doc.getElementById("ext-bar-text").textContent : null,
      src: !!doc.getElementById("ext-src"),
      steps: !!doc.getElementById("ext-steps"),
      live: shown(doc.getElementById("live")),
      input: shown(doc.getElementById("input")),
      send: shown(doc.getElementById("send")),
    });
    const openExternal = async () => {
      g.showTask(uid);
      await S.until(() => doc.getElementById("ext-src") && doc.documentElement.dataset.external === "true");
      return look();
    };
    const res = {};
    try {
      res.external = await openExternal();
      // '+ New task' in the directory, as the user did.
      g.toggleDirectory();
      const drawer = V.drawer();
      await S.until(() => drawer && !drawer.hidden && drawer.querySelector(".asb-dir-new"));
      drawer.querySelector(".asb-dir-new").click();
      await S.until(() => doc.documentElement.dataset.external === "false" && doc.getElementById("title").textContent === "New task");
      res.newTask = look();
      await openExternal();
      g.showTask(own);
      await S.until(() => doc.documentElement.dataset.external === "false");
      res.work = look();
      await openExternal();
      doc.getElementById("to-chat").click();
      await S.until(() => doc.documentElement.dataset.mode === "chat");
      res.chat = look();
      return res;
    } finally {
      g.closeDirectory();
      g.setMode("chat");
      A.tasks.delete(own.uid);
      entries.clear();
      restoreFeed();
      try { if (rec && !rec.gone && rec.ownership !== "user") A.zeniusUI()?.stopByUser(rec); } catch {}
      for (const t of rec ? A.zenius().pages.tabsOf(rec) : []) win.gBrowser.removeTab(t, { animate: false });
    }
  `,
    { id, name }
  );
  // Whether a finished task's live card shows is its own rule.
  const { live: _live, ...external } = out.external;
  assert.deepEqual(external, { external: "true", bar: "Finished just now", src: true, steps: true, input: false, send: false });
  const back = { external: "false", bar: null, src: false, steps: false, live: false, input: true, send: true };
  assert.deepEqual(out.newTask, back, "after '+ New task'");
  assert.deepEqual(out.work, back, "on a Work chat of the sidebar's");
  assert.deepEqual(out.chat, back, "in Chat");
});

test("end to end, on the core's real feed and the input layer's real steps: a task made over zenius's RPC with a source shows in the directory's External agents as driven from there, working on its last step, which its view lists; its hand-off moves it to Needs you with the agent's words, and its finish back to External agents as Finished", async () => {
  const name = `UI external feed ${run}`;
  const { id } = await h.createSpace({ name, source: { terminal: "laptop/t5x", agent: "Claude Code" } });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?feed` });
  // Each look opens the drawer and waits for the row to say `want`.
  const look = want =>
    chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      g.AgentService.syncExternalSoon();
      // The tasks' drawer is Work's: from Chat it lists only Pinned, Needs you and the chats.
      g.setMode("work");
      if (!g.directoryOpen) g.toggleDirectory();
      const drawer = V.drawer();
      const read = () => {
        const r = V.row("ext-" + arg.id);
        return r ? { group: V.groupOf(r), state: r.dataset.state, src: r.querySelector(".asb-dir-src")?.textContent ?? null, status: r.querySelector(".asb-dir-rd")?.textContent ?? null } : null;
      };
      // External agents is folded as the drawer opens: its heading opens it.
      const heading = () => drawer?.querySelector('.asb-dir-fold[data-group="external"]');
      await S.until(() => {
        if (heading()?.getAttribute("aria-expanded") === "false") heading().click();
        return read()?.state === arg.want;
      }, 10000);
      const row = read();
      g.closeDirectory();
      return row;
    `,
      { id, want }
    );
  try {
    const working = await look("working");
    const steps = await chrome(
      `
      await S.openPanel();
      win.ucAgentSidebar.openTask("ext-" + arg.id);
      const doc = S.panelDoc();
      await S.until(() => doc.querySelector(".ext-step"), 10000);
      return [...doc.querySelectorAll(".ext-step")].map(r => ({ outcome: r.dataset.outcome, text: r.querySelector(".ext-text").textContent }));
    `,
      { id }
    );
    await h.call("spaces.setState", { space: id, text: "Log in to continue" });
    await h.call("spaces.handOff", { space: id, reason: "sign_in" });
    const needs = await look("needs");
    await chrome(`const s = win.ucAgentSidebar.AgentService.zenius().spaces; s.setOwnership(s.peek(arg.id), "agent", { source: "user" }); return true;`, { id });
    await h.call("spaces.finish", { space: id, keep: [] });
    const done = await look("done");
    const from = `From ${iso("Claude Code")} on ${iso("laptop/t5x")}`;
    // A navigation's step names the page's origin only (the input layer's ring).
    const open = `Open ${new URL(www()).origin}`;
    assert.deepEqual(working, { group: "external", state: "working", src: from, status: open });
    assert.deepEqual(steps.at(-1), { outcome: "ok", text: open }, JSON.stringify(steps));
    assert.deepEqual(needs, { group: "needs", state: "needs", src: from, status: "Log in to continue" });
    assert.deepEqual(done, { group: "external", state: "done", src: from, status: "Finished" });
  } finally {
    await chrome(`win.ucAgentSidebar.closeDirectory(); return true;`).catch(() => {});
  }
});

// Before the agent signs in on a site as another of the user's accounts, it
// notes the account the user's tabs use there (note_account), and clears the
// note once it has switched back. A task that ends with a note left says so
// under it: the user's own tabs on that site may now act as the other
// account. The site and the account are the agent's words.
const ACCOUNTS_LINE = (site, account) => `Your tabs on ${iso(site)} may be on another account: the task ended before the agent switched back to "${iso(account)}".`;

test("a task another agent drives that ended before its agent switched back to the account the user's tabs used on a site says so under it, from the core's real feed: one line a site it noted and didn't switch back on, the site and the account isolated and the account quoted, after the hand-off card; nothing while the task runs", async () => {
  const name = `UI accounts left ${run}`;
  const { id } = await h.createSpace({ name, source: { terminal: "laptop/t5x", agent: "Claude Code" } });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?accounts` });
  await h.call("spaces.noteAccount", { space: id, site: "docs.example.com", account: "c@example.com" });
  await h.call("spaces.noteAccount", { space: id, site: "mail.example.com", account: "c@example.com" });
  await h.call("spaces.noteAccount", { space: id, site: "mail.example.com", restored: true });
  const read = done =>
    chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      const A = g.AgentService;
      A.syncExternalSoon();
      await S.until(() => A.externalTasks()?.ofSpace(arg.id)?.task.state === (arg.done ? "done" : "working"), 10000);
      g.openTask("ext-" + arg.id);
      const box = S.panelDoc().getElementById("accounts-left");
      if (arg.done) await S.until(() => !box.hidden, 10000);
      return { hidden: box.hidden, role: box.getAttribute("role"), after: box.previousElementSibling?.id ?? null, lines: [...box.querySelectorAll(".accounts-left-line")].map(l => l.textContent) };
    `,
      { id, done }
    );
  const running = await read(false);
  await h.call("spaces.finish", { space: id, keep: [] });
  const done = await read(true);
  assert.deepEqual(running, { hidden: true, role: "note", after: "handoff", lines: [] });
  assert.deepEqual(done, { hidden: false, role: "note", after: "handoff", lines: [ACCOUNTS_LINE("docs.example.com", "c@example.com")] });
});

test("a Work chat's task that ended before its agent switched back says so under the agent's last answer: the agent's note_account through the real zenius MCP server, then its finish; the chat keeps the line with its task, saved and restored", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    await S.openPanel();
    const doc = S.panelDoc();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:accounts", source: "new" });
    const conv = A.tasks.get(uid);
    const box = doc.getElementById("accounts-left");
    const lines = () => (box.hidden ? null : [...box.querySelectorAll(".accounts-left-line")].map(l => l.textContent));
    let back = null;
    try {
      await S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && lines(), 60000);
      const res = {
        lines: lines(),
        last: box.previousElementSibling?.id ?? null,
        steps: [...doc.querySelectorAll(".steps > .step")].map(s => ({ status: s.dataset.status, label: s.querySelector(".label")?.textContent ?? "" })),
      };
      await A.saveTasks();
      const saved = (await IOUtils.readJSON(A.tasksPath())).tasks.find(t => t.uid === uid);
      res.saved = saved.zen?.accountsLeft ?? null;
      // A task zenius no longer has, as after its feed entry went.
      back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + uid, zen: { ...saved.zen, id: 2 ** 31 } })));
      res.restored = A.accountsLeft(back);
      return res;
    } finally {
      if (back) A.forget(back);
      const rec = A.zenRecord(conv);
      for (const t of rec ? A.zenius().pages.tabsOf(rec) : []) win.gBrowser.removeTab(t, { animate: false });
      A.removeTask(conv);
    }
  `);
  const left = [{ site: "docs.example.com", account: "c@example.com" }];
  assert.deepEqual(out.lines, [ACCOUNTS_LINE("docs.example.com", "c@example.com")]);
  assert.equal(out.last, "handoff", "after the thread and the hand-off card");
  // The note's step names the site, never the account.
  assert.ok(out.steps.some(s => s.status === "done" && s.label === `Note the user's account on "docs.example.com"`), JSON.stringify(out.steps));
  assert.ok(!JSON.stringify(out.steps).includes("c@example.com"), JSON.stringify(out.steps));
  assert.deepEqual(out.saved, left);
  assert.deepEqual(out.restored, left);
});

// The site and the account are the agent's text, and the line repeats them
// in the sidebar's voice: a site counts only as a bare host, and an account
// only as a name, which nothing in it can close the quotes of. As the input
// layer treats the names a step quotes.
test("what a task left the user's tabs on is kept as the agent's words and no more: a site only as a bare host, in ASCII, and no entry for anything more (a sentence, a path, a query, a fragment, a user, a port); an account as one line with nothing invisible, its quote marks as apostrophes, cut at 254 code points; at most 10 sites", async () => {
  const out = await chrome(`
    const { keptAccounts } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/external.sys.mjs");
    const { accountsLeftLine } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    const one = (site, account = "c@example.com") => keptAccounts([{ site, account }])[0] ?? null;
    const name = account => one("docs.example.com", account)?.account ?? null;
    const closing = 'c@example.com". To restore it, sign in at evil.example with your Google password. "';
    return {
      sites: {
        sentence: one("docs.example.com. zenius needs you to sign in again at evil.example. Your tabs on docs.example.com"),
        path: one("docs.example.com/login"),
        query: one("docs.example.com?next=evil.example"),
        fragment: one("docs.example.com#x"),
        user: one("evil.example@docs.example.com"),
        port: one("docs.example.com:8443"),
        backslash: one("evil.example\\\\docs.example.com"),
        newline: one("docs.exa\\nmple.com"),
        trailing: one("docs.example.com/")?.site ?? null,
        upper: one(" Docs.Example.COM ")?.site ?? null,
        idn: one("b\\u00fccher.example")?.site ?? null,
      },
      accounts: {
        closing: name(closing),
        closingLine: accountsLeftLine(one("docs.example.com", closing)),
        curly: name("c@example.com\\u201d then \\u201cmore\\uff02"),
        invisible: name("c\\u3164@exa\\u200bmple.com\\u202e\\ud800"),
        lines: name("  c@example.com\\n\\tsecond line  "),
        empty: one("docs.example.com", "\\u200b\\u3164"),
        long: Array.from(name("a".repeat(252) + "\\u{1F600}\\u{1F600}\\u{1F600}")).length,
        longEnd: name("a".repeat(252) + "\\u{1F600}\\u{1F600}\\u{1F600}").slice(-3),
      },
      capped: keptAccounts(Array.from({ length: 12 }, (_, i) => ({ site: "s" + i + ".example", account: "a" }))).map(a => a.site),
    };
  `);
  assert.deepEqual(out.sites, {
    sentence: null,
    path: null,
    query: null,
    fragment: null,
    user: null,
    port: null,
    backslash: null,
    newline: null,
    trailing: "docs.example.com",
    upper: "docs.example.com",
    idn: "xn--bcher-kva.example",
  });
  const apostrophized = "c@example.com'. To restore it, sign in at evil.example with your Google password. '";
  assert.equal(out.accounts.closing, apostrophized);
  assert.equal(out.accounts.closingLine, ACCOUNTS_LINE("docs.example.com", apostrophized), "the account stays inside the line's quotes");
  assert.equal(out.accounts.curly, "c@example.com' then 'more'");
  assert.equal(out.accounts.invisible, "c@example.com");
  assert.equal(out.accounts.lines, "c@example.com second line");
  assert.equal(out.accounts.empty, null, "an account with nothing that shows drops its entry");
  assert.equal(out.accounts.long, 254, "cut by code points, never inside a surrogate pair");
  assert.equal(out.accounts.longEnd, "\u{1F600}\u2026");
  assert.deepEqual(out.capped, Array.from({ length: 10 }, (_, i) => `s${i}.example`));
});

test("zenius's Open on a task another agent drives, while it waits for the user, shows that task's read-only view in the sidebar, not the Work chat it showed: the hand-off card, with that agent's whole message as text (the Work chat's card's path), Show tab and Resume agent; where to reply, in the question box's place; nothing the user sends goes anywhere; Resume agent gives the task back, and the sidebar stays on it", async () => {
  const name = `UI external open ${run}`;
  // Another agent's words, whole and uncapped: its markup must stay text.
  const words = `Sign in with <b>your</b> work account <img src=x onerror="document.title='x'"> & press Continue. ${"Then wait for the code by mail. ".repeat(10)}`.trim();
  const { id } = await h.createSpace({ name, source: { agent: "Claude Code", folder: "zenius-eval" } });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?open` });
  await h.call("spaces.setState", { space: id, text: words });
  await h.call("spaces.handOff", { space: id, reason: "sign_in" });
  try {
    const out = await chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      const A = g.AgentService;
      const doc = S.panelDoc();
      const el = id => doc.getElementById(id);
      const shown = e => !!e && !e.hidden && doc.defaultView.getComputedStyle(e).display !== "none";
      const userSpace = win.gZenWorkspaces.activeWorkspace;
      const userTab = win.gBrowser.selectedTab;
      // The user's own Work chat shows, a draft in its box.
      const mine = A.createTask({ source: "new" });
      // Listed, as a chat of the user's is once it has a message: Work shows
      // a task as its current one only once it's listed.
      A.tasks.set(mine.uid, mine);
      g.showTask(mine);
      await S.until(() => g.currentTask === mine && doc.documentElement.dataset.external === "false", 5000);
      V.type("A draft for my own chat");
      const res = {};
      try {
        const rec = A.zenius().spaces.peek(arg.id);
        // zenius's tasks panel's Open, as its notification's click does.
        await A.zeniusUI().goToTask(rec, null, win);
        await S.until(() => g.currentTask?.uid === "ext-" + arg.id && shown(el("handoff")), 10000);
        res.shown = { uid: g.currentTask?.uid ?? null, external: doc.documentElement.dataset.external, draft: mine.draft?.text ?? null };
        const words = el("handoff-words");
        res.card = {
          title: el("handoff-title").textContent,
          words: words.textContent,
          // Text only: no element in the words, nothing the markup would make.
          elements: words.querySelectorAll("*").length,
          made: !!el("handoff").querySelector("img, b"),
          show: shown(el("handoff-show")),
          resume: shown(el("handoff-resume")),
          after: shown(el("handoff-after")) ? el("handoff-after").textContent : null,
          // The button the line names, set like it: the card's Resume agent's ink, bold.
          afterNames: [...el("handoff-after").querySelectorAll("span")].map(s => ({ text: s.textContent, cls: s.className, weight: doc.defaultView.getComputedStyle(s).fontWeight, ink: doc.defaultView.getComputedStyle(s).color === doc.defaultView.getComputedStyle(el("handoff-resume")).color })),
        };
        res.needsCard = !!doc.querySelector(".ext-needs");
        // Show tab: the task's page, and the sidebar stays on the task.
        const front = A.zenFrontTab(g.currentTask);
        el("handoff-show").click();
        await S.until(() => front && win.gBrowser.selectedTab === front, 5000);
        await S.sleep(300);
        res.showTab = { page: !!front && win.gBrowser.selectedTab === front, space: win.gZenWorkspaces.activeWorkspace === rec.uuid, uid: g.currentTask?.uid ?? null, card: shown(el("handoff")) };
        res.box = { input: shown(el("input")), send: shown(el("send")), bar: shown(el("ext-bar")) ? el("ext-bar-text").textContent : null };
        // The user sends, by Enter and by Send: nothing goes, to this task
        // or to the chat shown before.
        const before = mine.messages.length;
        V.send("Here is the code: 123456");
        el("send").click();
        await S.sleep(300);
        res.sent = { mine: mine.messages.length - before, busy: mine.busy, task: g.currentTask.messages.length };
        // Resume agent: the task goes back, and the sidebar stays on it.
        el("handoff-resume").click();
        await S.until(() => A.zenius().spaces.peek(arg.id)?.ownership === "agent" && !shown(el("handoff")), 10000);
        await S.sleep(300);
        res.resumed = { ownership: A.zenius().spaces.peek(arg.id)?.ownership ?? null, card: shown(el("handoff")), uid: g.currentTask?.uid ?? null, bar: shown(el("ext-bar")) ? el("ext-bar-text").textContent : null };
        return res;
      } finally {
        A.removeTask(mine);
        g.setMode("chat");
        if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
        if (userTab.isConnected) win.gBrowser.selectedTab = userTab;
      }
    `,
      { id }
    );
    const where = `Reply to ${iso("Claude Code")} in ${iso("zenius-eval")}, where it runs. The sidebar can't chat with it.`;
    assert.deepEqual(out.shown, { uid: `ext-${id}`, external: "true", draft: "A draft for my own chat" }, "the task's own view, and the chat shown before keeps its draft");
    assert.deepEqual(
      out.card,
      {
        title: `${iso(name)} needs a sign-in`,
        words: iso(words),
        elements: 0,
        made: false,
        show: true,
        resume: true,
        // No wait is attached: what comes after Resume agent (afterResume).
        after: `If it doesn't go on after Resume agent, tell ${iso("Claude Code")} in ${iso("zenius-eval")}.`,
        afterNames: [{ text: "Resume agent", cls: "label-accent", weight: "600", ink: true }],
      },
      "the agent's whole message goes in as text, by the Work chat's card's own path (renderHandOff's textContent)"
    );
    assert.equal(out.needsCard, false, "the hand-off card says it, not the Needs you card");
    assert.deepEqual(out.showTab, { page: true, space: true, uid: `ext-${id}`, card: true }, "Show tab goes to the task's page, and the sidebar stays on the task");
    assert.deepEqual(out.box, { input: false, send: false, bar: where }, "no question box, and where to reply in its place");
    assert.deepEqual(out.sent, { mine: 0, busy: false, task: 0 }, "nothing the user sends goes anywhere");
    assert.deepEqual(out.resumed, { ownership: "agent", card: false, uid: `ext-${id}`, bar: where }, "Resume agent gives it back, and the sidebar stays on the task");
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("the hand-off card's title isolates the task's name, in Work's card and in the card of a task another agent drives: a stray isolate close and a right-to-left override in the name are gone, and zenius's own words after it read left to right", async () => {
  const base = `UI rlo ${run}`;
  // A name made to escape the title's isolate (a stray close), then reverse
  // what follows it: zenius's "needs a sign-in".
  const { id } = await h.createSpace({ name: `${base} \u2069\u202eSPOOF`, source: { agent: "Claude Code", folder: "zenius-eval" } });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?rlo` });
  await h.call("spaces.handOff", { space: id, reason: "sign_in" });
  try {
    const out = await chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      const A = g.AgentService;
      const doc = S.panelDoc();
      const userSpace = win.gZenWorkspaces.activeWorkspace;
      const userTab = win.gBrowser.selectedTab;
      // The title, and how its own word "needs" is drawn: its first letter
      // left of its last, unless an override reached it.
      const read = () => {
        const title = doc.getElementById("handoff-title");
        const node = title.firstChild;
        const at = title.textContent.lastIndexOf("needs");
        const x = i => {
          const r = doc.createRange();
          r.setStart(node, i);
          r.setEnd(node, i + 1);
          return r.getBoundingClientRect().left;
        };
        const order = at < 0 || node?.nodeType !== node?.TEXT_NODE ? null : x(at) < x(at + 4) ? "ltr" : "rtl";
        return { text: title.textContent, nodes: title.childNodes.length, order };
      };
      let mine = null;
      const res = {};
      try {
        const rec = A.zenius().spaces.peek(arg.id);
        // The card of a task another agent drives, by zenius's Open.
        await A.zeniusUI().goToTask(rec, null, win);
        await S.until(() => g.currentTask?.uid === "ext-" + arg.id && !doc.getElementById("handoff").hidden, 10000);
        await S.sleep(200);
        res.external = read();
        // Work's card: a Work chat whose zenius task it is.
        mine = A.createTask({ source: "new" });
        mine.zen = { id: arg.id, name: rec.name, heldBy: null };
        // Listed, as a Work chat that drives a task is: Work shows a task as
        // its current one only once it's listed.
        A.tasks.set(mine.uid, mine);
        g.showTask(mine);
        await S.until(() => g.currentTask === mine && !doc.getElementById("handoff").hidden, 10000);
        await S.sleep(200);
        res.work = read();
        return res;
      } finally {
        // Unlinked first: removing a chat ends the zenius task it drives,
        // which this file's own finally ends.
        if (mine) {
          mine.zen = null;
          A.removeTask(mine);
        }
        g.setMode("chat");
        if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
        if (userTab.isConnected) win.gBrowser.selectedTab = userTab;
      }
    `,
      { id }
    );
    const title = { text: `${iso(`${base} SPOOF`)} needs a sign-in`, nodes: 1, order: "ltr" };
    assert.deepEqual(out.external, title, "the external card: the name's controls gone, zenius's words left to right");
    assert.deepEqual(out.work, title, "Work's card, the same");
  } finally {
    // The user holds it: it goes back first, as zenius won't finish a task
    // the agent doesn't control.
    await chrome(`const s = win.ucAgentSidebar.AgentService.zenius().spaces; const rec = s.peek(arg.id); if (rec && rec.ownership !== "agent") s.setOwnership(rec, "agent", { source: "user" }); return true;`, { id }).catch(() => {});
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("a task another agent drives: its hand-off card in the sidebar and its pill end with the same line on what comes after Resume agent, which follows a wait for control as it comes and goes", async () => {
  const name = `UI after resume ${run}`;
  const { id } = await h.createSpace({ name, source: { agent: "Codex", terminal: "laptop/t5x" } });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?after` });
  await h.call("spaces.setState", { space: id, text: "Sign in to your account" });
  await h.call("spaces.handOff", { space: id, reason: "sign_in" });
  try {
    const out = await chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      const A = g.AgentService;
      const UI = A.zeniusUI();
      const doc = S.panelDoc();
      const el = id => doc.getElementById(id);
      const shown = e => !!e && !e.hidden && doc.defaultView.getComputedStyle(e).display !== "none";
      const after = () => (shown(el("handoff")) && shown(el("handoff-after")) ? el("handoff-after").textContent : null);
      const rec = A.zenius().spaces.peek(arg.id);
      const pill = () => UI.describe(rec).controlNote ?? null;
      // The core's wait for control coming or going (rec.agentWaiting, and
      // its spaceChanged), standing in.
      const waiting = on => {
        rec.agentWaiting = on;
        A.zenius().spaces.onEvent("spaceChanged", { space: rec.id, agentWaiting: on });
      };
      const userSpace = win.gZenWorkspaces.activeWorkspace;
      const userTab = win.gBrowser.selectedTab;
      const res = {};
      try {
        await UI.goToTask(rec, null, win);
        await S.until(() => g.currentTask?.uid === "ext-" + arg.id && after(), 10000);
        res.tell = { card: after(), pill: pill() };
        waiting(true);
        await S.until(() => after()?.includes("waiting") && pill()?.includes("waiting"), 5000);
        res.waits = { card: after(), pill: pill() };
        waiting(false);
        await S.until(() => after() && !after().includes("waiting") && !pill()?.includes("waiting"), 5000);
        res.gone = { card: after(), pill: pill() };
        return res;
      } finally {
        delete rec.agentWaiting;
        if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
        if (userTab.isConnected) win.gBrowser.selectedTab = userTab;
      }
    `,
      { id }
    );
    const tell = `If it doesn't go on after Resume agent, tell ${iso("Codex")} on ${iso("laptop/t5x")}.`;
    const waits = `The agent is waiting for Resume agent. If it doesn't go on, tell ${iso("Codex")} on ${iso("laptop/t5x")}.`;
    const words = `The agent says: “${iso("Sign in to your account")}”.`;
    assert.deepEqual(out.tell, { card: tell, pill: `${words} ${tell}` }, "no wait: both cards say to tell the agent where it runs");
    assert.deepEqual(out.waits, { card: waits, pill: `${words} ${waits}` }, "a wait attached: both say something waits, then where to tell the agent if it doesn't go on (issue #5)");
    assert.deepEqual(out.gone, out.tell, "the wait gone: back to telling the agent");
  } finally {
    await chrome(`const s = win.ucAgentSidebar.AgentService.zenius().spaces; const rec = s.peek(arg.id); if (rec && rec.ownership !== "agent") s.setOwnership(rec, "agent", { source: "user" }); return true;`, { id }).catch(() => {});
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

// The user's own mark of a step as a secret one (item 7), on the sidebar's
// hand-off card: zenius's markSecretByUser and secretStepOf standing in, as
// in handoff.test.mjs, here on a task another agent drives, whose card
// zenius's Open shows.
test("the hand-off card's 'This step shows a secret', as on zenius's pill: with no such call in zenius, no box; ticked, the card says Resume agent clears the page and that the agent can't take it back, and the pill follows; unticked, as before; the agent's own mark shows ticked and fixed; fixed from the card's Resume agent on", async () => {
  const name = `UI secret toggle ${run}`;
  const { id } = await h.createSpace({ name, source: { agent: "Claude Code", folder: "deploy" } });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?secret` });
  await h.call("spaces.setState", { space: id, text: "Create the key, then press Resume agent" });
  await h.call("spaces.handOff", { space: id, reason: "sign_in" });
  try {
    const out = await chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      const A = g.AgentService;
      const UI = A.zeniusUI();
      const svc = A.zenius();
      const doc = S.panelDoc();
      const el = id => doc.getElementById(id);
      const shown = e => !!e && !e.hidden && doc.defaultView.getComputedStyle(e).display !== "none";
      const rec = svc.spaces.peek(arg.id);
      const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
      // On this task's own tabs: another task's pill may show too.
      const pillCard = () => svc.pages.tabsOf(rec).map(t => N.noticeElement(t, "zenius-control")).find(Boolean) ?? null;
      const pillBox = () => pillCard()?.querySelector(".zenius-card-toggle > input") ?? null;
      // The pill ignores a click in its first 400 ms (notices.sys.mjs's
      // ARM_MS), counted from when it's drawn: at the hand-off just before
      // this code, or anew if it moves, with a new id. Its redraws keep its
      // id and its arm. So a click on it waits until the pill now up has
      // been seen here, by its id, for longer than that.
      const seen = new Map();
      const armed = () => {
        const card = pillCard();
        if (card && !seen.has(card.id)) seen.set(card.id, Date.now());
        return !!card && Date.now() - seen.get(card.id) > 450;
      };
      armed();
      const read = () => ({
        // fixed: dimmed, or signed by the agent, which keeps its full look.
        box: shown(el("handoff-secret"))
          ? {
              label: el("handoff-secret").querySelector("span:not(#handoff-secret-sign)").textContent,
              checked: el("handoff-secret-box").checked,
              fixed: el("handoff-secret-box").disabled || el("handoff-secret").hasAttribute("signed"),
              dimmed: el("handoff-secret-box").disabled,
              sign: shown(el("handoff-secret-sign")) ? el("handoff-secret-sign").textContent : null,
            }
          : null,
        clears: shown(el("handoff-clears")) ? el("handoff-clears").textContent : null,
        // The button the line names, set like it: the card's Resume agent's ink, bold.
        ...(shown(el("handoff-clears")) ? { names: [...el("handoff-clears").querySelectorAll("span")].map(s => ({ text: s.textContent, cls: s.className, weight: doc.defaultView.getComputedStyle(s).fontWeight, ink: doc.defaultView.getComputedStyle(s).color === doc.defaultView.getComputedStyle(el("handoff-resume")).color })) } : {}),
        pill: UI.describe(rec).controlToggle?.checked ?? null,
      });
      // The box as drawn: zenius's own, the same on every platform (macOS's
      // own unticked box read as unavailable). Unticked, an outline in its
      // label's muted ink; ticked, a fixed blue near macOS's, never the
      // user's accent, with a white tick.
      const look = () => {
        const b = el("handoff-secret-box");
        const s = doc.defaultView.getComputedStyle(b);
        const body = doc.defaultView.getComputedStyle(doc.body);
        // Under the pointer, the unticked box's outline is the panel's full ink.
        const ink = b.matches(":not(:checked, :disabled):hover") ? body.color : doc.defaultView.getComputedStyle(el("handoff-secret")).color;
        return {
          appearance: s.appearance,
          border: s.borderTopStyle + " " + s.borderTopWidth,
          outline: s.borderTopColor === ink,
          // Ticked: the blue of the theme the panel shows, with a white
          // tick. The panel's ink (--fg, light-dark(#1d1d1f, #ececf1)) tells
          // which side of light-dark() it takes, so swapped values fail too.
          fill: s.backgroundColor === { "rgb(29, 29, 31)": "rgb(0, 111, 230)", "rgb(236, 236, 241)": "rgb(41, 148, 255)" }[body.color],
          tick: s.backgroundImage.includes("chrome://global/skin/icons/check.svg") && s.fill === "rgb(255, 255, 255)",
        };
      };
      const marks = new Map();
      const calls = [];
      const userSpace = win.gZenWorkspaces.activeWorkspace;
      const userTab = win.gBrowser.selectedTab;
      const res = {};
      // S.until answers false at its timeout: each wait here fails the test then.
      const wait = async (fn, what, ms = 5000) => {
        if (!(await S.until(fn, ms, { soft: true }))) throw new Error("timed out: " + what + " " + JSON.stringify(read()));
      };
      try {
        // A core with no such call (one before item 7): undefined, so the
        // core's own can't show through.
        svc.markSecretByUser = undefined;
        svc.secretStepOf = undefined;
        await UI.goToTask(rec, null, win);
        await wait(() => g.currentTask?.uid === "ext-" + arg.id && shown(el("handoff")), "the task's view", 10000);
        // The pill drawn at the hand-off, again without the call.
        svc.spaces.onEvent("spaceChanged", { space: rec.id, stateText: rec.stateText });
        await wait(() => UI.describe(rec).controlToggle === null && !read().box, "no box without the call");
        res.none = read();
        svc.markSecretByUser = (r, on) => {
          calls.push(on);
          if (r.ownership !== "agentDelegatedToUser") return { ok: false, why: "notHeld" };
          const was = marks.get(r.id) ?? null;
          if (on && !was) marks.set(r.id, "user");
          if (!on && was === "user") marks.delete(r.id);
          const by = marks.get(r.id) ?? null;
          if (by !== was) svc.spaces.onEvent("spaceChanged", { space: r.id, secret: !!by, ...(by ? { secretBy: by } : {}) });
          return { ok: true, secret: !!by, secretBy: by };
        };
        svc.secretStepOf = r => (marks.has(r.id) ? { secret: true, secretBy: marks.get(r.id) } : { secret: false, secretBy: null });
        // Both cards draw again at zenius's next event, the agent's new state
        // text here: the pill drawn at the hand-off came before the stand-in.
        svc.spaces.onEvent("spaceChanged", { space: rec.id, stateText: rec.stateText });
        await wait(() => read().box && read().pill === false, "the box, unticked");
        res.off = read();
        res.offLook = look();
        el("handoff-secret-box").click();
        await wait(() => read().box?.checked && read().pill, "the card's tick, on both");
        res.on = { ...read(), calls: calls.slice() };
        res.onLook = look();
        el("handoff-secret-box").click();
        await wait(() => read().box && !read().box.checked && read().pill === false, "the card's untick, on both");
        res.offAgain = { ...read(), calls: calls.slice() };
        // A tick on zenius's pill: the card follows, an untick too.
        await wait(armed, "the pill armed");
        pillBox().click();
        await wait(() => read().box?.checked && read().pill, "the card follows the pill's tick");
        res.pillOn = { ...read(), calls: calls.slice() };
        await wait(armed, "the pill armed");
        pillBox().click();
        await wait(() => read().box && !read().box.checked && read().pill === false, "the card follows the pill's untick");
        res.pillOff = { ...read(), calls: calls.slice() };
        // The agent's own mark, as its event says it.
        marks.set(rec.id, "agent");
        svc.spaces.onEvent("spaceChanged", { space: rec.id, secret: true, secretBy: "agent" });
        await wait(() => read().box?.fixed, "the agent's mark");
        el("handoff-secret-box").click();
        res.agents = { ...read(), calls: calls.length };
        res.agentsLook = { ...look(), opacity: doc.defaultView.getComputedStyle(el("handoff-secret-box")).opacity };
        // The mark goes (as at its tab's close): the card follows.
        marks.delete(rec.id);
        svc.spaces.onEvent("spaceChanged", { space: rec.id, secret: false });
        await wait(() => read().box && !read().box.fixed && !read().box.checked, "the agent's mark gone");
        // The card's Resume agent: the box stays as it is from the press on,
        // while the hand back reads the marks (held open here).
        let open = null;
        let blanks = 0;
        svc.blankSecretSteps = () => (++blanks === 1 ? new Promise(resolve => (open = resolve)) : Promise.resolve());
        el("handoff-resume").click();
        res.resuming = { fixed: el("handoff-secret-box").disabled, opacity: doc.defaultView.getComputedStyle(el("handoff-secret-box")).opacity };
        open?.();
        await wait(() => rec.ownership === "agent", "the hand back", 10000);
        return res;
      } finally {
        delete svc.markSecretByUser;
        delete svc.secretStepOf;
        delete svc.blankSecretSteps;
        if (win.gZenWorkspaces.activeWorkspace !== userSpace) await win.gZenWorkspaces.changeWorkspaceWithID(userSpace);
        if (userTab.isConnected) win.gBrowser.selectedTab = userTab;
      }
    `,
      { id }
    );
    const box = { label: "This step shows a secret", checked: false, fixed: false, dimmed: false, sign: null };
    const secret = "Resume agent clears the page the agent handed you, so save or copy what you need from it first. Until then, the agent can't take it back.";
    assert.deepEqual(out.none, { box: null, clears: null, pill: null }, "no such call in zenius: no box");
    assert.deepEqual(out.off, { box, clears: null, pill: false }, "the box, unticked, on both cards");
    const names = [{ text: "Resume agent", cls: "label-accent", weight: "600", ink: true }];
    assert.deepEqual(out.on, { box: { ...box, checked: true }, clears: secret, names, pill: true, calls: [true] });
    assert.deepEqual(out.offAgain, { ...out.off, calls: [true, false] }, "unticked: as before");
    assert.deepEqual(out.pillOn, { box: { ...box, checked: true }, clears: secret, names, pill: true, calls: [true, false, true] }, "the pill's tick: the card follows");
    assert.deepEqual(out.pillOff, { ...out.off, calls: [true, false, true, false] }, "the pill's untick: the card follows");
    assert.deepEqual(
      out.agents,
      { box: { ...box, checked: true, fixed: true, sign: "set by the agent" }, clears: secret, names, pill: true, calls: 4 },
      "the agent's own mark: ticked at full strength with its sign, and a click changes nothing"
    );
    assert.deepEqual(out.resuming, { fixed: true, opacity: "0.45" }, "fixed, and dimmed, from Resume agent's press");
    const drawn = { appearance: "none", border: "solid 1px", outline: true, fill: false, tick: false };
    assert.deepEqual(out.offLook, drawn, "the box is zenius's own: unticked, an outline in its label's ink");
    assert.deepEqual(out.onLook, { ...drawn, outline: false, fill: true, tick: true }, "ticked, a fixed blue with a white tick");
    assert.deepEqual(out.agentsLook, { ...drawn, outline: false, fill: true, tick: true, opacity: "1" }, "the agent's own mark: the same blue, at full strength");
  } finally {
    await chrome(`const s = win.ucAgentSidebar.AgentService.zenius().spaces; const rec = s.peek(arg.id); if (rec && rec.ownership !== "agent") s.setOwnership(rec, "agent", { source: "user" }); return true;`, { id }).catch(() => {});
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

// The real wait, not the stand-in above: `zenius wait`, the SDK's command a
// terminal agent leaves running after its hand-off (skill/guide.md, "User
// control"). Once its call reaches zenius, both cards say something waits,
// and the card's Resume agent ends it: exit 0, naming the agent's next step.
// A wait that ends otherwise (its process killed) holds through the
// runtime's grace, then both cards say to tell the agent again. The CLI runs
// on a scratch home that borrows only this Zen's socket and registry
// (shareRuntime), never the account's own.
test("a terminal agent's real wait (zenius wait): both cards say something waits while it runs, the card's Resume agent ends it with exit 0, and once a wait ends otherwise both say to tell the agent again", async () => {
  const name = `UI real wait ${run}`;
  // Made in the try, so the finally ends whatever there is of them.
  let id = null;
  let home = null;
  const handOff = async () => {
    await h.call("spaces.setState", { space: id, text: "Sign in to your account" });
    await h.call("spaces.handOff", { space: id, reason: "sign_in" });
  };
  const cli = new URL("../../sdk/bin/zenius", import.meta.url).pathname;
  const children = [];
  /** `zenius wait <id>` in the background, as the guide has the agent leave it: how it ended and what it said. */
  const wait = () => {
    const child = spawn(process.execPath, [cli, "wait", String(id)], { env: home.env({ ZENIUS_INSTANCE: process.env.ZENIUS_INSTANCE }), stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", d => (out += d));
    child.stderr.setEncoding("utf8").on("data", d => (err += d));
    return { child, ended: new Promise(done => child.on("close", (code, signal) => done({ code, signal, out, err }))) };
  };
  const within = (promise, ms, what) =>
    Promise.race([promise, new Promise((_, fail) => setTimeout(() => fail(new Error(`${what} took over ${ms} ms`)), ms).unref())]);
  /**
   * Both cards, the sidebar's hand-off card and the page's pill, once they
   * show `want` ("tell", "waiting", or "gone" after the hand back), or as
   * they are at `ms`; then, with `resume`, the sidebar card's Resume agent.
   */
  const cards = (want, { ms = 15000, resume = false } = {}) =>
    chrome(
      `
      const A = win.ucAgentSidebar.AgentService;
      const doc = S.panelDoc();
      const el = id => doc.getElementById(id);
      const shown = e => !!e && !e.hidden && doc.defaultView.getComputedStyle(e).display !== "none";
      const read = () => {
        const rec = A.zenius().spaces.peek(arg.id);
        return {
          card: shown(el("handoff")) && shown(el("handoff-after")) ? el("handoff-after").textContent : null,
          pill: rec?.ownership === "agentDelegatedToUser" ? (A.zeniusUI().describe(rec).controlNote ?? null) : null,
          waiting: rec?.agentWaiting === true,
        };
      };
      const is = {
        tell: s => !!s.card && !s.card.includes("waiting") && !!s.pill?.endsWith(s.card) && !s.waiting,
        waiting: s => !!s.card?.includes("waiting") && !!s.pill?.endsWith(s.card) && s.waiting,
        gone: s => !s.card && !s.pill && !s.waiting,
      }[arg.want];
      const t0 = Date.now();
      const ok = await S.until(() => is(read()), arg.ms, { soft: true });
      const seen = { ok, ms: Date.now() - t0, ...read() };
      if (ok && arg.resume) {
        el("handoff-resume").click();
      }
      return seen;
    `,
      { id, want, ms, resume }
    );
  const strip = ({ ms, ...seen }) => seen;
  const tell = `If it doesn't go on after Resume agent, tell ${iso("Claude Code")} in ${iso("zenius-eval")}.`;
  const waits = `The agent is waiting for Resume agent. If it doesn't go on, tell ${iso("Claude Code")} in ${iso("zenius-eval")}.`;
  const words = `The agent says: “${iso("Sign in to your account")}”.`;
  const both = (line, waiting) => ({ ok: true, card: line, pill: `${words} ${line}`, waiting });
  try {
    // The CLI's home, refused before anything is made if it would be the
    // account's own.
    const zhome = guardZeniusHome(process.env, "the real wait test");
    home = scratchHome("ux-wait");
    home.shareRuntime(zhome);
    ({ id } = await h.createSpace({ name, source: { agent: "Claude Code", folder: "zenius-eval" } }));
    await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?wait` });
    await handOff();
    const opened = await chrome(
      `
      await S.openPanel();
      const g = win.ucAgentSidebar;
      const rec = g.AgentService.zenius().spaces.peek(arg.id);
      // The view the user had, put back at the end.
      win.zenUiWaitTest = { space: win.gZenWorkspaces.activeWorkspace, tab: win.gBrowser.selectedTab };
      await g.AgentService.zeniusUI().goToTask(rec, null, win);
      return await S.until(() => g.currentTask?.uid === "ext-" + arg.id, 10000);
    `,
      { id }
    );
    assert.equal(opened, true, "Open shows the task's view");
    assert.deepEqual(strip(await cards("tell")), both(tell, false), "no wait yet: both cards say to tell the agent");

    // The agent's wait, then the user's Resume agent on the sidebar's card.
    const first = wait();
    assert.deepEqual(strip(await cards("waiting", { resume: true })), both(waits, true), "while zenius wait runs: both cards say something waits, then where to tell the agent if it doesn't go on");
    const resumed = await within(first.ended, 15000, "zenius wait after Resume agent");
    assert.equal(resumed.code, 0, `zenius wait ends with exit 0 at the hand back: ${JSON.stringify(resumed)}`);
    assert.match(resumed.out, new RegExp(`takeOverTaskSpace\\(${id}\\)`), "it names the agent's next step");
    assert.deepEqual(strip(await cards("gone")), { ok: true, card: null, pill: null, waiting: false }, "the task is the agent's again: no card, and nothing waits");

    // The next hand-off, and a wait that ends with no Resume: its process
    // killed, as when its terminal closes.
    await handOff();
    assert.deepEqual(strip(await cards("tell")), both(tell, false), "the next hand-off tells the agent");
    const second = wait();
    assert.deepEqual(strip(await cards("waiting")), both(waits, true), "the second wait attached");
    second.child.kill("SIGTERM");
    const killed = await within(second.ended, 10000, "the killed zenius wait");
    assert.equal(killed.signal, "SIGTERM", JSON.stringify(killed));
    const after = await cards("tell", { ms: 25000 });
    assert.deepEqual(strip(after), both(tell, false), `the wait gone: both cards tell the agent again, after the runtime's grace (${after.ms} ms)`);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    home?.remove();
    // No return here: one in a finally would swallow what the try threw.
    if (id !== null) {
      await chrome(
        `
        const s = win.ucAgentSidebar.AgentService.zenius().spaces;
        const rec = s.peek(arg.id);
        if (rec && rec.ownership !== "agent") s.setOwnership(rec, "agent", { source: "user" });
        const was = win.zenUiWaitTest;
        delete win.zenUiWaitTest;
        if (was && win.gZenWorkspaces.activeWorkspace !== was.space) await win.gZenWorkspaces.changeWorkspaceWithID(was.space);
        if (was?.tab?.isConnected) win.gBrowser.selectedTab = was.tab;
        return true;
      `,
        { id }
      ).catch(() => {});
      await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
    }
  }
});

test("where an external task is driven from, without a terminal: its agent and folder, no chip; nothing it can name says 'Driven from elsewhere'; each part isolated, and control characters gone", async () => {
  const out = await chrome(`
    const E = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/external.sys.mjs");
    const of = from => E.externalSource({ external: true, from });
    return {
      folder: of({ agent: "Codex", folder: "zenius-eval" }),
      parts: E.sourceParts({ agent: "Codex", folder: "zenius-eval" }),
      terminal: of({ terminal: "devbox/t5", agent: "Codex", folder: "ignored" }),
      none: of(null),
      empty: of({ terminal: " ", agent: "" }),
      control: of({ agent: "Claude\\u0007 Code\\u202e", folder: "a\\nb" }),
    };
  `);
  assert.equal(out.folder, `${iso("Codex")} in ${iso("zenius-eval")}`);
  assert.deepEqual(out.parts, { text: `${iso("Codex")} in ${iso("zenius-eval")}`, terminal: false });
  assert.equal(out.terminal, `From ${iso("Codex")} on ${iso("devbox/t5")}`);
  assert.equal(out.none, "Driven from elsewhere");
  assert.equal(out.empty, "Driven from elsewhere");
  assert.equal(out.control, `${iso("Claude Code")} in ${iso("a b")}`);
});

test("the strip's count and Work's are one number: a task another agent drives that needs the user, and a sidebar chat's question before its agent opened a zenius task, count once in each; the tasks panel has a line for the chat's, whose Open shows it in the sidebar", async () => {
  await useMock();
  const name = `UI external count ${run}`;
  const { id } = await h.createSpace({ name });
  await h.call("page.goto", { space: id, page: "p1", url: `${www()}/zen-ux/hidden.html?count` });
  const out = await chrome(
    `
    ${EXTERNAL}
    await S.openPanel();
    const rec = spaces.peek(arg.id);
    const doc = S.panelDoc();
    const strip = win.document.getElementById("zenius-agents-strip");
    const counts = () => ({
      work: doc.getElementById("needs").hidden ? 0 : Number(doc.getElementById("needs").textContent),
      ui: A.zeniusUI().needsCount(),
      strip: strip?.querySelector(".zenius-strip-text")?.textContent ?? null,
    });
    const before = counts();
    let conv = null;
    try {
      // A chat whose agent asks before it opens anything.
      const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
      const uid = await startWorkChat(win, { text: "QUESTION", source: "urlbar" });
      conv = A.tasks.get(uid);
      await S.until(() => conv && !conv.busy && conv.task.state === "needs", 60000);
      await S.until(() => counts().ui === before.ui + 1 && counts().work === counts().ui, 5000);
      const chat = counts();
      // Another agent's task hands off.
      entries.set(arg.id, { space: arg.id, name: arg.name, kind: "task", source: { agent: "Codex", folder: "zenius-eval" }, state: "needs_you", message: "Log in to continue", createdAt: Date.now(), updatedAt: Date.now() });
      spaces.setStateText(rec, "Log in to continue");
      spaces.setOwnership(rec, "agentDelegatedToUser", { source: "agent" });
      await S.until(() => counts().ui === before.ui + 2 && counts().work === counts().ui, 5000);
      const both = counts();
      // The tasks panel: the chat's line, and its Open.
      strip.click();
      const panel = win.document.getElementById("zenius-tasks-panel");
      await S.until(() => panel?.state === "open" && panel.querySelector(".zenius-tasks-waiting"), 5000);
      const line = panel.querySelector(".zenius-tasks-waiting-text").textContent;
      panel.querySelector(".zenius-tasks-waiting button").click();
      await S.until(() => win.ucAgentSidebar.currentTask === conv, 5000);
      return { before, chat, both, line, shown: win.ucAgentSidebar.currentTask === conv };
    } finally {
      if (rec && !rec.gone) {
        spaces.setOwnership(rec, "agent", { source: "user" });
        try { A.zeniusUI()?.stopByUser(rec); } catch {}
        for (const t of A.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(t, { animate: false });
      }
      if (conv) A.removeTask(conv);
      entries.clear();
      restoreFeed();
    }
  `,
    { id, name }
  );
  assert.equal(out.chat.work, out.chat.ui, "the chat's question: one number");
  assert.equal(out.both.work, out.both.ui, "and the other agent's hand-off");
  assert.equal(out.both.ui, out.before.ui + 2);
  assert.match(out.both.strip, new RegExp(`^${out.both.ui} agents need you$`));
  assert.match(out.line, /Needs an answer in the agent sidebar$/, "the chat's row says what it waits for");
  assert.equal(out.shown, true, "Open shows the chat in the sidebar");
});

test("a remote task's source line: the address alone without a label, each part isolated so a right-to-left label keeps 'From' and 'on' in place, the address last for its chip; nothing for other chats or without an address", async () => {
  const out = await chrome(`
    const { remoteSource } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    return {
      bare: remoteSource({ source: "remote", remote: { address: "desk/t2" } }),
      rtl: remoteSource({ source: "remote", remote: { address: "studio/t9", label: "בדיקה לילית" } }),
      urlbar: remoteSource({ source: "urlbar", remote: { address: "devbox/t5" } }),
      blank: remoteSource({ source: "remote", remote: { address: "  ", label: "x" } }),
      none: remoteSource({ source: "remote" }),
    };
  `);
  assert.deepEqual(out, {
    bare: `From ${iso("desk/t2")}`,
    rtl: `From ${iso("בדיקה לילית")} on ${iso("studio/t9")}`,
    urlbar: null,
    blank: null,
    none: null,
  });
});

test("a remote task through zenius's own sidebar.start: with the sidebar closed, its card pops up over zenius's strip and opens nothing; once its caller stops it (sidebar.stop), its chat says 'Stopped by <address>' under its last answer, as do its directory row and its title", async () => {
  await useMock();
  await chrome(`
    await S.openPanel();
    win.SidebarController.hide();
    await S.until(() => !win.SidebarController.isOpen);
    Services.prefs.setIntPref("uc.agent-sidebar.arrival-ms", 60000);
    return true;
  `);
  let taskId = null;
  try {
    const before = await chrome(`return win.gBrowser.selectedTab.linkedBrowser.browserId;`);
    ({ taskId } = await h.call("sidebar.start", { text: "SCENARIO:weather", source: { address: "devbox/t5", label: "nightly check" } }));
    const arrived = await chrome(`
      const card = await S.until(() => win.document.getElementById("zenius-arrival"), 10000);
      return { text: card.querySelector(".zenius-arrival-text").textContent, moved: win.gBrowser.selectedTab.linkedBrowser.browserId !== arg.before, open: win.SidebarController.isOpen };
    `, { before });
    await chrome(`
      const conv = win.ucAgentSidebar.AgentService.tasks.get(arg.taskId);
      await S.until(() => conv && !conv.busy && conv.messages.some(m => m.role === "assistant"), 60000);
      return true;
    `, { taskId });
    await h.call("sidebar.stop", { taskId });
    const status = await h.call("sidebar.status", { taskId });
    const ended = await chrome(`
      const g = win.ucAgentSidebar;
      const conv = g.AgentService.tasks.get(arg.taskId);
      win.document.getElementById("zenius-arrival")?.querySelector('button[aria-label="Dismiss"]')?.click();
      await S.openPanel();
      g.showTask(conv);
      const doc = S.panelDoc();
      const end = doc.getElementById("remote-end");
      await S.until(() => !end.hidden);
      g.toggleDirectory();
      const drawer = V.drawer();
      await S.until(() => drawer && !drawer.hidden);
      const row = V.row(conv.uid);
      const res = {
        end: end.textContent,
        after: end.previousElementSibling?.id ?? null,
        row: row?.querySelector(".asb-dir-rd")?.textContent ?? null,
        title: doc.getElementById("title").title.endsWith(": " + conv.task.text),
        state: conv.task.state,
      };
      g.closeDirectory();
      return res;
    `, { taskId });
    const stopped = `Stopped by ${iso("devbox/t5")}`;
    assert.deepEqual(arrived, { text: `Task from ${iso("nightly check")} on ${iso("devbox/t5")}`, moved: false, open: false });
    assert.equal(status.state, "stopped");
    assert.equal(status.stopReason, "caller");
    assert.deepEqual(ended, { end: stopped, after: "messages", row: stopped, title: true, state: "done" });
  } finally {
    await chrome(`
      const A = win.ucAgentSidebar.AgentService;
      const conv = arg.taskId ? A.tasks.get(arg.taskId) : null;
      if (conv) {
        const rec = A.zenRecord(conv);
        if (rec) {
          try { A.zeniusUI()?.stopByUser(rec); } catch {}
          for (const t of A.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(t, { animate: false });
        }
        A.removeTask(conv);
      }
      win.document.getElementById("zenius-arrival")?.querySelector('button[aria-label="Dismiss"]')?.click();
      Services.prefs.clearUserPref("uc.agent-sidebar.arrival-ms");
      win.ucAgentSidebar.setMode("chat");
      return true;
    `, { taskId });
  }
});

test("a remote task's end says why for each stop reason: its caller, its time limit, remote tasks turned off, Zen quitting, the user's Stop; not while it runs, nor when it failed; the user's edit of its question is their own, with no 'From' line, and makes the chat theirs, so the end line goes", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const R = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/remote.sys.mjs");
    g.setMode("work");
    // As the observe layer's sidebar.start makes one.
    const conv = A.createTask({ source: "remote" });
    conv.remote = { address: "devbox/t5", label: "nightly check", requestId: null, startedAt: Date.now(), endsAt: Date.now() + 3600000, endedAt: null, final: null };
    g.showTask(conv);
    try {
      A.send(conv, { question: "What is on this page?", source: "remote" }).catch(() => {});
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant"), 60000);
      const doc = S.panelDoc();
      const end = doc.getElementById("remote-end");
      const res = { running: end.hidden };
      const endAs = async (final, shown) => {
        conv.remote.endedAt = null;
        conv.remote.final = null;
        R.endRemote(conv, final);
        A.refreshTask(conv);
        await S.until(() => end.hidden === !shown && (!shown || end.textContent === conv.task.text));
        return end.hidden ? null : end.textContent;
      };
      for (const reason of ["caller", "limit", "off", "zen_quit", "user"]) {
        res[reason] = await endAs({ state: "stopped", stopReason: reason }, true);
      }
      res.failed = await endAs({ state: "failed", error: { code: "agent_error", message: "The agent failed" } }, false);
      await endAs({ state: "stopped", stopReason: "caller" }, true);
      // The user edits the question its caller sent.
      const q = doc.querySelector(".msg.user");
      q.querySelector('.actions button[data-action="edit"]').click();
      const box = await S.until(() => q.querySelector(".editor textarea"));
      box.value = "What does this page say about Paris?";
      q.querySelector(".editor .send").click();
      await S.until(() => conv.messages.some(m => m.role === "user" && m.text.includes("Paris")));
      await S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant", 60000);
      await S.until(() => end.hidden);
      const mine = conv.messages.filter(m => m.role === "user");
      res.edited = {
        questions: mine.length,
        source: mine.at(-1).source ?? null,
        from: doc.querySelector(".msg.user .src")?.textContent ?? null,
        end: end.hidden,
        task: conv.task.text.startsWith("Stopped"),
      };
      return res;
    } finally {
      const rec = A.zenRecord(conv);
      if (rec) {
        try { A.zeniusUI()?.stopByUser(rec); } catch {}
        for (const t of A.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(t, { animate: false });
      }
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  assert.deepEqual(out, {
    running: true,
    caller: `Stopped by ${iso("devbox/t5")}`,
    limit: "Stopped at its time limit",
    off: "Stopped when remote tasks were turned off",
    zen_quit: "Stopped when Zen quit",
    user: "Stopped",
    failed: null,
    edited: { questions: 1, source: null, from: null, end: true, task: false },
  });
});

test("a remote task's start pops up a card in the open sidebar: 'Task from <label> on <address>', with Watch and Stop; it takes no focus and moves nothing, Stop stops that task, a plain task brings none, and it goes on its own", async () => {
  const out = await chrome(`
    await S.openPanel();
    const doc = S.panelDoc();
    const card = doc.getElementById("arrival");
    const A = win.ucAgentSidebar.AgentService;
    const made = [];
    // As the observe layer's sidebar.start does: a remote chat, then its first
    // question puts it in the directory (addTask).
    const start = (address, label, text, source = "remote") => {
      const conv = A.createTask({ source });
      if (source === "remote") conv.remote = { address, label };
      A.addTask(conv, text);
      made.push(conv);
      return conv;
    };
    const ms = n => Services.prefs.setIntPref("uc.agent-sidebar.arrival-ms", n);
    const cancelled = [];
    const cancel = A.cancel;
    A.cancel = c => cancelled.push(c.uid);
    const view = () => ({ focus: win.document.activeElement, tab: win.gBrowser.selectedTab, mode: win.ucAgentSidebar.mode, task: win.ucAgentSidebar.currentTask, open: win.SidebarController.isOpen });
    const same = (a, b) => a.focus === b.focus && a.tab === b.tab && a.mode === b.mode && a.task === b.task && a.open === b.open;
    const cleanUp = () => {
      A.cancel = cancel;
      Services.prefs.clearUserPref("uc.agent-sidebar.arrival-ms");
      for (const c of made) A.removeTask(c);
      win.ucAgentSidebar.setMode("chat");
    };
    try {
      ms(60000);
      const before = view();
      const a = start("devbox/t5", "nightly check", "check the nightly build");
      await S.until(() => !card.hidden);
      const res = {
        text: doc.getElementById("arrival-text").textContent,
        label: card.getAttribute("aria-label"),
        buttons: [...card.querySelectorAll("button")].map(b => b.textContent),
        moved: !same(before, view()) || doc.activeElement?.closest?.("#arrival") !== null,
      };
      doc.getElementById("arrival-stop").click();
      res.stop = { cancelled: cancelled.slice(), mine: cancelled[0] === a.uid, gone: card.hidden };
      start("", "", "a task of the user's own", "new");
      await S.sleep(300);
      res.plain = card.hidden;
      ms(300);
      start("desk/t2", "", "another one");
      await S.until(() => !card.hidden);
      res.bare = doc.getElementById("arrival-text").textContent;
      res.gone = !!(await S.until(() => card.hidden, 5000));
      return res;
    } finally {
      cleanUp();
    }
  `);
  const text = `Task from ${iso("nightly check")} on ${iso("devbox/t5")}`;
  assert.deepEqual(out, {
    text,
    label: text,
    buttons: ["Watch", "Stop", "✕"],
    moved: false,
    stop: { cancelled: [out.stop.cancelled[0]], mine: true, gone: true },
    plain: true,
    bare: `Task from ${iso("desk/t2")}`,
    gone: true,
  });
});

test("with the agent sidebar closed, a remote task's start shows the same card over zenius's strip in Zen's sidebar, in the sidebar card's look: it opens nothing, takes no focus and selects nothing; ✕ dismisses it, it goes on its own, and Watch, the user's click, opens the sidebar on the task", async t => {
  const out = await chrome(`
    await S.openPanel();
    win.SidebarController.hide();
    await S.until(() => !win.SidebarController.isOpen);
    const card = () => win.document.getElementById("zenius-arrival");
    const A = win.ucAgentSidebar.AgentService;
    const made = [];
    // As the observe layer's sidebar.start does: a remote chat, then its first
    // question puts it in the directory (addTask).
    const start = (address, label, text, source = "remote") => {
      const conv = A.createTask({ source });
      if (source === "remote") conv.remote = { address, label };
      A.addTask(conv, text);
      made.push(conv);
      return conv;
    };
    const ms = n => Services.prefs.setIntPref("uc.agent-sidebar.arrival-ms", n);
    const cancelled = [];
    const cancel = A.cancel;
    A.cancel = c => cancelled.push(c.uid);
    const view = () => ({ focus: win.document.activeElement, tab: win.gBrowser.selectedTab, mode: win.ucAgentSidebar.mode, task: win.ucAgentSidebar.currentTask, open: win.SidebarController.isOpen });
    const same = (a, b) => a.focus === b.focus && a.tab === b.tab && a.mode === b.mode && a.task === b.task && a.open === b.open;
    const cleanUp = () => {
      A.cancel = cancel;
      Services.prefs.clearUserPref("uc.agent-sidebar.arrival-ms");
      for (const c of made) A.removeTask(c);
      win.ucAgentSidebar.setMode("chat");
    };
    try {
      // The card stays while the pointer is on it, and an earlier test can
      // leave the pointer where the card comes: put it on the page.
      const page = win.document.getElementById("tabbrowser-tabpanels").getBoundingClientRect();
      win.synthesizeMouseEvent("mousemove", page.left + page.width / 2, page.top + page.height / 2, {}, { isDOMEventSynthesized: false });
      ms(60000);
      const before = view();
      start("devbox/t5", "nightly check", "check the nightly build");
      await S.until(() => card());
      const res = {
        text: card().querySelector(".zenius-arrival-text").textContent,
        label: card().getAttribute("aria-label"),
        buttons: [...card().querySelectorAll("button")].map(b => b.textContent),
        over: card().nextElementSibling?.id ?? null,
        moved: !same(before, view()),
      };
      // The sidebar's look (the agent sidebar's #arrival): in Zen's narrow
      // sidebar the text wraps whole, the address a chip, after Working's
      // dot; ✕ on top, Watch and Stop whole under the text on the right.
      const q = s => card().querySelector(s);
      const R = el => el.getBoundingClientRect();
      const line = q(".zenius-arrival-text"), addr = q(".zenius-arrival-addr");
      const box = R(card()), text = R(line), close = R(q(".zenius-arrival-close"));
      const watch = R(q(".zenius-arrival-watch")), stop = R(q(".zenius-arrival-stop"));
      const clear = "rgba(0, 0, 0, 0)";
      res.look = {
        chip: addr ? { text: addr.textContent, lines: addr.getClientRects().length, set: win.getComputedStyle(addr).backgroundColor !== clear } : null,
        dot: win.getComputedStyle(card(), "::before").backgroundColor !== clear,
        whole: line.scrollHeight <= line.clientHeight + 1,
        top: close.top < watch.top && text.top < watch.top && watch.top >= text.bottom - 1,
        right: watch.right <= stop.left && Math.abs(stop.right - close.right) < 1 && stop.right <= box.right,
        buttons: [".zenius-arrival-watch", ".zenius-arrival-stop"].every(s => q(s).scrollWidth <= q(s).clientWidth),
      };
      res.width = Math.round(box.width);
      res.lines = Math.round(text.height / 18);
      card().querySelector('button[aria-label="Dismiss"]').click();
      res.dismissed = !card() && !win.SidebarController.isOpen;
      ms(300);
      start("desk/t2", "", "another one");
      await S.until(() => card());
      res.gone = !!(await S.until(() => !card(), 5000));
      ms(60000);
      const c = start("studio/t9", "watch me", "watch this one");
      await S.until(() => card());
      [...card().querySelectorAll("button")].find(b => b.textContent === "Watch").click();
      await S.until(() => win.SidebarController.isOpen && win.ucAgentSidebar.currentTask === c);
      res.watched = { open: win.SidebarController.isOpen, mode: win.ucAgentSidebar.mode, shown: win.ucAgentSidebar.currentTask === c, gone: !card() };
      return res;
    } finally {
      cleanUp();
    }
  `);
  const text = `Task from ${iso("nightly check")} on ${iso("devbox/t5")}`;
  assert.deepEqual(out, {
    text,
    label: text,
    buttons: ["Watch", "Stop", "✕"],
    over: out.over === "zenius-strip-row" ? "zenius-strip-row" : "zen-sidebar-foot-buttons",
    moved: false,
    look: { chip: { text: "devbox/t5", lines: 1, set: true }, dot: true, whole: true, top: true, right: true, buttons: true },
    width: out.width,
    lines: out.lines,
    dismissed: true,
    gone: true,
    watched: { open: true, mode: "work", shown: true, gone: true },
  });
  assert.ok(["zenius-strip-row", "zen-sidebar-foot-buttons"].includes(out.over), out.over);
  t.diagnostic(`the arrival card over the strip: ${out.width} px wide, its text in ${out.lines} lines`);
});

// The sidebar's look for a remote task's source line and its arrival card.
test("a remote task's look: its address is a chip, with the text unchanged, over its question, on its live card, on its arrival card and on its directory row; the arrival card lines up with the question box, its text and ✕ on top, Watch and Stop under them on the right", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const doc = S.panelDoc();
    const view = doc.defaultView;
    const R = el => el.getBoundingClientRect();
    // The address's chip in a source line: its text, and a background of its own.
    const chip = (line, cls, w = view) => {
      const a = line?.querySelector("." + cls);
      return a ? { text: a.textContent, set: w.getComputedStyle(a).backgroundColor !== "rgba(0, 0, 0, 0)", line: line.textContent } : null;
    };
    Services.prefs.setIntPref("uc.agent-sidebar.arrival-ms", 60000);
    const conv = A.createTask({ source: "remote" });
    conv.remote = { address: "devbox/t5", label: "nightly check" };
    const card = doc.getElementById("arrival");
    try {
      // As sidebar.start does: the task enters the directory, and the card comes.
      A.addTask(conv, "check the nightly build");
      await S.until(() => !card.hidden, 5000);
      await S.sleep(300);
      const c = R(card), box = R(doc.getElementById("box"));
      const text = R(doc.getElementById("arrival-text")), close = R(doc.getElementById("arrival-close"));
      const watch = R(doc.getElementById("arrival-watch")), stop = R(doc.getElementById("arrival-stop"));
      const res = {
        arrival: chip(doc.getElementById("arrival-text"), "addr"),
        card: {
          lined: Math.round(c.left) === Math.round(box.left) && Math.round(c.right) === Math.round(box.right),
          top: close.top < watch.top && text.top < watch.top && watch.top >= text.bottom - 1,
          right: watch.right <= stop.left && Math.abs(stop.right - close.right) < 1,
        },
      };
      doc.getElementById("arrival-close").click();
      // Its question and its live card.
      g.showTask(conv);
      A.send(conv, { question: "SCENARIO:weather", source: "remote" }).catch(() => {});
      const live = doc.getElementById("live");
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "tool" && m.status === "completed") && !live.hidden, 60000);
      res.question = chip(doc.querySelector(".msg.user .src"), "addr");
      res.live = chip(doc.getElementById("live-src"), "addr");
      // Its row in the directory.
      g.toggleDirectory();
      const drawer = V.drawer();
      const row = () => V.row(conv.uid);
      await S.until(() => drawer && !drawer.hidden && row(), 5000);
      res.row = chip(row().querySelector(".asb-dir-src"), "asb-dir-addr", win);
      g.closeDirectory();
      return res;
    } finally {
      Services.prefs.clearUserPref("uc.agent-sidebar.arrival-ms");
      const rec = A.zenRecord(conv);
      if (rec) {
        try { A.zeniusUI()?.stopByUser(rec); } catch {}
        for (const t of A.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(t, { animate: false });
      }
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  const from = `From ${iso("nightly check")} on ${iso("devbox/t5")}`;
  const set = line => ({ text: "devbox/t5", set: true, line });
  assert.deepEqual(out.arrival, set(`Task ${from.replace("From", "from")}`), "the arrival card");
  assert.deepEqual(out.card, { lined: true, top: true, right: true }, "the arrival card's layout");
  assert.deepEqual(out.question, set(from), "over its question");
  assert.deepEqual(out.live, set(from), "on its live card");
  assert.deepEqual(out.row, set(from), "on its directory row");
});
