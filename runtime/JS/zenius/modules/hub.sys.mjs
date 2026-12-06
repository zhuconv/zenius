// The hub's socket (PROTOCOL.md "Hub"): the entry of an app of the user's
// own, a hub on their computer that shows their tasks on their phone and
// relays their answers. The service opens the socket at idle and hands each
// frame here (service.sys.mjs, #startHub); this module loads at the first
// frame, so startup holds nothing of it (I4).
//
// Only a client that holds the key gets in. Its first frame, and no other,
// must be hub.auth with the key in <zenius home>/hub/key, a file the hub's
// own setup writes: zenius never writes or prints it, reads it at each
// connection's hub.auth (so a new key, or a removed file, counts from the
// next connection on), and compares it in constant time. The sandboxed CLI
// can't reach the socket (its profile allows run/<instance>.sock alone),
// and the agents' socket has none of these methods.
//
// Three methods read: a picture of a task's page, by the sidebar's live
// card's rule (the agent's own page, while the agent has the task); a task's
// steps (the input layer's ring); a Work chat as the panel shows it. Two act
// as the user: a reply into a Work chat, marked as from the phone, and Stop.
// Each call's method, time and outcome go to the log, never its params, the
// key or a reply's text.
//
// It's cross-owner work: the sidebar is the UI's, the steps are the input
// layer's. SPI.md "The hub's socket" lists what this module reads of them.

import { ErrorCodes, ZenError, toWireError } from "chrome://userscripts/content/zenius/modules/errors.sys.mjs";
import { log, now } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";
import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  stepsOf: "chrome://userscripts/content/zenius/input/steps.sys.mjs",
  onStep: "chrome://userscripts/content/zenius/input/steps.sys.mjs",
  toBase64: "chrome://userscripts/content/zenius/observe/common.sys.mjs",
});

const SIDEBAR = "chrome://userscripts/content/agent-sidebar/";
const UI = "chrome://userscripts/content/zenius/ui/index.sys.mjs";

/** What a connection may call once hub.auth let it in. */
export const METHODS = Object.freeze(["hub.peek", "hub.steps", "hub.chat", "hub.reply", "hub.stop", "hub.unwatch"]);

// The key file: its content, less one trailing newline, is the key.
const KEY_MIN = 32;
const KEY_MAX = 256;
const KEY_FILE_MAX = 1024;

// hub.peek. The child paints at most 1024 device pixels down
// (AgentSidebarPictureChild's MAX_HEIGHT): a viewport that tall at the
// width asked comes whole, a taller one as its top.
const PICTURE_WIDTH = 480;
const PICTURE_MIN = 160;
const PICTURE_MAX = 1024;
const PICTURE_HEIGHT = 1024;
const JPEG_QUALITY = 0.75;
// A picture this young goes again rather than having the page painted again.
const PICTURE_FRESH_MS = 1000;

// hub.reply: sidebar.send's text rule, and the phone's share of a queue.
const MAX_TEXT_BYTES = 8192;
const PHONE_QUEUED_MAX = 5;

// Watches, per connection, and a message's updates at most this often.
const WATCHES_MAX = 16;
const UPDATE_MS = 150;

// --- Errors and params ---------------------------------------------------------

const invalid = message => new ZenError("ZEN_INVALID_ARGUMENT", message);
const unauthorized = message => new ZenError("ZEN_HUB_UNAUTHORIZED", message);
const noPicture = (reason, message) => new ZenError("ZEN_HUB_NO_PICTURE", message, { reason });
const tooMany = (limit, max, message) => new ZenError("ZEN_HUB_LIMIT", message, { limit, max });
const unavailable = (reason, message) => new ZenError("ZEN_SIDEBAR_UNAVAILABLE", message, { reason });

function notFound(data) {
  const what = data.taskId !== undefined ? "no task of the sidebar has that taskId" : "zenius knows no task with that space";
  return new ZenError("ZEN_HUB_NOT_FOUND", what, data);
}

function notAChat(data) {
  return new ZenError(
    "ZEN_HUB_NOT_A_CHAT",
    "another agent drives that task, from its own terminal or program: it has no chat in the sidebar",
    data
  );
}

function paramsOf(frame) {
  const { params } = frame;
  if (params === undefined || params === null) {
    return {};
  }
  if (typeof params !== "object" || Array.isArray(params)) {
    throw invalid("params must be an object");
  }
  return params;
}

function spaceOf(params) {
  if (!Number.isSafeInteger(params.space) || params.space < 0) {
    throw invalid("space must be a task's space id, as spaces.list gives it");
  }
  return params.space;
}

