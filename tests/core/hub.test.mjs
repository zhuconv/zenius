// The hub's socket (the core; PROTOCOL.md, "Hub"): its folder and mode, the
// key file's rules, hub.auth first, the errors after it, the agents' socket
// without hub.*, a task's steps and their events, and Stop for a task the
// sidebar doesn't drive. This suite's Zen has no agent sidebar, so the
// sidebar's methods say it's unavailable here; peek, chat, reply and a
// sidebar task's Stop are in tests/ux/hub.test.mjs, with the mock agents.
//
// The key file is this run's own: run.sh gives the Zen a scratch zenius home,
// and guardZeniusHome refuses any other.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { HUB_METHODS as METHODS, hubConnect, hubReady, rawConnect } from "../lib/hub-client.mjs";
import { guardZeniusHome } from "../lib/scratch-home.mjs";
import { setup, sleep } from "./lib.mjs";

const ZHOME = guardZeniusHome(process.env, "tests/core/hub.test.mjs");
const DIR = join(ZHOME, "hub");
const KEY = join(DIR, "key");
const HUB = "chrome://userscripts/content/zenius/modules/hub.sys.mjs";

let h;
let socket;
/** Every key a test wrote: none may reach the log. */
const keys = [];
const made = [];

before(async () => {
  h = await setup();
  socket = join(DIR, `${h.instance}.sock`);
  await hubReady(socket);
});

after(async () => {
  // Each task ends leaving nothing in the Agents Space, which goes only once
  // it's empty (tests/core/i1.test.mjs waits for that). The one hub.stop
  // ended is the user's, with its tabs: claimed back first, as
  // tests/core/feed.test.mjs does.
  for (const space of made) {
    try {
      await h?.call("spaces.finish", { space, keep: [] });
    } catch (e) {
      if (e.code === "ZEN_TASK_SPACE_INACTIVE") {
        await h.claim(space).catch(() => {});
        await h.call("spaces.finish", { space, keep: [] }).catch(() => {});
      }
    }
  }
  rmSync(KEY, { force: true, recursive: true });
  await h?.close();
});

const mode = path => statSync(path).mode & 0o777;
const newKey = () => {
  const key = randomBytes(32).toString("base64url");
  keys.push(key);
  return key;
};

/** The key file, as the hub's setup writes it: `text` at `fileMode`. */
function writeKey(text, fileMode = 0o600) {
  rmSync(KEY, { force: true, recursive: true });
  writeFileSync(KEY, text, { mode: fileMode });
  chmodSync(KEY, fileMode);
}

const hub = key => hubConnect(socket, key);

/**
 * hub.auth with `key` on a new connection: the error's code and, with
 * `close`, whether zenius then closed the connection. It ends the connection
 * as it ends any (Connection.end): the client has the error first, then the
 * close comes when the client closes its side, or 5 s later. So only a case
 * of each kind waits for it.
 */
async function refused(key, { close = false } = {}) {
  const c = await rawConnect(socket);
  try {
    await c.next(f => f.event === "hello");
    const e = await c.call("hub.auth", { key }).then(
      () => null,
      error => error
    );
    return close ? { code: e?.code ?? "ok", closed: e ? await c.closed() : false } : (e?.code ?? "ok");
  } finally {
    c.close();
  }
}

const zenLog = () => readFileSync(join(homedir(), ".zenius-dev", "logs", `${h.instance}.log`), "utf8");

