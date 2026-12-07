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
// Four methods read: the sidebar's list of its Work chats and Chats; a
// picture of a task's page, by the sidebar's live card's rule (the agent's
// own page, while the agent has the task); a task's steps (the input
// layer's ring); a chat, Work's or Chat's, as the panel shows it. Three act
// as the user: a reply into a chat, marked as from the phone, the offer's
// Continue in Work, and Stop. Each call's method, time and outcome go to the
// log, never its params, the key or a reply's text.
//
// A Chat is a tab's (AgentService.liveChats), or saved with no tab showing
// it (savedChats). A private window's has no uid, so the hub can't name it,
// and nothing here acts in a private window.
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
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const SIDEBAR = "chrome://userscripts/content/agent-sidebar/";
const UI = "chrome://userscripts/content/zenius/ui/index.sys.mjs";

/** What a connection may call once hub.auth let it in. */
export const METHODS = Object.freeze(["hub.list", "hub.peek", "hub.steps", "hub.chat", "hub.reply", "hub.continue", "hub.stop", "hub.unwatch"]);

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
// A list row's updates, and a Chat's state events for its tab's page, at
// most this often: an answer streams many times a second, and a page may
// change its title as often.
const ROW_MS = 1000;
// A Chat row's preview of its newest words, in characters.
const PREVIEW_MAX = 160;

// --- Errors and params ---------------------------------------------------------

const invalid = message => new ZenError("ZEN_INVALID_ARGUMENT", message);
const unauthorized = message => new ZenError("ZEN_HUB_UNAUTHORIZED", message);
const noPicture = (reason, message) => new ZenError("ZEN_HUB_NO_PICTURE", message, { reason });
const tooMany = (limit, max, message) => new ZenError("ZEN_HUB_LIMIT", message, { limit, max });
const unavailable = (reason, message) => new ZenError("ZEN_SIDEBAR_UNAVAILABLE", message, { reason });

function notFound(data) {
  const what =
    data.chatId !== undefined
      ? "no Chat of the sidebar has that chatId"
      : data.taskId !== undefined
        ? "no task of the sidebar has that taskId"
        : "zenius knows no task with that space";
  return new ZenError("ZEN_HUB_NOT_FOUND", what, data);
}

/** hub.reply and hub.continue act on a Chat only through its tab: the page a question goes with is the tab's. */
const tabClosed = () =>
  new ZenError("ZEN_INVALID_ARGUMENT", "no tab shows that Chat now: the user opens it in a tab first", { reason: "tab_closed" });
const noOffer = () => new ZenError("ZEN_INVALID_ARGUMENT", "that Chat's agent doesn't offer Work now", { reason: "no_offer" });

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

function chatIdOf(params) {
  if (typeof params.chatId !== "string" || !params.chatId || params.chatId.length > 128) {
    throw invalid("chatId must be a Chat's id, a string, as hub.list gives it");
  }
  return params.chatId;
}

/**
 * Exactly one of `keys`: hub.chat's {taskId}, {space} or {chatId},
 * hub.reply's {taskId} or {chatId}, hub.unwatch's any of them or {list:
 * true}.
 *
 * @param {object} params
 * @param {string[]} keys
 * @returns {{taskId?: string, space?: number, chatId?: string, list?: true}}
 */
function oneOf(params, keys) {
  const given = keys.filter(key => params[key] !== undefined);
  if (given.length !== 1) {
    throw invalid(`give one of ${keys.join(", ")}`);
  }
  switch (given[0]) {
    case "taskId":
      return { taskId: taskIdOf(params) };
    case "space":
      return { space: spaceOf(params) };
    case "chatId":
      return { chatId: chatIdOf(params) };
    default:
      if (params.list !== true) {
        throw invalid("list must be true");
      }
      return { list: true };
  }
}

