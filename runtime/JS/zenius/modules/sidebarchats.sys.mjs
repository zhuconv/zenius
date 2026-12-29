// The sidebar's chats as the rest of the runtime reads them: which ones there
// are, and each message as the panel shows it. The hub's socket gives them to
// the user's phone (hub.sys.mjs), and chats.search and chats.read give them to
// the sidebar's own agents (methods/chats.sys.mjs), so both leave out the same
// things: tool inputs and results, a file's contents, a secret's words, a
// URL's query or fragment, and a private window's Chats.
//
// It's cross-owner work: the sidebar is the UI's. SPI.md "The hub's socket"
// lists what this module reads of it, always from its memory and never from
// its files, so a chat that Chats and tasks no longer has is gone here too.

import { ZenError } from "chrome://userscripts/content/zenius/modules/errors.sys.mjs";

const SIDEBAR = "chrome://userscripts/content/agent-sidebar/";

export const unavailable = (reason, message) => new ZenError("ZEN_SIDEBAR_UNAVAILABLE", message, { reason });

/**
 * The sidebar's service module (AgentService and its helpers), once a window
 * has started the sidebar, as methods/sidebar.sys.mjs asks.
 */
export async function loadSidebar() {
  let S;
  try {
    S = ChromeUtils.importESModule(`${SIDEBAR}AgentService.sys.mjs`);
  } catch {
    throw unavailable("no_sidebar", "this profile has no zenius agent sidebar");
  }
  if (!S.AgentService.base) {
    throw unavailable("no_sidebar", "no window has started zenius's agent sidebar");
  }
  // The tasks file and the chats file are read at the sidebar's start: their
  // tasks and Chats are found once they're in.
  await S.AgentService.tasksReady;
  await S.AgentService.chatsReady;
  return S;
}

// --- A message ---------------------------------------------------------------------

/** Each message's id for the hub (messageId). */
export const messageIds = new WeakMap();
let nextMessageId = 1;
/** serializeMessage's fields that are the sidebar's own: session and API message ids, what the session had been told, a step's raw title, the chats the panel links to: the one a read step names, and those a look gave. */
const BOOKKEEPING = ["after", "session", "messageId", "rawTitle", "detail", "chat", "looked"];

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
export function hubMessage(S, m, chat = false) {
  if (m.hidden) {
    return null;
  }
  if (m.role === "upload") {
    return uploadRow(S, m);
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
      if (m.role === "ask") {
        // An ask for a password or a code, by the panel's own test: its card
        // masks every field of words, and hub.answer leaves it to the
        // computer, Skip included.
        out.credential = S.isCredentialAsk(m);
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

/**
 * An upload card (the sidebar's AgentService.askUpload) as the phone gets it:
 * a permission row, which today's app shows and answers with hub.permission,
 * its two options Upload and Don't upload (the maintainer's answer 4 on
 * issue #13). `answer` is null while it's open, "upload" or "skip" once the
 * user answered, else "cancelled". It adds the card's files (name, kind,
 * size, thumbnail), the receiving page's host, the tab's when that page is a
 * frame of another site (frameOf), and the card's own line once it's
 * settled (result). Never the files' bytes or where they're kept. Its title
 * has the words of the task's Needs you line, host first, with the whole
 * name: the app cuts it at its end, which takes the name, never the host
 * (uploadLine).
 */
function uploadRow(S, m) {
  return {
    id: messageId(m),
    role: "permission",
    title: S.uploadLine(m, { clean: value => S.oneLine(value, Infinity) }),
    options: S.UPLOAD_OPTIONS.map(option => ({ ...option })),
    answer: m.answer ?? null,
    files: (m.files ?? []).map(({ name, kind, size, thumb }) => ({ name, kind, size, thumb: thumb ?? null })),
    host: m.host,
    frameOf: m.frameOf ?? null,
    result: S.uploadResult(m) || null,
  };
}

/** A page as the hub gives one: {url, title}, the url without query or fragment (pageAddress), the title "" when it's the address (pageTitle); null without a url. */
export function pageOf(S, page) {
  const url = typeof page?.url === "string" ? page.url : "";
  return url ? { url: S.pageAddress(url), title: S.pageTitle({ url, title: page.title }) } : null;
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

// --- The chats ----------------------------------------------------------------------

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
export function findChat(A, uid) {
  const conv = A.liveChats.get(uid);
  if (conv?.kind === "chat" && conv.keep && !conv.scope && !conv.forgotten) {
    return { uid, conv, saved: null };
  }
  const saved = A.savedChats.get(uid);
  return saved && Array.isArray(saved.messages) ? { uid, conv: null, saved } : null;
}

/** Whether a Chat has a question: hub.list lists it then, as the directory does. */
export const asked = chat => (chat.conv ? chat.conv.messages : chat.saved.messages).some(m => m?.role === "user");

/** Is `conv` a task the list holds: the sidebar's own, not a self-check's (scope) or another program's (external, which has no chat)? */
export const listedTask = (A, conv) => conv.kind === "work" && !conv.scope && !conv.external && A.tasks.get(conv.uid) === conv;

/**
 * The sidebar's chats, as Chats and tasks lists them: its Work chats,
 * archived ones included, and its Chats with a question, a tab's and a saved
 * one's. A task another program drives has no chat.
 *
 * @returns {({kind: "work", uid: string, conv: object}|({kind: "chat"} & ChatRef))[]}
 */
export function listedChats(A) {
  const chats = [];
  for (const conv of A.tasks.values()) {
    if (listedTask(A, conv)) {
      chats.push({ kind: "work", uid: conv.uid, conv });
    }
  }
  for (const uid of new Set([...A.liveChats.keys(), ...A.savedChats.keys()])) {
    const chat = findChat(A, uid);
    if (chat && asked(chat)) {
      chats.push({ kind: "chat", ...chat });
    }
  }
  return chats;
}