test("the hub's socket is its own: 0600 in a 0700 folder, with the hello of the agents' socket, and its module loads at its first frame; a first frame that isn't hub.auth gets ZEN_HUB_UNAUTHORIZED and the connection closes", async () => {
  // A hello alone (the before hook's) loads nothing (I4).
  assert.equal(await h.chrome(`return Cu.isESModuleLoaded(${JSON.stringify(HUB)});`), false);
  assert.equal(mode(socket), 0o600);
  assert.equal(mode(DIR), 0o700);
  assert.ok(lstatSync(socket).isSocket());
  const key = newKey();
  writeKey(key);
  // Any method first, a hub method or not, and on a dev Zen dev.* too.
  for (const [i, method] of ["hub.steps", "dev.evalChrome", "spaces.list"].entries()) {
    const c = await rawConnect(socket);
    try {
      const hello = await c.next(f => f.event === "hello");
      assert.equal(hello.params.instance, h.instance);
      assert.equal(typeof hello.params.runtimeVersion, "string");
      c.send({ id: 1, method, params: { space: 1, code: "return 1" } });
      // A frame right behind it never runs.
      c.send({ id: 2, method: "hub.auth", params: { key } });
      assert.equal((await c.next(f => f.id === 1)).error.code, "ZEN_HUB_UNAUTHORIZED", method);
      if (i === 0) {
        assert.equal(await c.closed(), true, method);
      } else {
        await sleep(200);
      }
      assert.equal(c.frames.some(f => f.id === 2), false, method);
    } finally {
      c.close();
    }
  }
  assert.equal(await h.chrome(`return Cu.isESModuleLoaded(${JSON.stringify(HUB)});`), true);
  // A first line that isn't a JSON object: the usual error, then the refusal and the close.
  for (const [i, line] of ["not json", "[1, 2]"].entries()) {
    const c = await rawConnect(socket);
    try {
      await c.next(f => f.event === "hello");
      c.send(line);
      assert.equal((await c.next(f => f.error?.code === "ZEN_INVALID_ARGUMENT")).id, null);
      assert.equal((await c.next(f => f.error?.code === "ZEN_HUB_UNAUTHORIZED")).id, null);
      if (i === 0) {
        assert.equal(await c.closed(), true);
      }
    } finally {
      c.close();
    }
  }
});

test("the key file's rules: none, a link, a folder, group or other bits, over 1 KB, too short or long, or a character outside 0x21-0x7e turn the hub off (ZEN_HUB_OFF, then the close); one trailing newline is no part of the key", async () => {
  const key = newKey();
  const elsewhere = join(ZHOME, "hub-key-elsewhere");
  writeFileSync(elsewhere, key, { mode: 0o600 });
  try {
    const LINK = "the key file is a link";
    const MODE = "the key file's mode lets group or others read or write it";
    const LENGTH = "the key isn't 32 to 256 characters long";
    const CHARACTER = "the key has a character that isn't printable ASCII (0x21 to 0x7e)";
    /** @type {[string, () => void][]} the log's reason, and the file that makes it */
    const cases = [
      ["there is no key file", () => rmSync(KEY, { force: true, recursive: true })],
      [
        LINK,
        () => {
          rmSync(KEY, { force: true, recursive: true });
          symlinkSync(elsewhere, KEY);
        },
      ],
      [
        "the key file isn't a regular file",
        () => {
          rmSync(KEY, { force: true, recursive: true });
          mkdirSync(KEY, { mode: 0o700 });
        },
      ],
      [MODE, () => writeKey(key, 0o640)],
      [MODE, () => writeKey(key, 0o602)],
      ["the key file is over 1 KB", () => writeKey(`${key}${"a".repeat(1100)}`)],
      [LENGTH, () => writeKey(key.slice(0, 31))],
      [LENGTH, () => writeKey("k".repeat(257))],
      [CHARACTER, () => writeKey(`${key.slice(0, 20)} ${key.slice(20)}`)],
      [CHARACTER, () => writeKey(`${key}\n\n`)],
      [CHARACTER, () => writeKey(`${key}\r\n`)],
      [CHARACTER, () => writeKey(`${key.slice(0, 40)}\u00e9`)],
    ];
    for (const [i, [why, make]] of cases.entries()) {
      make();
      if (i === 0) {
        assert.deepEqual(await refused(key, { close: true }), { code: "ZEN_HUB_OFF", closed: true }, why);
      } else {
        assert.equal(await refused(key), "ZEN_HUB_OFF", why);
      }
    }
    // The bounds themselves, and one trailing newline.
    for (const good of [`${key}\n`, "k".repeat(32), "~".repeat(256), "!".repeat(255) + "\n"]) {
      writeKey(good);
      const c = await hub(good.replace(/\n$/, ""));
      c.close();
    }
    // The log says why the hub was off, and never the key.
    const log = zenLog();
    for (const why of new Set(cases.map(([reason]) => reason))) {
      assert.ok(log.includes(`hub: off, since ${why}`), why);
    }
    assert.match(log, /rpc hub\.auth [\d.]+ms ZEN_HUB_OFF \(hub socket\)/);
    assert.match(log, /rpc hub\.auth [\d.]+ms ok \(hub socket\)/);
  } finally {
    rmSync(elsewhere, { force: true });
  }
});