function taskIdOf(params) {
  if (typeof params.taskId !== "string" || !params.taskId || params.taskId.length > 128) {
    throw invalid("taskId must be a sidebar task's id, a string");
  }
  return params.taskId;
}

/** {taskId} or {space}, never both. */
function oneOf(params) {
  const task = params.taskId !== undefined;
  if (task === (params.space !== undefined)) {
    throw invalid("give taskId or space, one of them");
  }
  return task ? { taskId: taskIdOf(params) } : { space: spaceOf(params) };
}

function watchOf(params) {
  if (params.watch === undefined || params.watch === null) {
    return false;
  }
  if (typeof params.watch !== "boolean") {
    throw invalid("watch must be true or false");
  }
  return params.watch;
}

function widthOf(params) {
  if (params.width === undefined || params.width === null) {
    return PICTURE_WIDTH;
  }
  if (!Number.isInteger(params.width) || params.width < PICTURE_MIN || params.width > PICTURE_MAX) {
    throw invalid(`width must be an integer from ${PICTURE_MIN} to ${PICTURE_MAX}`);
  }
  return params.width;
}

/** sidebar.send's rule (methods/sidebar.sys.mjs). */
function textOf(params) {
  const { text } = params;
  if (typeof text !== "string" || !text.trim()) {
    throw invalid("text must be a non-empty string");
  }
  if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
    throw invalid(`text must be at most ${MAX_TEXT_BYTES} bytes of UTF-8`);
  }
  return text;
}

// --- The key -------------------------------------------------------------------

/**
 * The key, by the key file's rules: `{key}`, or `{off}` saying why there is
 * none, which goes to the log. Only a regular file that isn't a link, with
 * no group or other permission bits, of at most 1 KB: a key a mistake left
 * readable to others, or a link to another file, turns the hub off rather
 * than letting in whoever can read it.
 *
 * @param {string} path
 * @returns {Promise<{key: string} | {off: string}>}
 */
async function readKey(path) {
  const checked = file => {
    let link;
    try {
      link = file.isSymlink();
    } catch {
      return "there is no key file";
    }
    if (link) {
      return "the key file is a link";
    }
    if (!file.isFile()) {
      return "the key file isn't a regular file";
    }
    if (file.permissions & 0o077) {
      return "the key file's mode lets group or others read or write it";
    }
    if (file.fileSize > KEY_FILE_MAX) {
      return "the key file is over 1 KB";
    }
    return null;
  };
  const off = checked(localFile(path));
  if (off) {
    return { off };
  }
  let bytes;
  try {
    bytes = await IOUtils.read(path, { maxBytes: KEY_FILE_MAX + 1 });
  } catch {
    return { off: "the key file can't be read" };
  }
  // Again, on a fresh look: a link or a looser file put in its place while
  // it was read.
  const after = checked(localFile(path));
  if (after || bytes.length > KEY_FILE_MAX) {
    return { off: after ?? "the key file is over 1 KB" };
  }
  let end = bytes.length;
  if (end && bytes[end - 1] === 0x0a) {
    end--;
  }
  if (end < KEY_MIN || end > KEY_MAX) {
    return { off: `the key isn't ${KEY_MIN} to ${KEY_MAX} characters long` };
  }
  for (let i = 0; i < end; i++) {
    if (bytes[i] < 0x21 || bytes[i] > 0x7e) {
      return { off: "the key has a character that isn't printable ASCII (0x21 to 0x7e)" };
    }
  }
  return { key: String.fromCharCode(...bytes.subarray(0, end)) };
}

function localFile(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file;
}

function sha256(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(Ci.nsICryptoHash.SHA256);
  hash.update(bytes, bytes.length);
  return hash.finish(false);
}

/**
 * Whether `given` is the key, in constant time: the SHA-256 digests of
 * both, compared in full, so the time a guess takes says nothing of how
 * much of it was right, nor of the key's length.
 */
