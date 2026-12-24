// Quit and update for a public release that zenius's own check has ready
// (modules/updatecheck.sys.mjs): the cases of ./update-quit-cases.mjs, with
// Zen's real quit. The marker is zenius's own, <home>/update/click-<id>.json,
// and Zen's quit starts the release's own script (modules/updaterun.sys.mjs),
// which is a stand-in here (tests/fixtures/releases.mjs). Then the quits at
// which nothing may install, whatever is on offer.
//
// The check is the test's own, on a home of its own and against the tests'
// GitHub (./update-lib.mjs). It's in the service's place, so Zen's quit ends
// it as it does the service's. The Node on record is the one these tests run
// on: the click asks it and its npm, as a user's click does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import {
  badge,
  CHECK,
  chrome,
  CLICK,
  clickOf,
  freshGitHub,
  h,
  handNode,
  helpers,
  installs,
  knowing,
  newHome,
  row,
  runs,
  setPref,
  start,
  startUpdates,
  stopUpdates,
  T0,
  TOLD,
} from "./update-lib.mjs";
import { quitCases } from "./update-quit-cases.mjs";

/** Longer than a request to quit may stay without a question or a quit. */
const BUSY_MS = 1500;

let home;
/** The check takes the service's place. */
const asService = () => chrome(`service.updateCheck = P.__check; return true;`);

const quit = quitCases({
  name: "a public release",
  version: "0.4.0",
  holds: { reopen: true },
  click: () => clickOf(home),
  // The last thing that a look asks is the Node on record.
  holdLook: `
    const { release } = P.__check;
    const { tools } = release;
    release.tools = signal => {
      release.tools = tools;
      return new Promise(resolve => {
        P.__look = async () => {
          const found = await tools(signal);
          P.__looked = true;
          resolve(found);
        };
      });
    };`,
  async connect() {
    await startUpdates();
    return h;
  },
  /** zenius 0.3.0 runs, 0.4.0 is out, and its files are on disk. */
  async offer() {
    // The prefs too: each start of a dev Zen turns the check off.
    await freshGitHub();
    home = newHome(TOLD);
    // As scripts/release-install.sh records it.
    mkdirSync(join(home, "agents"));
    symlinkSync(execFileSync("/bin/sh", ["-c", "command -v node"], { encoding: "utf8" }).trim(), join(home, "agents", "node"));
    assert.deepEqual(await start({ home, ownTools: true }), badge("0.4.0"));
    assert.equal(await row(), CLICK("0.4.0"));
    await asService();
  },
  async installs() {
    const all = await installs(home);
    for (const { job } of helpers(home)) {
      assert.equal(job.node, dirname(readlinkSync(join(home, "agents", "node"))), "the install has the Node on record");
    }
    return all;
  },
  afterRestart: () => assertNothingInstalled("Zen starts again by itself"),
  close: stopUpdates,
});

/** Zen's quit is over and started no install, for this reason. Nothing tells of a click any more, and the release's files stay. */
async function assertNothingInstalled(why) {
  assert.deepEqual(await installs(home), []);
  assert.equal(h.instanceLog(/doesn't install at this quit, since /).at(-1)?.split(", since ")[1], why);
  assert.equal(clickOf(home), null);
  assert.equal(readdirSync(join(home, "update")).filter(name => /^0\.4\.0-[0-9a-f]{8}$/.test(name)).length, 1);
}

test("Zen is busy for a while before it asks about a download, as they quit it while the click looks: a yes still makes that quit the click's", async t => {
  t.after(quit.startAfresh);
  await quit.offer();
  await quit.startDownload();
  // Zen tells its newest observer of a quit first. The click adds its own at
  // the press, so this one hears after it. The one that asks about downloads
  // is there since the download began, so this one hears before it.
  await quit.chrome(
    `Services.obs.addObserver({
       observe() {
         log("test: Zen is busy from " + Date.now());
         for (const end = Date.now() + arg; Date.now() < end; );
         log("test: Zen is busy until " + Date.now());
       },
     }, "quit-application-requested");
     return true;`,
    BUSY_MS
  );
  const at = await quit.pressAndHold();
  await quit.quitZen();
  await quit.assertAsked("downloads");
  const [from, until] = h.instanceLog(/test: Zen is busy (from|until) \d+$/).map(line => Number(line.split(" ").at(-1)));
  assert.ok(until - from >= BUSY_MS, `it was, for ${until - from} ms, before the question came`);
  await quit.letGo();
  await quit.assertClickWaits("downloads", at);
  t.diagnostic(`answered ${await quit.answer("downloads", "accept")}`);
  await quit.assertClicksQuit(at);
});

test("Zen restarts with the release on offer, and another time it quits while its own update waits: nothing installs", async t => {
  t.after(quit.startAfresh);
  await quit.offer();
  await quit.zenRestarts(t, () => assertNothingInstalled("Zen starts again by itself"));

  await quit.offer();
  // Zen's own update came since the last pass, which would have taken the offer away.
  await chrome(`P.__check.zenUpdateWaits = async () => true; return true;`);
  await quit.quitZen();
  await quit.assertEnds();
  await assertNothingInstalled("Zen's own update waits for its next start");
});

test("the check turned off while a page asks about the click's quit: Zen quits as they leave it, and nothing installs", async t => {
  t.after(quit.startAfresh);
  await quit.offer();
  await quit.openPage();
  await quit.press();
  await quit.assertAsked("page");
  await setPref(CHECK, false);
  t.diagnostic(`answered ${await quit.answer("page", "accept")}`);
  await quit.assertEnds();
  await assertNothingInstalled("the check is turned off");
});

test("an installer's waiter offers its release while a page asks about the click's quit: the waiter alone installs, and leaves Zen closed", async t => {
  t.after(quit.startAfresh);
  await quit.offer();
  await quit.openPage();
  await quit.press();
  await quit.assertAsked("page");
  // The waiter's files are in this home, as a user's has both.
  await chrome(`P.home = arg; return true;`, home);
  writeFileSync(join(home, "update", "pending.json"), JSON.stringify({ version: "99.0.0", since: 1 }));
  const { shown } = await h.call("update.offer", { version: "99.0.0" });
  assert.ok(["prompt", "badge"].includes(shown), shown);
  t.diagnostic(`answered ${await quit.answer("page", "accept")}`);
  await quit.assertEnds();
  await assertNothingInstalled("an installer's waiter brings this home its releases");
  // Zen's end is all the waiter waits for, and it opens Zen again only for a click on its own release.
  assert.equal(existsSync(join(home, "update", "quit.json")), false);
});

test("Zen's quit kills a Node that's being asked, whatever it makes of a gentler signal", async t => {
  await freshGitHub();
  home = await knowing("0.4.0", T0);
  const node = handNode(home, "trap '' TERM", "exec sleep 120");
  t.after(node.end);
  // This call waits for that Node too, and Zen may be gone before it answers.
  start({ home, at: T0 + 1, ownTools: true }).catch(() => {});
  await h.until(() => node.starts().length === 1, 20000);
  await asService();
  const [pid] = node.starts();
  assert.equal(runs(pid), true);
  await h.restart();
  await h.until(() => !runs(pid)).catch(() => {});
  assert.equal(runs(pid), false, "it had two minutes to go");
});