/** hub.list's since: ms since the epoch, 0 for all. */
function sinceOf(params) {
  const { since } = params;
  if (since === undefined || since === null) {
    return 0;
  }
  if (typeof since !== "number" || !Number.isFinite(since) || since < 0) {
    throw invalid("since must be a time in ms since the epoch");
  }
  return since;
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
 * @property {Map<string, ChatWatch>} chats  "work:<taskId>" or "chat:<chatId>"
 *   → its chat watch: a Work chat's and a Chat's count together
 * @property {ListWatch|null} list  its list watch
 */

/** @returns {HubState} */
function stateOf(conn) {
  conn.state.hub ??= { started: false, authed: false, auth: null, spaces: new Map(), chats: new Map(), list: null };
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
    return { steps, chats: chatWatches.size, lists: listWatches.size };
  },

  /** The connection closed: its watches end. */
  closed(conn) {
    const st = conn.state.hub;
    if (!st) {
      return;
    }
    st.list?.end();
    st.list = null;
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
  // The tasks file and the chats file are read at the sidebar's start: their
  // tasks and Chats are found once they're in.
  await S.AgentService.tasksReady;
  await S.AgentService.chatsReady;
  listen(S);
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
 * to. A Chat's message (`chat`) is in the chats file's form (chatMessage):
 * an attached file by its name alone, with no thumbnail.
 *
 * Every URL goes without its query or fragment, where a token may be, as
 * the sidebar shows an address (pageAddress): a Chat question's page, and
 * the pages of the chat a task's first question carries (Continue in Work).
 *
 * @param {object} S  the sidebar's module
 * @param {object} m  a message, a tab's chat's or a saved one's
 * @param {boolean} [chat]  a Chat's, not a Work chat's
 */
function hubMessage(S, m, chat = false) {
  if (m.hidden) {
    return null;
  }
  const saved = chat ? S.chatMessage(m) : S.serializeMessage(m);
  if (!saved) {
    return null;
  }
  const out = { id: 0, ...saved };
  for (const key of BOOKKEEPING) {
    delete out[key];
  }
  out.id = messageId(m);
  switch (m.role) {
    case "user":
      out.page = pageOf(S, saved.page);
      if (saved.carried) {
        out.carried = carriedOf(S, saved.carried);
      }
      break;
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

/** A page as the hub gives one: {url, title}, the url without query or fragment (pageAddress), the title "" when it's the address (pageTitle); null without a url. */
function pageOf(S, page) {
  const url = typeof page?.url === "string" ? page.url : "";
  return url ? { url: S.pageAddress(url), title: S.pageTitle({ url, title: page.title }) } : null;
}

/**
 * The page a tab shows now, as pageOf gives one. Its title is the
 * document's own (contentTitle), not the tab's label: a page with no title
 * is labelled by its URL, query and all, and a tab still loading one by the
 * URL it loads, which pageTitle can't tell from a title.
 */
function tabPageOf(S, tab) {
  const browser = tab.linkedBrowser;
  const url = browser?.currentURI?.spec ?? "";
  return { url: S.pageAddress(url), title: S.pageTitle({ url, title: browser?.contentTitle ?? "" }) };
}

/** The chat a task's first question carries (carriedChat), its pages as pageOf gives them. */
function carriedOf(S, carried) {
  const page = pageOf(S, carried);
  return {
    ...carried,
    title: page?.title ?? "",
    url: page?.url ?? "",
    messages: (Array.isArray(carried.messages) ? carried.messages : []).map(m => (m?.role === "user" ? { ...m, page: pageOf(S, m.page) } : m)),
  };
}

/**
 * @typedef {object} ChatRef  a Chat, by its uid: the tab's chat or the saved one, never both
 * @property {string} uid
 * @property {object|null} conv  the chat a tab shows (AgentService.liveChats)
 * @property {object|null} saved  else the saved one (savedChats), as the chats file keeps it
 */

/**
 * The Chat `uid` names: the one a tab shows, else the saved one, else null.
 * A tab's chat is in liveChats only in a window whose chats are kept
 * (chatForTab): a private window's has no uid.
 *
 * @returns {ChatRef|null}
 */
function findChat(A, uid) {
  const conv = A.liveChats.get(uid);
  if (conv?.kind === "chat" && conv.keep && !conv.scope && !conv.forgotten) {
    return { uid, conv, saved: null };
  }
  const saved = A.savedChats.get(uid);
  return saved && Array.isArray(saved.messages) ? { uid, conv: null, saved } : null;
}

/** Whether a Chat has a question: hub.list lists it then, as the directory does. */
const asked = chat => (chat.conv ? chat.conv.messages : chat.saved.messages).some(m => m?.role === "user");

/**
 * The tab that shows chat `conv`, and its window, else null. Only a window
 * whose glue keeps chats (tabOfChat): never a private window, where the hub
 * reads and does nothing.
 *
 * @returns {{win: Window, tab: Element}|null}
 */
function chatTab(conv) {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      continue;
    }
    const tab = win.ucAgentSidebar?.tabOfChat?.(conv);
    if (tab?.isConnected && !tab.closing) {
      return { win, tab };
    }
  }
  return null;
}

/** A line of text, its first that says something, at most PREVIEW_MAX characters. */
function firstLine(S, text) {
  const line = String(text ?? "")
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .find(part => part.trim());
  return S.oneLine(line ?? "", PREVIEW_MAX);
}

/**
 * A Chat as its row in Chat's directory and its panel show it: its name
 * (earlierEntry, the directory's), its agent, the page its last question
 * was asked about, its tab's page now, its turn and queue, its offer of
 * Work, when it last changed, and a preview of its newest words: while a
 * turn runs, its question's first line, else its last answer's (its
 * question's before any answer). A tab's chat reads as it would be saved
 * (serializeChat), so the two read alike.
 *
 * @param {object} S
 * @param {ChatRef} chat
 */
function chatFields(S, chat) {
  const { conv, saved } = chat;
  const kept = conv ? S.serializeChat(conv) : saved;
  const messages = Array.isArray(kept.messages) ? kept.messages : [];
  const question = messages.findLast(m => m?.role === "user" && !m.hidden);
  const answer = messages.findLast(m => m?.role === "assistant" && String(m.text ?? "").trim());
  const place = conv ? chatTab(conv) : null;
  return {
    title: S.earlierEntry(kept).name,
    harness: conv ? conv.harness : typeof saved.harness === "string" && saved.harness ? saved.harness : null,
    page: pageOf(S, kept.page),
    tabPage: place ? tabPageOf(S, place.tab) : null,
    tabOpen: !!place,
    busy: !!conv?.busy,
    queued: conv ? conv.queue.length : 0,
    offer: !!conv?.workOffer,
    activeAt: Number.isFinite(kept.activeAt) ? kept.activeAt : 0,
    text: firstLine(S, conv?.busy ? question?.text : (answer ?? question)?.text),
  };
}

/** A Chat's state as a `state` event has it: what its panel and its row show that may change. */
function chatIdState(S, chat) {
  const { title, page, tabPage, tabOpen, busy, queued, offer } = chatFields(S, chat);
  return { title, page, tabPage, tabOpen, busy, queued, offer };
}

/** hub.chat's result for a Chat, and what a watch on it starts from: the messages sent, and the state. */
function chatSnapshot(S, chat) {
  const sent = new Map();
  const messages = [];
  for (const m of chat.conv ? chat.conv.messages : chat.saved.messages) {
    const out = hubMessage(S, m, true);
    if (out) {
      sent.set(m, out);
      messages.push(out);
    }
  }
  const fields = chatFields(S, chat);
  const state = chatIdState(S, chat);
  return {
    result: { chatId: chat.uid, title: fields.title, harness: fields.harness, ...state, messages },
    sent,
    stateKey: JSON.stringify(state),
  };
}

/** A Work chat's row in hub.list: its id, name and agent, its turn and queue, when it last changed, and hub.chat's state of it. */
function workRow(S, conv) {
  return {
    kind: "work",
    id: conv.uid,
    title: S.taskName(conv),
    harness: conv.harness,
    busy: !!conv.busy,
    queued: conv.queue.length,
    activeAt: conv.activeAt,
    state: { ...conv.task },
    spaces: spacesOf(S.AgentService, conv),
    archived: !!conv.archivedAt,
    // Its caller sends its messages (sidebar.send): hub.reply refuses it.
    remote: !!conv.remote,
  };
}

/** A Chat's row in hub.list. */
function chatRow(S, chat) {
  const { title, harness, busy, queued, activeAt, page, tabPage, tabOpen, offer, text } = chatFields(S, chat);
  return { kind: "chat", id: chat.uid, title, harness, busy, queued, activeAt, page, tabPage, tabOpen, offer, text };
}

/** Is `conv` a task the list holds: the sidebar's own, not a self-check's (scope) or another program's (external, which has no chat)? */
const listedTask = (A, conv) => conv.kind === "work" && !conv.scope && !conv.external && A.tasks.get(conv.uid) === conv;

/** The row of list key `key` ("work:<taskId>" or "chat:<chatId>") as it is now, or null for one the list doesn't hold. */
function rowOf(S, key) {
  const A = S.AgentService;
  const id = key.slice(5);
  if (key.startsWith("work:")) {
    const conv = A.tasks.get(id);
    return conv && listedTask(A, conv) ? workRow(S, conv) : null;
  }
  const chat = findChat(A, id);
  return chat && asked(chat) ? chatRow(S, chat) : null;
}

/**
 * hub.list's rows: the sidebar's Work chats, archived ones included, and its
 * Chats with a question, a tab's and a saved one's, those active at or after
 * `since`, newest first. A task another program drives has no chat, and the
 * task feed gives the hub those.
 */
function listOf(S, since) {
  const A = S.AgentService;
  const rows = [];
  for (const conv of A.tasks.values()) {
    if (listedTask(A, conv)) {
      rows.push(workRow(S, conv));
    }
  }
  const uids = new Set([...A.liveChats.keys(), ...A.savedChats.keys()]);
  for (const uid of uids) {
    const chat = findChat(A, uid);
    if (chat && asked(chat)) {
      rows.push(chatRow(S, chat));
    }
  }
  return rows.filter(row => row.activeAt >= since).sort((a, b) => b.activeAt - a.activeAt);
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
 * A connection's watch on a chat: its changes as `hub.chat` events, from the
 * snapshot the call answered with. A message's updates go at most once per
 * UPDATE_MS, each with its content as it is then, so the last one of a turn
 * is never lost; a state event first sends the updates due, so a turn's end
 * comes after its answer's last words.
 *
 * A Work chat's watch follows its conversation. A Chat's follows its uid
 * (the sidebar's notes, `noted`): the chat its tab shows; once no tab does,
 * the saved one, whose messages its client keeps under the same ids
 * (carryIds); and that one into a tab again, under the same uid. A Chat's
 * state changes with its tab's page too, at most once per ROW_MS for those.
 */
class ChatWatch {
  /** message → what this connection has of it */
  sent;
  /** message → when its last update went */
  updated = new Map();
  /** message → the timer of its next update */
  timers = new Map();
  ended = false;
  /** the conversation it follows: the Work chat, or the Chat a tab shows; null for a saved Chat */
  conv = null;
  /** a Chat's saved entry (AgentService.savedChats), while no tab shows it */
  saved = null;
  off = null;
  /** a Chat's state event due for its tab's page, and when the last such went */
  pageTimer = null;
  pageAt = -Infinity;
  stateTimer = null;

  /**
   * @param {object} which  a Work chat, `{conv}`, or a Chat (ChatRef)
   * @param {Function} release  takes the watch out of its connection's, when
   *   the chat's removal ends it
   */
  constructor(conn, S, which, { sent, stateKey }, release) {
    this.S = S;
    this.chatId = which.uid ?? null;
    this.sent = sent;
    this.stateKey = stateKey;
    this.state = JSON.parse(stateKey);
    this.release = release;
    this.outbox = new Outbox(conn);
    this.#follow(which.conv ?? null, which.saved ?? null);
    chatWatches.add(this);
  }

  end() {
    this.ended = true;
    chatWatches.delete(this);
    this.off?.();
    this.off = null;
    clearTimeout(this.pageTimer);
    clearTimeout(this.stateTimer);
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  #follow(conv, saved) {
    this.off?.();
    this.conv = conv;
    this.saved = saved;
    this.off = conv ? conv.subscribe(change => this.#onChange(change)) : null;
  }

  #send(params) {
    const which = this.chatId === null ? { taskId: this.conv.uid } : { chatId: this.chatId };
    this.outbox.send({ event: "hub.chat", params: { ...which, ...params } });
  }

  #message(m) {
    return hubMessage(this.S, m, this.chatId !== null);
  }

  #stateNow() {
    return this.chatId === null ? chatState(this.S, this.conv) : chatIdState(this.S, { uid: this.chatId, conv: this.conv, saved: this.saved });
  }

  #onChange(change) {
    if (this.ended) {
      return;
    }
    const A = this.S.AgentService;
    switch (change.type) {
      case "add":
        this.#added(change.message);
        // A Chat's first question names it, and its last one's page is its page.
        if (this.chatId !== null) {
          this.#state();
        }
        break;
      case "update":
        this.#updated(change.message);
        break;
      case "truncate":
        // An edit (Conversation.truncate) or a thought or steer dropped (drop).
        this.#removed(change.dropped ?? []);
        if (this.chatId !== null) {
          this.#state();
        }
        break;
      case "reset":
        // The sidebar takes a removed Work chat out of its tasks, then resets
        // it (removeTask, pruneTasks, then forget). A tab's letting go of a
        // Chat (a closed tab, a New chat) comes first, as letGo (noted), so a
        // Chat's tab that loses it here is a clearing's (clearChat), which
        // took the saved one too. The watch ends with a last state event that
        // says so.
        if (this.chatId === null ? A.tasks.get(this.conv.uid) !== this.conv : A.liveChats.get(this.chatId) !== this.conv) {
          const saved = this.chatId === null ? null : A.savedChats.get(this.chatId);
          if (saved) {
            this.#rebase(null, saved);
          } else {
            this.#gone();
          }
          break;
        }
        // Any other reset is a chat that starts over under the same id: a
        // Work chat with messages doesn't (its agent is locked), and a Chat
        // keeps its uid only with none. Its messages go as any others.
        this.#removed([...this.sent.keys()]);
        this.#state();
        break;
      case "task":
      case "busy":
      case "queue":
      case "zen":
      case "offer":
        this.#state();
        break;
    }
  }

  /**
   * A note of the sidebar's for a Chat's watch (AgentService.subscribeChanges,
   * after carryIds): its tab let go of it, a tab shows it again, its tab's
   * page or its title changed, or saved chats went.
   */
  noted(conv, change) {
    if (this.ended || this.chatId === null) {
      return;
    }
    const A = this.S.AgentService;
    switch (change.type) {
      case "letGo":
        if (change.uid === this.chatId && conv === this.conv) {
          if (change.saved) {
            this.#rebase(null, change.saved);
          } else {
            this.#gone();
          }
        }
        break;
      case "shown":
        if (conv.uid === this.chatId && conv !== this.conv && A.liveChats.get(this.chatId) === conv) {
          this.#rebase(conv, null);
        }
        break;
      case "page":
        if (conv === this.conv) {
          this.#pageState();
        }
        break;
      case "title":
        if (conv === this.conv) {
          this.#state();
        }
        break;
      case "chats":
        // A clearing or the chats file's prune: the saved one may have gone.
        if (!this.conv && !A.savedChats.has(this.chatId)) {
          this.#gone();
        }
        break;
    }
  }

  /** The chat went (removed, or let go by the sidebar): a last state event says so, and the watch ends with it. */
  #gone() {
    // A Work chat's as it is now, a Chat's as the client last had it.
    const state = this.chatId === null ? chatState(this.S, this.conv) : this.state;
    this.#send({ change: "state", ...state, removed: true });
    this.end();
    this.release();
  }

  /**
   * A Chat moves: from its tab to the chats file (`saved`), or into a tab
   * (`conv`). Its messages are the same, in the other form, with the ids
   * the client has (carryIds): what changed with the form goes as updates,
   * such as an answer that was still coming, now stopped.
   */
  #rebase(conv, saved) {
    // Due updates were of the messages that leave.
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.updated.clear();
    const had = new Map([...this.sent.values()].map(out => [out.id, out]));
    this.#follow(conv, saved);
    const list = conv ? conv.messages : saved.messages;
    const sent = new Map();
    for (const m of list) {
      const id = messageIds.get(m);
      if (id && had.has(id)) {
        sent.set(m, had.get(id));
      }
    }
    const kept = new Set([...sent.values()].map(out => out.id));
    const gone = [...had.keys()].filter(id => !kept.has(id));
    this.sent = sent;
    if (gone.length) {
      this.#send({ change: "remove", ids: gone });
    }
    for (const m of list) {
      const out = this.#message(m);
      if (!out) {
        continue;
      }
      const before = sent.get(m);
      if (!before) {
        sent.set(m, out);
        this.#send({ change: "add", message: out });
      } else if (JSON.stringify(before) !== JSON.stringify(out)) {
        sent.set(m, out);
        this.#send({ change: "update", message: out });
      }
    }
    // Into a tab: chatForTab tells of it before the window's glue has the
    // tab hold it, so its tab and page are read once that's done.
    if (conv) {
      clearTimeout(this.stateTimer);
      this.stateTimer = setTimeout(() => {
        this.stateTimer = null;
        if (!this.ended) {
          this.#state();
        }
      }, 0);
    } else {
      this.#state();
    }
  }

  /** The tab went to another page, or its page's title changed: a state event, at most once per ROW_MS, as the page is then. */
  #pageState() {
    if (this.pageTimer) {
      return;
    }
    this.pageTimer = setTimeout(
      () => {
        this.pageTimer = null;
        if (!this.ended) {
          this.pageAt = Date.now();
          this.#state();
        }
      },
      Math.max(0, this.pageAt + ROW_MS - Date.now())
    );
  }

  #added(m) {
    const out = this.#message(m);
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
    if (this.ended || !this.conv?.messages.includes(m)) {
      return;
    }
    const before = this.sent.get(m);
    const out = this.#message(m);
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
    const state = this.#stateNow();
    const key = JSON.stringify(state);
    if (key === this.stateKey) {
      return;
    }
    this.stateKey = key;
    this.state = state;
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