function sameKey(given, key) {
  const a = sha256(typeof given === "string" && given.length <= KEY_FILE_MAX ? given : "");
  const b = sha256(key);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// --- Connections ---------------------------------------------------------------

/**
 * @typedef {object} HubState  a connection's (conn.state.hub)
 * @property {boolean} started  a line came: the first must be hub.auth
 * @property {boolean} authed  hub.auth let it in
 * @property {Promise<boolean>|null} auth  the hub.auth under way: frames
 *   after it wait for its end, and run only if it let the connection in
 * @property {Map<number, Outbox>} spaces  space → its steps watch
 * @property {Map<string, ChatWatch>} chats  task id → its chat watch
 */

/** @returns {HubState} */
function stateOf(conn) {
  conn.state.hub ??= { started: false, authed: false, auth: null, spaces: new Map(), chats: new Map() };
  return conn.state.hub;
}

/**
 * A watch's events. They wait until the reply of the call that started the
 * watch has gone: a client hears of changes only once it has what they
 * change.
 */
class Outbox {
  #held = [];

  constructor(conn) {
    this.conn = conn;
  }

  send(frame) {
    if (this.#held) {
      this.#held.push(frame);
    } else {
      this.conn.send(frame);
    }
  }

  open() {
    const held = this.#held ?? [];
    this.#held = null;
    for (const frame of held) {
      this.conn.send(frame);
    }
  }
}

const nameOf = method => (method === "hub.auth" || METHODS.includes(method) ? method : "(unknown method)");

/**
 * Run one call and answer it. The log gets its method (a name the socket
 * knows, never the client's other text), time and outcome. Watches the call
 * started open once its reply is out (ctx.after).
 *
 * @param {Function|null} [handler]  authenticate, for a connection's first
 *   frame; else the method's own, from `handlers`
 * @returns {Promise<boolean>} whether it succeeded
 */
async function run(service, conn, frame, handler = null) {
  const { id = null, method } = frame;
  const t0 = now();
  const ctx = { service, conn, after: [] };
  let outcome = "ok";
  try {
    if (typeof method !== "string") {
      throw invalid("frame has no method");
    }
    handler ??= Object.hasOwn(handlers, method) ? handlers[method] : null;
    if (!handler) {
      throw new ZenError(
        "ZEN_UNSUPPORTED",
        method === "hub.auth" ? "hub.auth is a connection's first frame only, and this one is in" : `the hub's socket has no method ${method}`
      );
    }
    const result = await handler(ctx, paramsOf(frame));
    conn.send({ id, result: result ?? null });
  } catch (e) {
    outcome = typeof e?.code === "string" && ErrorCodes[e.code] ? e.code : "ZEN_INTERNAL";
    conn.send({ id, error: toWireError(e) });
  }
  if (outcome === "ok") {
    for (const fn of ctx.after) {
      try {
        fn();
      } catch (e) {
        console.error("[zenius] hub:", e);
      }
    }
  }
  log(`rpc ${nameOf(method)} ${(now() - t0).toFixed(1)}ms ${outcome} (hub socket)`);
  return outcome === "ok";
}

/** A frame that may not run: an error, then the connection ends, its frames sent. */
function refuse(conn, frame) {
  const error = unauthorized("the first frame on the hub's socket must be hub.auth with the hub's key");
  conn.send({ id: frame?.id ?? null, error: error.toWire() });
  conn.end();
  log(`rpc ${nameOf(frame?.method)} 0.0ms ${error.code} (hub socket, before hub.auth)`);
}

export const Hub = {
  /**
   * A frame on the hub's socket (its RpcServer's onFrame). The first must
   * be hub.auth, and it's the only one: frames behind it wait for its end,
   * and run in order once it let the connection in, a hub.auth among them
   * as any method the socket doesn't have.
   *
   * @param {object} service  ZeniusService
   * @param {object} conn  server.sys.mjs's Connection
   * @param {object} frame
   */
  onFrame(service, conn, frame) {
    const st = stateOf(conn);
    const first = !st.started;
    st.started = true;
    // Not on a connection that ended: a line read in the same chunk as the
    // one that ended it still comes here.
    const go = handler => (conn.closed ? false : run(service, conn, frame, handler).catch(e => console.error("[zenius] hub:", e)));
    if (first) {
      if (frame.method !== "hub.auth") {
        refuse(conn, frame);
        return;
      }
      const auth = Promise.resolve(go(authenticate)).then(ok => {
        if (!ok || !st.authed) {
          st.authed = false;
          conn.end();
          return false;
        }
        return true;
      });
      st.auth = auth;
      auth.then(() => {
        if (st.auth === auth) {
          st.auth = null;
        }
      });
      return;
    }
    if (st.auth) {
      st.auth.then(ok => ok && go());
    } else if (st.authed) {
      go();
    } else {
      refuse(conn, frame);
    }
  },

  /**
   * A line that isn't a JSON object (the server answered it already): as the
   * first, it isn't hub.auth, so the connection ends.
   */
  onInvalid(conn) {
    const st = stateOf(conn);
    if (!st.started) {
      st.started = true;
      refuse(conn, null);
    }
  },

  /** The watches open, across connections: tests and a debugging session read it. */
  get watches() {
    let steps = 0;
    for (const set of stepWatches.values()) {
      steps += set.size;
    }
    return { steps, chats: chatWatches.size };
  },

  /** The connection closed: its watches end. */
  closed(conn) {
    const st = conn.state.hub;
    if (!st) {
      return;
    }
    for (const watch of st.chats.values()) {
      watch.end();
    }
    st.chats.clear();
    for (const [space, outbox] of st.spaces) {
      unwatchSteps(space, outbox);
    }
    st.spaces.clear();
  },
};

// --- The sidebar -----------------------------------------------------------------

/** The sidebar's service module (AgentService and its helpers). */
function sidebarModule() {
  try {
    return ChromeUtils.importESModule(`${SIDEBAR}AgentService.sys.mjs`);
  } catch {
    throw unavailable("no_sidebar", "this profile has no zenius agent sidebar");
  }
}

/** The sidebar's service module, once a window has started the sidebar, as methods/sidebar.sys.mjs asks. */
async function sidebar() {
  const S = sidebarModule();
  if (!S.AgentService.base) {
    throw unavailable("no_sidebar", "no window has started zenius's agent sidebar");
  }
  // The tasks file is read at the sidebar's start: its tasks are found once it's in.
  await S.AgentService.tasksReady;
  return S;
}

/** sidebar(), or null without a started sidebar. */
async function startedSidebar() {
  try {
    return await sidebar();
  } catch {
    return null;
  }
}

/**
 * Is `space` a task zenius knows, by its task feed's rule (SPI.md, "The task
 * feed"): a task's Space, live or ended, or a Space an agent claimed. A
 * Space of the user's own that no agent claimed is none.
 */
function isTask(service, space) {
  return service.spaces.feed().some(entry => entry.space === space);
}

/** The source the task's agent gave (source.sidebar names a sidebar chat), from its record or its feed entry. */
function sourceOf(service, space) {
  return service.spaces.peek(space)?.source ?? service.spaces.feed().find(entry => entry.space === space)?.source ?? null;
}

// --- hub.peek ----------------------------------------------------------------------

/** space → the last picture painted ({width, at, picture}), or the one painting ({width, promise}). */
const pictures = new Map();

/**
 * Why the task's pages may not be shown now, or null. Ended: its pages are
 * the user's. Held: the user holds them (a hand-off or Take over), or a
 * takeover prompt is open on them, or the user paused the agent, and the
 * user may type there, a password among the rest.
 */
function refusal(service, space) {
  const rec = service.spaces.peek(space);
  if (!rec || rec.gone || rec.ownership === "user") {
    return noPicture("ended", "the task has ended: its pages are the user's");
  }
  if (rec.ownership === "agentDelegatedToUser" || rec.paused) {
    return noPicture("held", "the user holds the task's pages now");
  }
  return null;
}

/**
 * The picture the sidebar's live card paints (AgentSidebarPictureParent's
 * paintable and drawPicture) of the task's front tab (AgentService's
 * zenFrontTab), the whole viewport at `width`, as a JPEG made here from the
 * raw pixels. The card's test runs on a chat that stands for the task, so
 * it holds for any task: the sidebar's own, a remote one or another
 * agent's. Like the card, it paints no page of a Space an agent claimed
 * (zenRecord takes a task's own Space alone): no_page.
 */
async function paint(service, S, P, space, width) {
  const stand = { kind: "work", zen: { id: space } };
  const tab = S.AgentService.zenFrontTab(stand);
  if (!tab || !P.paintable(stand, tab) || !tab.linkedBrowser?.isRemoteBrowser) {
    throw refusal(service, space) ?? noPicture("no_page", "the task shows no page of the agent's now");
  }
  const drawn = await P.drawPicture(stand, tab, { width, height: PICTURE_HEIGHT });
  // The user may have taken the page while it was painted.
  const taken = refusal(service, space);
  if (taken) {
    throw taken;
  }
  if (!drawn) {
    throw P.paintable(stand, tab)
      ? noPicture("busy", "the page didn't paint in time")
      : noPicture("no_page", "the task shows no page of the agent's now");
  }
  const url = tab.linkedBrowser.currentURI?.spec ?? "";
  return {
    mimeType: "image/jpeg",
    base64: await jpeg(tab.ownerDocument, drawn),
    width: drawn.width,
    height: drawn.height,
    // As the sidebar shows an address: no query or fragment, where a token may be.
    url: S.pageAddress(url),
    // An untitled page's tab label is its URL: "" then.
    title: S.pageTitle({ url, title: tab.label }),
    at: Date.now(),
  };
}

/** RGBA rows as a JPEG, in a canvas of a window's own document, as observe's encodePNG makes a PNG. */
async function jpeg(doc, { width, height, pixels }) {
  const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d");
  const image = g.createImageData(width, height);
  image.data.set(pixels);
  g.putImageData(image, 0, 0);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error("JPEG encoding failed"))), "image/jpeg", JPEG_QUALITY);
  });
  return lazy.toBase64(new Uint8Array(await blob.arrayBuffer()));
}

