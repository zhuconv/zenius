// Quit and update for a release that an installer's waiter offers
// (update.offer): the cases of ./update-quit-cases.mjs, with Zen's real quit.
// The marker is the one the waiter reads, <home>/update/quit.json. The waiter
// itself is no part of zenius, so what it does once Zen has ended is this
// file's own.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { setup } from "./lib.mjs";
import { quitCases } from "./update-quit-cases.mjs";

const VERSION = "99.0.0"; // newer than any runtime
let h;
let home;
const file = name => join(home, "update", name);
/** What one of the waiter's files holds, or null without it. */
const held = name => (existsSync(file(name)) ? JSON.parse(readFileSync(file(name), "utf8")) : null);

quitCases({
  name: "a waiter's release",
  version: VERSION,
  click() {
    try {
      return held("quit.json");
    } catch (e) {
      // It went between the look and the read.
      if (e.code === "ENOENT") return null;
      throw e;
    }
  },
  holdLook: `
    const { pending } = P;
    P.pending = () => {
      P.pending = pending;
      return new Promise(resolve => {
        P.__look = async () => {
          const found = await pending();
          P.__looked = true;
          resolve(found);
        };
      });
    };`,
  async connect() {
    h = await setup();
    home = await h.chrome(`return service.paths.home;`);
    return h;
  },
  /** An installer waits to install the release, and offers it. */
  async offer() {
    rmSync(file("quit.json"), { force: true });
    await h.chrome(
      `const dir = PathUtils.join(arg.home, "update");
       await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: 0o700 });
       await IOUtils.writeJSON(PathUtils.join(dir, "pending.json"), { version: arg.version, since: 1 });
       return true;`,
      { home, version: VERSION }
    );
    const { shown } = await h.call("update.offer", { version: VERSION });
    assert.ok(["prompt", "badge"].includes(shown), shown);
  },
  /** The waiter waits for Zen's end alone. It opens Zen again when the marker names its release. */
  async installs() {
    const { version } = held("pending.json");
    return [{ version, reopen: held("quit.json")?.version === version }];
  },
  async close() {
    for (const name of ["pending.json", "prompted.json", "quit.json"]) {
      rmSync(file(name), { force: true });
    }
    await h?.close();
  },
});