/** The list watches open, across connections (Hub.watches). */
const listWatches = new Set();

/**
 * A connection's watch on the list (hub.list with watch): its rows' changes
 * as `hub.list` events, from the rows the call answered with, the client's
 * copy. A row the copy doesn't hold goes in once it's active at or after the
 * call's `since`: a new conversation, or an older one active again. One the
 * user removed, or the sidebar let go, goes out. A row's updates go at most
 * once per ROW_MS, each with the row as it is then: an answer streams many
 * times a second.
 */
class ListWatch {
  /** key ("work:<taskId>" or "chat:<chatId>") → the row as the client has it, in JSON */
  rows = new Map();
  /** key → when its last update went */
  sentAt = new Map();
  /** key → the timer of its next look */
  timers = new Map();
  ended = false;

  constructor(conn, S, since, rows) {
    this.S = S;
    this.since = since;
    for (const row of rows) {
      this.rows.set(`${row.kind}:${row.id}`, JSON.stringify(row));
    }
    this.outbox = new Outbox(conn);
    listWatches.add(this);
  }

  end() {
    this.ended = true;
    listWatches.delete(this);
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  /** A change of the sidebar's (AgentService.subscribeChanges): the rows it may change look again. */
  noted(conv, change) {
    if (this.ended) {
      return;
    }
    if (!conv) {
      // Saved chats went (a clearing, the chats file's prune).
      for (const key of this.rows.keys()) {
        if (key.startsWith("chat:")) {
          this.#look(key);
        }
      }
      return;
    }
    if (change.type === "letGo") {
      this.#look(`chat:${change.uid}`);
      return;
    }
    if (typeof conv.uid !== "string" || !conv.uid || (conv.kind !== "work" && !conv.keep)) {
      return;
    }
    const key = `${conv.kind === "work" ? "work" : "chat"}:${conv.uid}`;
    // A row the copy doesn't hold that the list can't either: a new task
    // nothing was sent in yet, a self-check's.
    const A = this.S.AgentService;
    if (!this.rows.has(key) && !(conv.kind === "work" ? listedTask(A, conv) : A.liveChats.get(conv.uid) === conv)) {
      return;
    }
    this.#look(key);
  }

  #look(key) {
    if (this.timers.has(key)) {
      return;
    }
    const wait = Math.max(0, (this.sentAt.get(key) ?? -Infinity) + ROW_MS - Date.now());
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.#flush(key);
      }, wait)
    );
  }

  #flush(key) {
    if (this.ended) {
      return;
    }
    const had = this.rows.get(key);
    const row = rowOf(this.S, key);
    if (!row) {
      if (had !== undefined) {
        this.rows.delete(key);
        this.sentAt.delete(key);
        this.outbox.send({ event: "hub.list", params: { change: "remove", kind: key.slice(0, 4), id: key.slice(5) } });
      }
      return;
    }
    if (had === undefined && row.activeAt < this.since) {
      return;
    }
    const json = JSON.stringify(row);
    if (json === had) {
      return;
    }
    this.rows.set(key, json);
    this.sentAt.set(key, Date.now());
    this.outbox.send({ event: "hub.list", params: { change: "update", row } });
  }
}