/**
 * One picture in flight per space, which the calls that come meanwhile
 * share, and one younger than PICTURE_FRESH_MS at the same width goes again:
 * a page's process paints for the hub no more often than that, however
 * often it asks.
 */
function shared(space, width, paintOne) {
  const t = Date.now();
  for (const [key, entry] of pictures) {
    if (!entry.promise && t - entry.at >= PICTURE_FRESH_MS) {
      pictures.delete(key);
    }
  }
  const known = pictures.get(space);
  if (known?.promise) {
    return known.promise;
  }
  if (known?.width === width) {
    return Promise.resolve(known.picture);
  }
  const promise = paintOne().then(
    picture => {
      pictures.set(space, { width, at: Date.now(), picture });
      return picture;
    },
    e => {
      pictures.delete(space);
      throw e;
    }
  );
  pictures.set(space, { width, promise });
  return promise;
}

// --- Steps ---------------------------------------------------------------------------

/** space → the steps watches on it, across connections. */
const stepWatches = new Map();
let offSteps = null;

function onStep({ space, step }) {
  for (const outbox of stepWatches.get(space) ?? []) {
    outbox.send({ event: "hub.step", params: { space, step } });
  }
}

function watchSteps(space, outbox) {
  let set = stepWatches.get(space);
  if (!set) {
    set = new Set();
    stepWatches.set(space, set);
  }
  set.add(outbox);
  // The ring's listener only while some connection watches.
  offSteps ??= lazy.onStep(onStep);
}

