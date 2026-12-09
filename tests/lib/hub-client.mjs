// A client of the hub's socket (PROTOCOL.md "Hub") for tests: a raw NDJSON
// connection that sends frames or text, waits for the frames that match or
// for zenius to close it, and calls methods. tests/core/hub.test.mjs,
// tests/ux/hub.test.mjs and tests/ux/hub-chats.test.mjs use it.
import assert from "node:assert/strict";
import net from "node:net";

/** What hub.auth lets a connection call: 0.2.11 added hub.editLoss and the six after it. */
export const HUB_METHODS = [
  "hub.list",
  "hub.peek",
  "hub.steps",
  "hub.chat",
  "hub.reply",
  "hub.continue",
  "hub.stop",
  "hub.unwatch",
  "hub.editLoss",
  "hub.edit",
  "hub.answer",
  "hub.permission",
  "hub.rename",
  "hub.pin",
  "hub.archive",
];

/**
 * @typedef {object} RawConnection
 * @property {object[]} frames  every frame zenius sent, in order
 * @property {number[]} times  when each of them came (Date.now())
 * @property {(frame: object|string) => void} send  a frame (or a line of text) and its newline
 * @property {(text: string) => void} write  text as it is
 * @property {(match: (frame: object, i: number) => boolean, ms?: number) => Promise<object>} next  the first frame that matches, now or once it comes
 * @property {(ms?: number) => Promise<boolean>} closed  true once zenius closed the connection, false if it didn't within `ms`
 * @property {(method: string, params?: object) => Promise<any>} call  a call's result, or a throw with its error's code and data
 * @property {() => void} close
 */

/** @returns {Promise<RawConnection>} */
export function rawConnect(path) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(path);
    const frames = [];
    const times = [];
    let waiters = [];
    let buffer = "";
    let isClosed = false;
    const wake = () => {
      for (const w of [...waiters]) {
        w();
      }
    };
    /** Resolves with look()'s first truthy value, or `timeout()` at `ms`. */
    const until = (look, ms, timeout) =>
      new Promise(done => {
        const check = () => {
          const value = look();
          if (value) {
            clearTimeout(timer);
            waiters = waiters.filter(w => w !== check);
            done(value);
          }
        };
        const timer = setTimeout(() => {
          waiters = waiters.filter(w => w !== check);
          done(timeout());
        }, ms);
        waiters.push(check);
        check();
      });
    sock.setEncoding("utf8");
    sock.on("data", chunk => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.trim()) {
          frames.push(JSON.parse(line));
          times.push(Date.now());
          wake();
        }
      }
    });
    sock.on("close", () => {
      isClosed = true;
      wake();
    });
    sock.once("error", reject);
    sock.once("connect", () => {
      // A write after zenius closed its side fails; the close says enough.
      sock.on("error", () => {});
      let id = 0;
      /** @type {RawConnection} */
      const c = {
        frames,
        times,
        send: frame => sock.write(`${typeof frame === "string" ? frame : JSON.stringify(frame)}\n`),
        write: text => sock.write(text),
        async next(match, ms = 15000) {
          const found = await until(
            () => frames.find(match),
            ms,
            () => null
          );
          if (!found) {
            throw new Error(`no matching frame within ${ms} ms; got ${JSON.stringify(frames).slice(-3000)}`);
          }
          return found;
        },
        closed: (ms = 10000) =>
          until(
            () => isClosed,
            ms,
            () => false
          ),
        async call(method, params) {
          const n = `c${++id}`;
          c.send({ id: n, method, params });
          const reply = await c.next(f => f.id === n, 60000);
          if (reply.error) {
            throw Object.assign(new Error(`${method}: ${reply.error.code}: ${reply.error.message}`), reply.error);
          }
          return reply.result;
        },
        close: () => sock.destroy(),
      };
      resolve(c);
    });
  });
}

/** Wait until the socket at `path` answers with a hello: the service opens it at idle, and a killed run may have left its file. */
export async function hubReady(path, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const c = await rawConnect(path);
      try {
        await c.next(f => f.event === "hello", 2000);
        return;
      } finally {
        c.close();
      }
    } catch (e) {
      if (Date.now() > end) {
        throw new Error(`the hub's socket never answered: ${e.message}`);
      }
      await new Promise(r => setTimeout(r, 100));
    }
  }
}

/** A connection that hub.auth let in with `key`. */
export async function hubConnect(path, key) {
  const c = await rawConnect(path);
  await c.next(f => f.event === "hello");
  assert.deepEqual(await c.call("hub.auth", { key }), { ok: true, methods: HUB_METHODS });
  return c;
}