test("a wrong key gets ZEN_HUB_UNAUTHORIZED and the close; a new key or a removed file counts from the next connection on, and a connection already in stays in; one hub.auth per connection: another, sent later or right behind the first, gets ZEN_UNSUPPORTED without a read of the key file, and the connection stays", async () => {
  const first = newKey();
  writeKey(first);
  assert.deepEqual(await refused(newKey(), { close: true }), { code: "ZEN_HUB_UNAUTHORIZED", closed: true });
  for (const wrong of [first.slice(0, -1), `${first}x`, first.toUpperCase(), "", 42, null, ["a"], { key: first }]) {
    assert.equal(await refused(wrong), "ZEN_HUB_UNAUTHORIZED", JSON.stringify(wrong));
  }
  const c1 = await hub(first);
  try {
    const second = newKey();
    writeKey(second);
    assert.equal(await refused(first), "ZEN_HUB_UNAUTHORIZED");
    const c2 = await hub(second);
    c2.close();
    // c1 came in with the old key, and stays in.
    assert.deepEqual(await c1.call("hub.unwatch", { space: 1 }), { ok: false });
    rmSync(KEY);
    assert.equal(await refused(second), "ZEN_HUB_OFF");
    assert.deepEqual(await c1.call("hub.unwatch", { space: 1 }), { ok: false });
    // One hub.auth per connection: again, on a connection that's in, it's
    // ZEN_UNSUPPORTED whatever its key, and the connection stays. zenius
    // doesn't read the key file for it: with none there, a read would say
    // the hub is off.
    const offs = () => zenLog().split("hub: off, since").length;
    const offsBefore = offs();
    for (const again of [second, first, "not a key"]) {
      await assert.rejects(c1.call("hub.auth", { key: again }), e => e.code === "ZEN_UNSUPPORTED", again);
    }
    assert.deepEqual(await c1.call("hub.unwatch", { space: 1 }), { ok: false });
    assert.equal(offs(), offsBefore, "a second hub.auth read the key file");
    assert.match(zenLog(), /rpc hub\.auth [\d.]+ms ZEN_UNSUPPORTED \(hub socket\)/);
  } finally {
    c1.close();
  }
  // Frames sent right behind hub.auth wait for it: they run once it let the
  // connection in, in order, and never after a refusal.
  const key = newKey();
  writeKey(key);
  for (const [given, runs] of [
    [key, true],
    [first, false],
  ]) {
    const c = await rawConnect(socket);
    try {
      await c.next(f => f.event === "hello");
      c.write(
        [
          { id: 1, method: "hub.auth", params: { key: given } },
          { id: 2, method: "hub.unwatch", params: { space: 1 } },
          { id: 3, method: "hub.unwatch", params: { taskId: "nothing" } },
        ]
          .map(f => `${JSON.stringify(f)}\n`)
          .join("")
      );
      const auth = await c.next(f => f.id === 1);
      if (runs) {
        assert.deepEqual(auth.result, { ok: true, methods: METHODS });
        await c.next(f => f.id === 3);
        assert.deepEqual(
          c.frames.filter(f => f.id).map(f => [f.id, f.result]),
          [
            [1, { ok: true, methods: METHODS }],
            [2, { ok: false }],
            [3, { ok: false }],
          ]
        );
      } else {
        assert.equal(auth.error.code, "ZEN_HUB_UNAUTHORIZED");
        assert.equal(await c.closed(), true);
        assert.deepEqual(c.frames.filter(f => f.id).map(f => f.id), [1]);
      }
    } finally {
      c.close();
    }
  }
  // A second hub.auth sent behind the first waits for it, then gets
  // ZEN_UNSUPPORTED as any other method the socket doesn't have, and the
  // connection stays in.
  const c = await rawConnect(socket);
  try {
    await c.next(f => f.event === "hello");
    c.write(
      [
        { id: 1, method: "hub.auth", params: { key } },
        { id: 2, method: "hub.auth", params: { key } },
        { id: 3, method: "hub.unwatch", params: { space: 1 } },
      ]
        .map(f => `${JSON.stringify(f)}\n`)
        .join("")
    );
    await c.next(f => f.id === 3);
    assert.deepEqual(
      c.frames
        .filter(f => f.id)
        .map(f => [f.id, f.result ?? f.error.code])
        .sort((a, b) => a[0] - b[0]),
      [
        [1, { ok: true, methods: METHODS }],
        [2, "ZEN_UNSUPPORTED"],
        [3, { ok: false }],
      ]
    );
  } finally {
    c.close();
  }
  const log = zenLog();
  for (const k of keys) {
    assert.equal(log.includes(k), false, "a key reached the log");
  }
});