function unwatchSteps(space, outbox) {
  const set = stepWatches.get(space);
  set?.delete(outbox);
  if (set && !set.size) {
    stepWatches.delete(space);
  }
  if (!stepWatches.size && offSteps) {
    offSteps();
    offSteps = null;
  }
}

// --- Chats -----------------------------------------------------------------------------

const messageIds = new WeakMap();
let nextMessageId = 1;
/** serializeMessage's fields that are the sidebar's own: session and API message ids, what the session had been told, a step's raw title. */
const BOOKKEEPING = ["after", "session", "messageId", "rawTitle", "detail"];

/** A message's id for the hub: the same while the chat has the message. */
function messageId(m) {
  let id = messageIds.get(m);
  if (!id) {
    id = nextMessageId++;
    messageIds.set(m, id);
  }
  return id;
}

/**
 * A chat's message as the panel shows it, or null for one it doesn't show:
 * zenius's own prompt in the user's place, a hidden step, a thought with no
 * words yet. It's the tasks file's form (serializeMessage): no tool inputs
 * or results, no attached file's contents (an image's thumbnail goes, as the
 * panel shows it), and of an ask's answer only the card's summary, with
 * secret answers masked. It adds the live state the file doesn't keep: an
 * answer still streaming, a thought still open (ms null), an ask or a
 * permission still open (answer null), a step still running. The sidebar's
 * own bookkeeping goes (session and API message ids, what the session had
 * been told), and `id` is the hub's, which a tool step's call id gives way
 * to.
 */
function hubMessage(S, m) {
  if (m.hidden) {
    return null;
  }
  const saved = S.serializeMessage(m);
  if (!saved) {
    return null;
  }
  const out = { id: 0, ...saved };
  for (const key of BOOKKEEPING) {
    delete out[key];
  }
  out.id = messageId(m);
  switch (m.role) {
    case "assistant":
      out.state = m.state ?? out.state;
      break;
    case "thought":
      out.ms = m.ms ?? null;
      break;
    case "permission":
    case "ask":
      if (m.answer === null) {
        out.answer = null;
      }
      break;
    case "tool":
      out.status = m.status ?? "pending";
      if (Array.isArray(out.lines)) {
        out.lines = (m.lines ?? []).map(line => ({ text: line.text, outcome: line.outcome }));
      }
      break;
  }
  return out;
}

/** The zenius tasks a chat has opened: the one it follows, and the live ones that name it as their source. */
function spacesOf(A, conv) {
  const ids = Number.isSafeInteger(conv.zen?.id) ? [conv.zen.id] : [];
  for (const rec of A.zenTasksBy(conv.uid)) {
    if (!ids.includes(rec.id)) {
      ids.push(rec.id);
    }
  }
  return ids;
}

/**
 * The chat's state as a `state` event has it: the directory's (conv.task,
 * taskInfo), its turn, its queue, its zenius tasks, its name and whether
 * it's archived. Each of a Rename, the agent's title, an archive and an
 * unarchive comes as the chat's "task" change.
 */
