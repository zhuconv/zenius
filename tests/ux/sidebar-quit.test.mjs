// A read of an agent's models for the sidebar's picker (AgentService's
// learnOptions) that Zen's end cuts short. Gemini's runs in a home of its own
// in the profile, with a copy of the user's sign-in: Zen's quit takes that
// home and the agent's process with it, and waits for no answer of the
// agent's; after a crash the next start takes the home. The agent is the mock
// agy, which holds its answer until the test lets it go. Each test quits or
// kills this suite's dev Zen (scripts/zen-dev.sh) and starts it again.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect } from "../../scripts/lib/rpc.mjs";
import { killDevZen } from "../lib/dev-zen.mjs";
import { geminiAgent, SIGN_IN } from "../observe/sidebar/agy.mjs";

const DEV = new URL("../../scripts/zen-dev.sh", import.meta.url).pathname;
const SERVICE = "const A = win.ucAgentSidebar.AgentService;";
const instance = process.env.ZENIUS_INSTANCE;

let client;
let dir;
let hold; // while this file is there, the mock agy doesn't answer session/new
let agy;
let home; // the read's Gemini home

const chrome = (code, arg) => client.call("dev.evalChrome", { code: `${SERVICE}\n${code}`, arg });
const zenDev = command => execFileSync(DEV, [instance, command], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const connected = async () => {
  client = await connect(instance, { callTimeout: 60000 });
  assert.ok(await until(() => client.call("dev.evalChrome", { code: "return !!win.ucAgentSidebar?.AgentService?.base;" })), "the sidebar's service runs");
};
async function until(fn, ms = 30000) {
  for (const end = Date.now() + ms; ; await new Promise(resolve => setTimeout(resolve, 50))) {
    if (await fn()) {
      return true;
    }
    if (Date.now() > end) {
      return false;
    }
  }
}

before(async () => {
  if (!instance) {
    throw new Error("ZENIUS_INSTANCE is not set; run tests/ux/run.sh");
  }
  await connected();
  dir = mkdtempSync(join(tmpdir(), "zen-ux-quit-"));
  hold = join(dir, "hold");
  agy = geminiAgent(dir, "agy", { MOCK_AGY_HOLD: hold });
  mkdirSync(join(dir, "sign-in"));
  for (const [name, text] of Object.entries(SIGN_IN)) {
    writeFileSync(join(dir, "sign-in", name), text);
  }
  home = join(await chrome(`return PathUtils.profileDir;`), "agent-sidebar-gemini", "models");
});

after(async () => {
  rmSync(hold, { force: true });
  // zen-dev.sh gives the profile its agents' pref back at each start.
  await chrome(
    `Services.prefs.clearUserPref("uc.agent-sidebar.gemini-sign-in");
     await IOUtils.remove(PathUtils.join(PathUtils.profileDir, "agent-sidebar-gemini"), { recursive: true, ignoreAbsent: true });
     return true;`
  ).catch(() => {});
  client?.close();
  rmSync(dir, { recursive: true, force: true });
});

const started = () => readFileSync(agy.log, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(e => e.event === "start");
const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The copies of the sign-in in the read's home. */
const signIns = () => (existsSync(home) ? readdirSync(join(home, "antigravity-cli")).filter(name => name.startsWith("antigravity-oauth-token")) : []);

/** Zen reads Gemini's models, in a session the mock has opened and not yet answered for: the read's process. */
async function readHeld() {
  writeFileSync(hold, "");
  await chrome(
    `Services.prefs.setStringPref("uc.agent-sidebar.config", arg.config);
     Services.prefs.setStringPref("uc.agent-sidebar.gemini-sign-in", arg.theirs);
     await A.loadConfig();
     A.learnOptions("gemini");
     return true;`,
    { config: agy.config, theirs: join(dir, "sign-in") }
  );
  const sessions = join(home, "antigravity-cli", "conversations");
  assert.ok(await until(() => existsSync(sessions) && readdirSync(sessions).length === 1), "the read's session");
  assert.deepEqual(signIns(), Object.keys(SIGN_IN), "the premise: the read's home has a copy of the sign-in");
  return started().at(-1).pid;
}

test("Zen quits in a read of Gemini's models: the read's process stops and its home goes, with the copy of the sign-in, before Zen is gone, and Zen doesn't wait for the agent's answer", async () => {
  const pid = await readHeld();
  client.close();
  const quit = Date.now();
  const said = zenDev("quit");
  const down = { ms: Date.now() - quit, home: existsSync(home), agent: alive(pid) };
  zenDev("start");
  await connected();
  // zen-dev.sh itself stops a Zen that hasn't quit in 15 s, and says so.
  assert.match(said, / quit$/m);
  assert.deepEqual({ home: down.home, agent: down.agent }, { home: false, agent: false }, `with Zen down, after ${down.ms} ms`);
});

test("Zen crashes in a read of Gemini's models: the read's home stays, with the copy of the sign-in, and the next start takes it, with no read of its own", async () => {
  await readHeld();
  client.close();
  await killDevZen(instance);
  const left = signIns();
  zenDev("start");
  await connected();
  assert.deepEqual(left, Object.keys(SIGN_IN), "the premise: a crash leaves it");
  assert.ok(await until(() => !existsSync(home), 10000), "gone at the start");
  assert.equal(started().length, 2, "one process for each test's read");
});