test("after hub.auth, any other method gets ZEN_UNSUPPORTED, the agents' and dev.* included; params that don't fit get ZEN_INVALID_ARGUMENT; without the sidebar, its methods say so", async () => {
  const key = newKey();
  writeKey(key);
  const c = await hub(key);
  try {
    for (const method of ["browser.methods", "spaces.list", "dev.evalChrome", "selfcheck.run", "sidebar.list", "hub.nothing", "hub.auth2", "__proto__", "constructor", "toString"]) {
      await assert.rejects(c.call(method, { code: "return 1" }), e => e.code === "ZEN_UNSUPPORTED", method);
    }
    c.send({ id: "nomethod" });
    assert.equal((await c.next(f => f.id === "nomethod")).error.code, "ZEN_INVALID_ARGUMENT");
    const invalid = [
      ["hub.steps", []],
      ["hub.steps", { space: "1" }],
      ["hub.steps", { space: -1 }],
      ["hub.steps", { space: 1.5 }],
      ["hub.steps", { space: 1, watch: "yes" }],
      ["hub.peek", { space: 1, width: 159 }],
      ["hub.peek", { space: 1, width: 1025 }],
      ["hub.peek", { space: 1, width: 480.5 }],
      ["hub.list", []],
      ["hub.list", { since: -1 }],
      ["hub.list", { since: "1" }],
      ["hub.list", { watch: "yes" }],
      ["hub.chat", {}],
      ["hub.chat", { taskId: "a", space: 1 }],
      ["hub.chat", { taskId: "" }],
      ["hub.chat", { chatId: "" }],
      ["hub.chat", { chatId: 1 }],
      ["hub.chat", { chatId: "a", taskId: "a" }],
      ["hub.chat", { chatId: "a", space: 1 }],
      ["hub.chat", { chatId: "a", watch: "yes" }],
      ["hub.reply", { taskId: "a" }],
      ["hub.reply", { taskId: "a", text: "  \n" }],
      ["hub.reply", { taskId: "a", text: "\u00e9".repeat(4097) }],
      ["hub.reply", { chatId: "a" }],
      ["hub.reply", { chatId: "a", text: "  \n" }],
      ["hub.reply", { chatId: "a", text: "\u00e9".repeat(4097) }],
      ["hub.reply", { chatId: "a", taskId: "a", text: "hello" }],
      ["hub.reply", { space: 1, text: "hello" }],
      ["hub.continue", {}],
      ["hub.continue", { chatId: "" }],
      ["hub.continue", { chatId: 1 }],
      ["hub.continue", { taskId: "a" }],
      ["hub.stop", {}],
      // A Chat has no Stop, steps or picture from the phone: they take a task's space.
      ["hub.stop", { chatId: "a" }],
      ["hub.steps", { chatId: "a" }],
      ["hub.peek", { chatId: "a" }],
      ["hub.unwatch", {}],
      ["hub.unwatch", { list: false }],
      ["hub.unwatch", { list: 1 }],
      ["hub.unwatch", { list: true, space: 1 }],
      ["hub.unwatch", { chatId: "" }],
      ["hub.unwatch", { chatId: "a", taskId: "a" }],
    ];
    for (const [method, params] of invalid) {
      await assert.rejects(c.call(method, params), e => e.code === "ZEN_INVALID_ARGUMENT", `${method} ${JSON.stringify(params)}`);
    }
    for (const [method, params] of [
      ["hub.peek", { space: 1 }],
      ["hub.list", {}],
      ["hub.list", { since: 1, watch: true }],
      ["hub.chat", { taskId: "a" }],
      ["hub.chat", { chatId: "a" }],
      ["hub.reply", { taskId: "a", text: "hello" }],
      ["hub.reply", { chatId: "a", text: "hello" }],
      ["hub.continue", { chatId: "a" }],
    ]) {
      await assert.rejects(
        c.call(method, params),
        e => e.code === "ZEN_SIDEBAR_UNAVAILABLE" && e.data?.reason === "no_sidebar",
        method
      );
    }
    // The connection stays in after each, and no list watch began.
    assert.deepEqual(await c.call("hub.unwatch", { space: 1 }), { ok: false });
    assert.deepEqual(await c.call("hub.unwatch", { list: true }), { ok: false });
    assert.deepEqual(await c.call("hub.unwatch", { chatId: "a" }), { ok: false });
  } finally {
    c.close();
  }
  // The log names a method the socket knows, never another one's text.
  const log = zenLog();
  assert.match(log, /rpc \(unknown method\) [\d.]+ms ZEN_UNSUPPORTED \(hub socket\)/);
  assert.doesNotMatch(log, /rpc (?:dev\.evalChrome|hub\.nothing|spaces\.list) [\d.]+ms ZEN_UNSUPPORTED \(hub socket\)/);
});