function chatState(S, conv) {
  return {
    state: { ...conv.task },
    busy: !!conv.busy,
    queued: conv.queue.length,
    spaces: spacesOf(S.AgentService, conv),
    title: S.taskName(conv),
    archived: !!conv.archivedAt,
  };
}

/** hub.chat's result, and what a watch starts from: the messages sent, and the state. */
function snapshot(S, conv) {
  const sent = new Map();
  const messages = [];
  for (const m of conv.messages) {
    const out = hubMessage(S, m);
    if (out) {
      sent.set(m, out);
      messages.push(out);
    }
  }
  const state = chatState(S, conv);
  return {
    result: {
      taskId: conv.uid,
      spaces: state.spaces,
      title: state.title,
      state: state.state,
      busy: state.busy,
      queued: state.queued,
      archived: state.archived,
      messages,
    },
    sent,
    stateKey: JSON.stringify(state),
  };
}

/** The chat watches open, across connections (Hub.watches). */
const chatWatches = new Set();

/** The text `now` adds to `before`, when that's all that changed in an answer or a thought; else null. */
function appended(before, now) {
  if ((now.role !== "assistant" && now.role !== "thought") || typeof before.text !== "string" || now.text.length <= before.text.length) {
    return null;
  }
  if (!now.text.startsWith(before.text)) {
    return null;
  }
  const rest = message => JSON.stringify({ ...message, text: "" });
  return rest(before) === rest(now) ? now.text.slice(before.text.length) : null;
}

/**
 * A connection's watch on a Work chat: its changes as `hub.chat` events,
 * from the snapshot the call answered with. A message's updates go at most
 * once per UPDATE_MS, each with its content as it is then, so the last one
 * of a turn is never lost; a state event first sends the updates due, so a
 * turn's end comes after its answer's last words.
 */
class ChatWatch {
  /** message → what this connection has of it */
  sent;
  /** message → when its last update went */
  updated = new Map();
  /** message → the timer of its next update */
  timers = new Map();
  ended = false;

  /**
   * @param {Function} release  takes the watch out of its connection's, when
   *   the chat's removal ends it
   */
  constructor(conn, S, conv, { sent, stateKey }, release) {
    this.S = S;
    this.conv = conv;
    this.sent = sent;
    this.stateKey = stateKey;
    this.release = release;
    this.outbox = new Outbox(conn);
    this.off = conv.subscribe(change => this.#onChange(change));
    chatWatches.add(this);
  }

  end() {
    this.ended = true;
    chatWatches.delete(this);
    this.off();
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  #send(params) {
    this.outbox.send({ event: "hub.chat", params: { taskId: this.conv.uid, ...params } });
  }

  #onChange(change) {
    if (this.ended) {
      return;
    }
    switch (change.type) {
      case "add":
        this.#added(change.message);
        break;
      case "update":
        this.#updated(change.message);
        break;
      case "truncate":
        // An edit (Conversation.truncate) or a thought or steer dropped (drop).
        this.#removed(change.dropped ?? []);
        break;
      case "reset":
        // The sidebar takes a removed chat out of its tasks, then resets it
        // (removeTask, pruneTasks, then forget): the watch ends with a last
        // state event that says so. Any other reset is a chat that starts
        // over, which a Work chat with messages doesn't (its agent is
        // locked), and its messages go as any others.
        if (this.S.AgentService.tasks.get(this.conv.uid) !== this.conv) {
          this.#send({ change: "state", ...chatState(this.S, this.conv), removed: true });
          this.end();
          this.release();
          break;
        }
        this.#removed([...this.sent.keys()]);
        this.#state();
        break;
      case "task":
      case "busy":
      case "queue":
      case "zen":
        this.#state();
        break;
    }
  }