let offChanges = null;

/**
 * Hear the sidebar's changes (AgentService.subscribeChanges) from the hub's
 * first call on the sidebar: a list watch's rows and a Chat watch's moves
 * come from them, and a Chat's message ids go with it between its tab and
 * the chats file (carryIds), so a client that reads it again has the same
 * ids. It costs a call per change, for as long as Zen runs.
 */
function listen(S) {
  offChanges ??= S.AgentService.subscribeChanges((conv, change) => {
    if (change.type === "letGo" && change.saved) {
      carryIds(
        change.messages.filter(m => S.chatMessage(m)),
        change.saved.messages
      );
    } else if (change.type === "shown" && change.saved) {
      carryIds(change.saved.messages, conv.messages);
    }
    for (const watch of [...listWatches]) {
      watch.noted(conv, change);
    }
    for (const watch of [...chatWatches]) {
      watch.noted(conv, change);
    }
  });
}

/**
 * The hub's ids of `from`'s messages to the messages of `to` in their
 * places: the same messages in order, in another form. letGoOfChat saves a
 * tab's chat with each message the file keeps (chatMessage) in order, and
 * chatForTab's restoreChat copies each saved one in order.
 */
function carryIds(from, to) {
  if (from.length !== to.length) {
    return;
  }
  for (let i = 0; i < from.length; i++) {
    const id = messageIds.get(from[i]);
    if (id && !messageIds.has(to[i])) {
      messageIds.set(to[i], id);
    }
  }
}