test("the agents' socket has no hub.* method", async () => {
  const registry = await h.call("dev.registry", {});
  assert.deepEqual(
    registry.filter(r => r.method.startsWith("hub.")).map(r => r.method),
    []
  );
  for (const method of ["hub.auth", ...METHODS]) {
    await assert.rejects(h.call(method, { key: "x".repeat(40), space: 1 }), e => e.code === "ZEN_UNSUPPORTED", method);
  }
});

test("hub.steps: a task's steps as the ring has them, then a hub.step event as each step begins and as it ends, with the same id; hub.unwatch ends them; a space zenius doesn't know is ZEN_HUB_NOT_FOUND", async () => {
  const key = newKey();
  writeKey(key);
  const space = await h.space("hub steps");
  made.push(space);
  const { label } = await h.call("pages.new", { space });
  const c = await hub(key);
  try {
    const listed = await c.call("hub.steps", { space });
    assert.equal(listed.space, space);
    const opened = listed.steps.find(s => s.method === "pages.new");
    assert.equal(opened?.outcome, "ok");
    assert.equal(opened.text, "Open a new tab");
    assert.deepEqual(await c.call("hub.steps", { space, watch: true }), await c.call("hub.steps", { space }));
    const url = `${h.base}/zoo/forms.html?token=SECRET`;
    await h.call("page.goto", { space, page: label, url });
    const begin = await c.next(f => f.event === "hub.step" && f.params.step.method === "page.goto" && f.params.step.outcome === "running");
    const end = await c.next(f => f.event === "hub.step" && f.params.step.id === begin.params.step.id && f.params.step.outcome !== "running");
    assert.equal(begin.params.space, space);
    assert.equal(end.params.step.outcome, "ok");
    assert.equal(typeof end.params.step.ms, "number");
    // The ring's privacy holds: a navigation shows its origin only.
    assert.equal(end.params.step.text, `Open ${new URL(h.base).origin}`);
    assert.doesNotMatch(JSON.stringify(c.frames), /SECRET|forms\.html/);
    // Watched again: one watch, one event each.
    await c.call("hub.steps", { space, watch: true });
    const before = c.frames.length;
    await h.call("page.reload", { space, page: label });
    await c.next((f, i) => i >= before && f.event === "hub.step" && f.params.step.method === "page.reload" && f.params.step.outcome !== "running");
    await sleep(300);
    assert.equal(c.frames.slice(before).filter(f => f.event === "hub.step").length, 2);
    assert.deepEqual(await c.call("hub.unwatch", { space }), { ok: true });
    assert.deepEqual(await c.call("hub.unwatch", { space }), { ok: false });
    const after = c.frames.length;
    await h.call("page.reload", { space, page: label });
    await sleep(500);
    assert.equal(c.frames.slice(after).filter(f => f.event === "hub.step").length, 0);
    await assert.rejects(c.call("hub.steps", { space: 987654 }), e => e.code === "ZEN_HUB_NOT_FOUND" && e.data?.space === 987654);
  } finally {
    c.close();
  }
});