  #added(m) {
    const out = hubMessage(this.S, m);
    if (out) {
      this.sent.set(m, out);
      this.#send({ change: "add", message: out });
    }
  }

  #updated(m) {
    if (this.timers.has(m)) {
      // Its update is due, and goes with the content as it is then.
      return;
    }
    const wait = (this.updated.get(m) ?? -Infinity) + UPDATE_MS - Date.now();
    if (wait > 0) {
      this.timers.set(
        m,
        setTimeout(() => {
          this.timers.delete(m);
          this.#flush(m);
        }, wait)
      );
    } else {
      this.#flush(m);
    }
  }

  #flush(m) {
    if (this.ended || !this.conv.messages.includes(m)) {
      return;
    }
    const before = this.sent.get(m);
    const out = hubMessage(this.S, m);
    if (!out) {
      // Hidden since (a step that turned out to be an ask's).
      if (before) {
        this.sent.delete(m);
        this.#send({ change: "remove", ids: [before.id] });
      }
      return;
    }
    if (!before) {
      // A thought's first words: the panel shows it from now on.
      this.sent.set(m, out);
      this.#send({ change: "add", message: out });
      return;
    }
    if (JSON.stringify(before) === JSON.stringify(out)) {
      return;
    }
    this.sent.set(m, out);
    this.updated.set(m, Date.now());
    const append = appended(before, out);
    this.#send(append === null ? { change: "update", message: out } : { change: "update", id: out.id, append });
  }

  #removed(messages) {
    const ids = [];
    for (const m of messages) {
      clearTimeout(this.timers.get(m));
      this.timers.delete(m);
      this.updated.delete(m);
      const before = this.sent.get(m);
      if (before) {
        this.sent.delete(m);
        ids.push(before.id);
      }
    }
    if (ids.length) {
      this.#send({ change: "remove", ids });
    }
  }

  #state() {
    const state = chatState(this.S, this.conv);
    const key = JSON.stringify(state);
    if (key === this.stateKey) {
      return;
    }
    this.stateKey = key;
    // The updates due go first: the answer's last words and its "done"
    // come before the state event that says the turn ended.
    for (const [m, timer] of [...this.timers]) {
      clearTimeout(timer);
      this.timers.delete(m);
      this.#flush(m);
    }
    this.#send({ change: "state", ...state });
  }
}

/** The Work chat that {taskId} or {space} names, for hub.chat and hub.reply. */
function chatOf(service, A, which) {
  if (which.taskId !== undefined) {
    const conv = A.tasks.get(which.taskId);
    if (conv && !conv.scope) {
      return conv;
    }
    // All tasks' list of the tasks the sidebar doesn't drive, as the glue's
    // openChatOfSpace reads it: made at its first use.
    if (A.externalTasks()?.get(which.taskId)) {
      throw notAChat({ taskId: which.taskId });
    }
    throw notFound({ taskId: which.taskId });
  }
  const conv = A.chatOfSpace(which.space, sourceOf(service, which.space));
  if (conv) {
    return conv;
  }
  if (isTask(service, which.space)) {
    throw notAChat({ space: which.space });
  }
  throw notFound({ space: which.space });
}

// --- The methods ---------------------------------------------------------------------

/**
 * hub.auth, {key} → {ok: true, methods}: a connection's first frame, and
 * only that one (Hub.onFrame). A later hub.auth is no method of the socket's
 * (`handlers`), so it never reads or compares the key again.
 */
async function authenticate(ctx, params) {
  const read = await readKey(ctx.service.paths.hubKey);
  if (read.off) {
    log(`hub: off, since ${read.off}`);
    throw new ZenError("ZEN_HUB_OFF", "the hub is off: zenius has no usable key file (zenius's log says why)");
  }
  if (!sameKey(params.key, read.key)) {
    throw unauthorized("that isn't the hub's key");
  }
  stateOf(ctx.conn).authed = true;
  return { ok: true, methods: [...METHODS] };
}

