// Ctrl+Tab in Zen's recently used order after a restart with a task open
// (modules/ctrltab.sys.mjs; the shared setup is in restart-lib.mjs). Zen
// builds each window's list anew then, by the times the session kept: an
// agent's tab the user hasn't used still goes last. And agents' tabs in a Zen
// without ctrlTab, which takes a fresh start too. tests/ux/ctrltab.test.mjs has
// the rest.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { RECENTLY_USED, ctrlTabHelpers } from "../lib/ctrl-tab.mjs";
import { h, removeAgentWork, restart, startRestart, stopRestart, task, userGoesHome } from "./restart-lib.mjs";

/** On, or Zen's Ctrl+Tab leaves out the tabs a restart hasn't loaded yet. */
const SHOW_PENDING = "zen.ctrlTab.show-pending-tabs";

let home;
before(async () => {
  await startRestart();
  home = (await h.call("dev.viewState")).windows[0].activeWorkspace;
});

after(async () => {
  await h?.chrome(`arg.forEach(name => Services.prefs.clearUserPref(name)); return true;`, [RECENTLY_USED, SHOW_PENDING]).catch(() => {});
  await stopRestart();
});

test("in the Agents Space after a restart, a quick Ctrl+Tab goes to the tab the user used last, not to an agent's opened since", async () => {
  const chrome = code => h.chrome(`${ctrlTabHelpers(home)}${code}`);
  const { space } = await task("restart ctrltab", ["/api/text?2", "/api/text?3"]);
  const [p1, p2, p3, p4] = ["p1", "p2", "p3", "p4"].map(label => `${label} of task ${space}`);
  try {
    await chrome(`await show(0, ctx.spaces.agentsSpace.uuid); await visit(${JSON.stringify(p2)}, ${JSON.stringify(p3)}); return true;`);
    await h.call("pages.new", { space, url: `${h.base}/api/text?4` });
    await restart({
      "browser.startup.page": 3,
      "zen.workspaces.continue-where-left-off": true,
      [RECENTLY_USED]: true,
      [SHOW_PENDING]: true,
    });
    // They were on p3 when Zen quit, and never left it: used all the same.
    const { listed, unused, went } = await chrome(`
      await settled();
      const { isUnused } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/pages.sys.mjs");
      const listed = list();
      return { listed, unused: listed.filter(name => isUnused(tabNamed(name))), went: await ctrlTab() };
    `);
    assert.deepEqual({ listed, unused, went }, { listed: [p3, p2, p4, p1], unused: [p4, p1], went: `${p2}, away` });
  } finally {
    await userGoesHome().catch(() => {});
    await h.remove(space).catch(() => {});
  }
});

test("in a Zen that no longer has ctrlTab, agents open tabs all the same, and a window registers whole", async () => {
  // Zenius's part loads with an agent's first tab, or at a start with agent work: neither here.
  await removeAgentWork();
  await restart({ "browser.startup.page": 0 });
  // Zen's own windows need ctrlTab to start and to close, and have it then.
  const loaded = await h.chrome(`
    win.testCtrlTab = win.ctrlTab;
    win.ctrlTab = undefined;
    return Cu.isESModuleLoaded("chrome://userscripts/content/zenius/modules/ctrltab.sys.mjs");
  `);
  assert.equal(loaded, false, "the premise: no agent has opened a tab yet");
  let space;
  try {
    space = await h.space("no ctrlTab");
    const { label } = await h.call("pages.new", { space });
    const unused = await h.chrome(`${ctrlTabHelpers(home)}
      const { isUnused } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/pages.sys.mjs");
      const w = win.OpenBrowserWindow();
      const started = subject => {
        if (subject === w) {
          Services.obs.removeObserver(started, "browser-delayed-startup-finished");
          w.testCtrlTab = w.ctrlTab;
          w.ctrlTab = undefined;
        }
      };
      Services.obs.addObserver(started, "browser-delayed-startup-finished");
      try {
        const copy = () => tabNamed(${JSON.stringify(`${label} of task ${space}`)}, 1);
        await until(() => w.gBrowser?.addTab.name === "zeniusAddTab" && copy());
        const before = isUnused(copy());
        // Past Ctrl+Tab's part, a window's registration follows the user's selections: the tab they come to is used.
        w.gBrowser.selectedTab = copy();
        await until(() => !isUnused(copy()));
        return before;
      } finally {
        w.ctrlTab = w.testCtrlTab;
        w.close();
      }
    `);
    assert.equal(unused, true, "the premise: they hadn't been on it");
    assert.deepEqual(h.instanceLog(/ctrltab\.sys\.mjs/), [], "none of it fails, not even caught");
  } finally {
    await h.chrome(`win.ctrlTab = win.testCtrlTab; return true;`);
    if (space) await h.remove(space).catch(() => {});
  }
});