test("hub.steps answers for a task alone: a call through the agents' socket that names a Space of the user's own, or no Space, and that its gate refuses, leaves its step in the ring, and hub.steps for that space is ZEN_HUB_NOT_FOUND, with watch too", async () => {
  const key = newKey();
  writeKey(key);
  const own = await h.userSpace("hub steps user");
  const ring = space => h.chrome(`return ChromeUtils.importESModule("chrome://userscripts/content/zenius/input/steps.sys.mjs").stepsOf(arg).length;`, space);
  const watches = () => h.chrome(`return ChromeUtils.importESModule(${JSON.stringify(HUB)}).Hub.watches.steps;`);
  const c = await hub(key);
  try {
    for (const space of [own, 987655]) {
      await assert.rejects(h.call("page.goto", { space, page: "p1", url: `${h.base}/zoo/forms.html` }), e => typeof e.code === "string");
      assert.ok((await ring(space)) > 0, `the refused call's step is in the ring (${space})`);
      const start = await watches();
      for (const params of [{ space }, { space, watch: true }]) {
        await assert.rejects(c.call("hub.steps", params), e => e.code === "ZEN_HUB_NOT_FOUND" && e.data?.space === space, JSON.stringify(params));
      }
      assert.equal(await watches(), start, "no watch on a space that isn't a task");
    }
  } finally {
    c.close();
  }
});

test("a connection watches at most 16 tasks' steps (ZEN_HUB_LIMIT), another connection has its own 16, and a closed connection's watches end", async () => {
  const watches = () => h.chrome(`return ChromeUtils.importESModule(${JSON.stringify(HUB)}).Hub.watches;`);
  const start = await watches();
  const key = newKey();
  writeKey(key);
  const spaces = [];
  for (let i = 0; i < 17; i++) {
    const space = await h.space("hub watch");
    made.push(space);
    spaces.push(space);
  }
  const c = await hub(key);
  const c2 = await hub(key);
  try {
    for (const space of spaces.slice(0, 16)) {
      await c.call("hub.steps", { space, watch: true });
    }
    // Watched again, it takes no new place.
    await c.call("hub.steps", { space: spaces[0], watch: true });
    await assert.rejects(
      c.call("hub.steps", { space: spaces[16], watch: true }),
      e => e.code === "ZEN_HUB_LIMIT" && e.data?.limit === "spaces" && e.data?.max === 16
    );
    // Without watch, any task's list.
    assert.equal((await c.call("hub.steps", { space: spaces[16] })).space, spaces[16]);
    await c2.call("hub.steps", { space: spaces[16], watch: true });
    assert.deepEqual(await c.call("hub.unwatch", { space: spaces[0] }), { ok: true });
    await c.call("hub.steps", { space: spaces[16], watch: true });
    assert.deepEqual(await watches(), { ...start, steps: start.steps + 17 });
    // Closed, its watches end: c2 still hears its own.
    c.close();
    const end = Date.now() + 5000;
    while ((await watches()).steps !== start.steps + 1 && Date.now() < end) {
      await sleep(50);
    }
    assert.deepEqual(await watches(), { ...start, steps: start.steps + 1 });
    const before = c2.frames.length;
    await h.call("pages.new", { space: spaces[16] });
    await c2.next((f, i) => i >= before && f.event === "hub.step" && f.params.space === spaces[16] && f.params.step.outcome !== "running");
    c2.close();
    const gone = Date.now() + 5000;
    while ((await watches()).steps !== start.steps && Date.now() < gone) {
      await sleep(50);
    }
    assert.deepEqual(await watches(), start);
  } finally {
    c.close();
    c2.close();
  }
});

test("hub.stop: a task the sidebar doesn't drive ends as the strip's Stop ends it, and its agent's next call says the user stopped it; again, stopped is false; a user's Space or an unknown id is ZEN_HUB_NOT_FOUND", async () => {
  const key = newKey();
  writeKey(key);
  const space = await h.space("hub stop");
  made.push(space);
  const { label } = await h.call("pages.new", { space });
  const c = await hub(key);
  try {
    assert.deepEqual(await c.call("hub.stop", { space }), { space, stopped: true });
    assert.equal(await h.chrome("return ctx.spaces.peek(arg).ownership;", space), "user");
    await assert.rejects(
      h.call("page.goto", { space, page: label, url: `${h.base}/zoo/forms.html` }),
      e => e.code === "ZEN_TASK_SPACE_INACTIVE" && e.data?.reason === "stopped"
    );
    assert.deepEqual(await c.call("hub.stop", { space }), { space, stopped: false });
    const own = await h.userSpace("hub stop user");
    await assert.rejects(c.call("hub.stop", { space: own }), e => e.code === "ZEN_HUB_NOT_FOUND");
    assert.equal(await h.chrome("return ctx.spaces.peek(arg).ownership;", own), "user");
    await assert.rejects(c.call("hub.stop", { space: 987654 }), e => e.code === "ZEN_HUB_NOT_FOUND");
  } finally {
    c.close();
  }
});