const handlers = {
  // {space, width?} → {mimeType, base64, width, height, url, title, at}
  async "hub.peek"(ctx, params) {
    const space = spaceOf(params);
    const width = widthOf(params);
    const S = await sidebar();
    const P = ChromeUtils.importESModule(`${SIDEBAR}AgentSidebarPictureParent.sys.mjs`);
    const { service } = ctx;
    if (!isTask(service, space)) {
      throw notFound({ space });
    }
    // On every call, a picture given again too: the user may have taken the
    // task since it was painted.
    const before = refusal(service, space);
    if (before) {
      throw before;
    }
    const picture = await shared(space, width, () => paint(service, S, P, space, width));
    const after = refusal(service, space);
    if (after) {
      throw after;
    }
    return picture;
  },

  // {space, watch?} → {space, steps}; with watch, hub.step events
  "hub.steps"(ctx, params) {
    const space = spaceOf(params);
    const watch = watchOf(params);
    // A task's alone, whatever the ring has: it also keeps the steps of
    // calls that named a Space of the user's own, or no Space, and that
    // their gates refused (the dispatcher notes a step before any gate).
    if (!isTask(ctx.service, space)) {
      throw notFound({ space });
    }
    const steps = lazy.stepsOf(space);
    const st = stateOf(ctx.conn);
    if (watch && !st.spaces.has(space) && !ctx.conn.closed) {
      if (st.spaces.size >= WATCHES_MAX) {
        throw tooMany("spaces", WATCHES_MAX, `a connection watches at most ${WATCHES_MAX} tasks' steps`);
      }
      const outbox = new Outbox(ctx.conn);
      st.spaces.set(space, outbox);
      watchSteps(space, outbox);
      ctx.after.push(() => outbox.open());
    }
    return { space, steps };
  },

  // {taskId} or {space}, watch? → {taskId, spaces, title, state, busy, queued, archived, messages}; with watch, hub.chat events
  async "hub.chat"(ctx, params) {
    const which = oneOf(params);
    const watch = watchOf(params);
    const S = await sidebar();
    const conv = chatOf(ctx.service, S.AgentService, which);
    const st = stateOf(ctx.conn);
    if (watch && !st.chats.has(conv.uid)) {
      // A chat the user removed since frees its place.
      for (const [uid, w] of st.chats) {
        if (w.conv.forgotten || S.AgentService.tasks.get(uid) !== w.conv) {
          w.end();
          st.chats.delete(uid);
        }
      }
      if (st.chats.size >= WATCHES_MAX) {
        throw tooMany("chats", WATCHES_MAX, `a connection watches at most ${WATCHES_MAX} chats`);
      }
    }
    const snap = snapshot(S, conv);
    if (watch && !ctx.conn.closed) {
      // Watched again: the new snapshot is what its events change.
      st.chats.get(conv.uid)?.end();
      const w = new ChatWatch(ctx.conn, S, conv, snap, () => {
        if (st.chats.get(conv.uid) === w) {
          st.chats.delete(conv.uid);
        }
      });
      st.chats.set(conv.uid, w);
      ctx.after.push(() => w.outbox.open());
    }
    return snap.result;
  },

  // {taskId, text} → {taskId, queued}
  async "hub.reply"(ctx, params) {
    const taskId = taskIdOf(params);
    const text = textOf(params);
    const S = await sidebar();
    const A = S.AgentService;
    const conv = chatOf(ctx.service, A, { taskId });
    if (conv.remote) {
      throw invalid("that is a remote task, whose caller sends its messages (sidebar.send): the phone can't");
    }
    if (conv.archivedAt) {
      // As the panel has it: an archived task is read-only until Unarchive.
      throw invalid("the task is archived: the user unarchives it in the sidebar first");
    }
    if (conv.queue.filter(item => item.source === "phone").length >= PHONE_QUEUED_MAX) {
      throw tooMany("queued", PHONE_QUEUED_MAX, `${PHONE_QUEUED_MAX} messages from the phone wait in this chat's queue already`);
    }
    // As the composer's Enter: at once when the agent is idle, else queued
    // for the turn's end. The user's own words, so a task that had ended
    // comes back as it would for their Enter (USER_SEND); a task the user
    // holds stays theirs, since only the composer's press there gives it
    // back. send() puts the phone's rules before the question.
    const item = A.enqueue(conv, { question: text, source: "phone", [S.USER_SEND]: true });
    return { taskId, queued: !!item };
  },

  // {space} → {space, stopped}
  async "hub.stop"(ctx, params) {
    const space = spaceOf(params);
    const { service } = ctx;
    const S = await startedSidebar();
    const conv = S?.AgentService.chatOfSpace(space, sourceOf(service, space));
    if (conv) {
      // The panel's Stop, which also ends a remote task for its caller
      // (stopped, by the user) and puts the queue back in the box.
      const { remoteActive } = ChromeUtils.importESModule(`${SIDEBAR}remote.sys.mjs`);
      const stopped = !!conv.busy || !!conv.ownWork || remoteActive(conv);
      S.AgentService.cancel(conv);
      return { space, stopped };
    }
    if (!isTask(service, space)) {
      throw notFound({ space });
    }
    const rec = service.spaces.peek(space);
    if (!rec || rec.gone || rec.ownership === "user") {
      return { space, stopped: false };
    }
    // Another agent's task: the read-only view's Stop, which is the strip's
    // (ZeniusUI.stopByUser). That agent's next call says the user stopped it.
    const { ZeniusUI } = ChromeUtils.importESModule(UI);
    if (!ZeniusUI.started) {
      throw new ZenError("ZEN_BROWSER_UNAVAILABLE", "zenius's UI isn't running");
    }
    ZeniusUI.stopByUser(rec);
    return { space, stopped: true };
  },

  // {space} or {taskId} → {ok}: false when this connection had no such watch
  "hub.unwatch"(ctx, params) {
    const which = oneOf(params);
    const st = stateOf(ctx.conn);
    if (which.space !== undefined) {
      const outbox = st.spaces.get(which.space);
      if (!outbox) {
        return { ok: false };
      }
      st.spaces.delete(which.space);
      unwatchSteps(which.space, outbox);
      return { ok: true };
    }
    const watch = st.chats.get(which.taskId);
    if (!watch) {
      return { ok: false };
    }
    watch.end();
    st.chats.delete(which.taskId);
    return { ok: true };
  },
};