/**
 * The Chat `chatId` names and the tab that shows it, for hub.reply and
 * hub.continue: they act only through its tab, whose page a question goes
 * with, and never in a private window (chatTab).
 *
 * @returns {{chat: object, place: {win: Window, tab: Element}}}
 */
function chatInTab(A, chatId) {
  const ref = findChat(A, chatId);
  if (!ref) {
    throw notFound({ chatId });
  }
  const place = ref.conv && chatTab(ref.conv);
  if (!place) {
    throw tabClosed();
  }
  return { chat: ref.conv, place };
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
  // {since?, watch?} → {conversations}; with watch, hub.list events
  async "hub.list"(ctx, params) {
    const since = sinceOf(params);
    const watch = watchOf(params);
    const S = await sidebar();
    const conversations = listOf(S, since);
    const st = stateOf(ctx.conn);
    if (watch && !ctx.conn.closed) {
      // One per connection: watched again, the new answer is what its events change.
      st.list?.end();
      const w = new ListWatch(ctx.conn, S, since, conversations);
      st.list = w;
      ctx.after.push(() => w.outbox.open());
    }
    return { conversations };
  },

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

  // {taskId}, {space} or {chatId}, and watch? → a Work chat: {taskId, spaces,
  // title, state, busy, queued, archived, messages}; a Chat: {chatId, title,
  // harness, page, tabPage, tabOpen, busy, queued, offer, messages}; with
  // watch, hub.chat events
  async "hub.chat"(ctx, params) {
    const which = oneOf(params, ["taskId", "space", "chatId"]);
    const watch = watchOf(params);
    const S = await sidebar();
    const A = S.AgentService;
    let ref;
    let key;
    if (which.chatId !== undefined) {
      ref = findChat(A, which.chatId);
      if (!ref) {
        throw notFound({ chatId: which.chatId });
      }
      key = `chat:${ref.uid}`;
    } else {
      ref = { conv: chatOf(ctx.service, A, which) };
      key = `work:${ref.conv.uid}`;
    }
    const st = stateOf(ctx.conn);
    if (watch && !st.chats.has(key)) {
      // A Work chat the user removed since frees its place. A Chat's watch
      // ends as its chat goes.
      for (const [k, w] of st.chats) {
        if (w.chatId === null && (w.conv.forgotten || A.tasks.get(w.conv.uid) !== w.conv)) {
          w.end();
          st.chats.delete(k);
        }
      }
      if (st.chats.size >= WATCHES_MAX) {
        throw tooMany("chats", WATCHES_MAX, `a connection watches at most ${WATCHES_MAX} chats`);
      }
    }
    const snap = ref.conv?.kind === "work" ? snapshot(S, ref.conv) : chatSnapshot(S, ref);
    if (watch && !ctx.conn.closed) {
      // Watched again: the new snapshot is what its events change.
      st.chats.get(key)?.end();
      const w = new ChatWatch(ctx.conn, S, ref, snap, () => {
        if (st.chats.get(key) === w) {
          st.chats.delete(key);
        }
      });
      st.chats.set(key, w);
      ctx.after.push(() => w.outbox.open());
    }
    return snap.result;
  },

  // {taskId, text} → {taskId, queued}; {chatId, text} → {chatId, queued}
  async "hub.reply"(ctx, params) {
    const which = oneOf(params, ["taskId", "chatId"]);
    const text = textOf(params);
    const S = await sidebar();
    const A = S.AgentService;
    if (which.chatId !== undefined) {
      const { chat, place } = chatInTab(A, which.chatId);
      if (chat.queue.filter(item => item.source === "phone").length >= PHONE_QUEUED_MAX) {
        throw tooMany("queued", PHONE_QUEUED_MAX, `${PHONE_QUEUED_MAX} messages from the phone wait in this chat's queue already`);
      }
      // As the composer's Enter, through the glue of the chat's tab's
      // window: at once when the agent is idle, else queued for the turn's
      // end, and either way with the tab's page as it is when it goes out.
      // Marked as from the phone; send() gives a Chat's turn no phone rules.
      const item = place.win.ucAgentSidebar.enqueue(chat, { question: text, source: "phone" });
      return { chatId: which.chatId, queued: !!item };
    }
    const { taskId } = which;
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

  // {chatId} → {chatId, taskId}
  async "hub.continue"(ctx, params) {
    const chatId = chatIdOf(params);
    const S = await sidebar();
    const { chat, place } = chatInTab(S.AgentService, chatId);
    if (!chat.workOffer) {
      throw noOffer();
    }
    // The offer's press, in the window of the chat's tab, with nothing on
    // the screen changing (the glue's continueFromPhone): the new task's
    // first question is marked as from the phone, and its turn hears the
    // phone's rules, as hub.reply's Work messages do.
    const task = place.win.ucAgentSidebar.continueFromPhone?.(chat);
    if (!task) {
      throw noOffer();
    }
    return { chatId, taskId: task.uid };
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

  // {space}, {taskId}, {chatId} or {list: true} → {ok}: false when this connection had no such watch
  "hub.unwatch"(ctx, params) {
    const which = oneOf(params, ["space", "taskId", "chatId", "list"]);
    const st = stateOf(ctx.conn);
    if (which.list) {
      if (!st.list) {
        return { ok: false };
      }
      st.list.end();
      st.list = null;
      return { ok: true };
    }
    if (which.space !== undefined) {
      const outbox = st.spaces.get(which.space);
      if (!outbox) {
        return { ok: false };
      }
      st.spaces.delete(which.space);
      unwatchSteps(which.space, outbox);
      return { ok: true };
    }
    const key = which.taskId !== undefined ? `work:${which.taskId}` : `chat:${which.chatId}`;
    const watch = st.chats.get(key);
    if (!watch) {
      return { ok: false };
    }
    watch.end();
    st.chats.delete(key);
    return { ok: true };
  },
};
