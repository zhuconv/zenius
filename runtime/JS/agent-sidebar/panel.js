/* Agent Sidebar, the panel inside Zen's sidebar. It shows one conversation:
 * the selected tab's (Chat) or a task's (Work), picked with the Chat | Work
 * switch in the question box's bottom row. The header shows only the chat's
 * title: the tab's page, or the task, with the button that opens the list of
 * tasks over the page (directory.sys.mjs). The panel lets the user pick the
 * agent and model (one menu, grouped by agent) and the effort, takes attached
 * files, sends questions through agent-sidebar.uc.js, shows each tool call as
 * a step the user can read, lets the user edit a question and ask again from
 * there, and copies or saves answers. docs/agent-sidebar.md lists the ids
 * that tests go by. */

import { marked } from "./vendor/marked.esm.js";
import { imageFromClipboard, kindOf, readAttachment, Refused } from "./attachments.mjs";
import { copyText, extensionFor, fileName, saveText } from "./saving.mjs";
import { mountFeedback } from "./feedback.mjs";
import { isolated, setLabelled } from "./labels.mjs";
import { chatPlaces } from "./chatnames.mjs";

const { AgentService, USER_SEND, editLossText, isCredentialAsk, MODEL_OPTION, EFFORT_OPTIONS, optionValues, concreteModel, modelGeneration, newestModels, STATE_LABELS, age, ago, pageAddress, pageTitle, remoteSource, remoteEnd, accountsLeftLine, ownTaskName, taskName, taskTip, SCRIPT_LINES_FIRST } = ChromeUtils.importESModule(
  new URL("AgentService.sys.mjs", import.meta.url).href
);
const { ENDED_TEXT, replyLine, sourceParts } = ChromeUtils.importESModule(new URL("external.sys.mjs", import.meta.url).href);
const { CLI_NAMES } = ChromeUtils.importESModule(new URL("builtin.sys.mjs", import.meta.url).href);
// What a task's menus offer and say, shared with All tasks' right-click menu.
const TaskMenu = ChromeUtils.importESModule(new URL("taskmenu.sys.mjs", import.meta.url).href);
// The upload card's words, all in one module (issue #13's C).
const { UPLOAD_NAMES, UPLOAD_TEXT, resultOf, sizeText, textParts, titleOf } = ChromeUtils.importESModule(new URL("uploadcard.sys.mjs", import.meta.url).href);
const glue = window.browsingContext.topChromeWindow.ucAgentSidebar;
// A window that let its glue go (unload, or the self-check window's cleanup)
// gets no panel: without glue.scope, the panel would list and subscribe to
// the user's own tasks. A browser window sets its glue before it registers
// the panel, so a panel there always has one.
if (!glue) {
  throw new Error("agent-sidebar: the panel's window has no glue");
}
const parser = Cc["@mozilla.org/parserutils;1"].getService(Ci.nsIParserUtils);
const BLANK = Services.io.newURI("about:blank");
const PREF_MAX_CHARS = "uc.agent-sidebar.max-page-chars";
const PLACEHOLDERS = {
  chat: "Ask about this page…",
  task: "Describe the task…",
  reply: "Reply to the agent…",
};
const DEFAULT_FAVICON = "chrome://global/skin/icons/defaultFavicon.svg";
const CTRL_TAB = Services.appinfo.OS === "Darwin" ? "⌃Tab" : "Ctrl+Tab";
// Steer's keys: Cmd+Enter on a Mac, Ctrl+Enter elsewhere.
const STEER_KEY = Services.appinfo.OS === "Darwin" ? "⌘Enter" : "Ctrl+Enter";
// The sidebar's own key, as this window bound it (the glue's shortcut, from
// uc.agent-sidebar.shortcut): ⌘⇧A on the Mac by default, Ctrl+Shift+A
// elsewhere. Close and the empty chat say it.
for (const el of document.querySelectorAll("[data-shortcut]")) {
  el.textContent = glue.shortcut || el.textContent;
}
const steerKey = event => (Services.appinfo.OS === "Darwin" ? event.metaKey : event.ctrlKey);
// The live card's picture is drawn again this often while the agent works.
const LIVE_EVERY_MS = 2000;

const $ = id => document.getElementById(id);
const els = {
  header: $("header"),
  dir: $("dir"),
  favicon: $("favicon"),
  title: $("title"),
  handoff: $("handoff"),
  handoffTitle: $("handoff-title"),
  handoffWords: $("handoff-words"),
  handoffClears: $("handoff-clears"),
  handoffAfter: $("handoff-after"),
  handoffSecret: $("handoff-secret"),
  handoffSecretBox: $("handoff-secret-box"),
  handoffSecretSign: $("handoff-secret-sign"),
  handoffShow: $("handoff-show"),
  handoffResume: $("handoff-resume"),
  live: $("live"),
  liveShot: $("live-shot"),
  liveText: $("live-text"),
  liveSrc: $("live-src"),
  remoteEnd: $("remote-end"),
  accountsLeft: $("accounts-left"),
  arrival: $("arrival"),
  arrivalText: $("arrival-text"),
  arrivalWatch: $("arrival-watch"),
  arrivalStop: $("arrival-stop"),
  arrivalClose: $("arrival-close"),
  watch: $("watch"),
  watchHint: $("watch-hint"),
  takeOver: $("take-over"),
  toChat: $("to-chat"),
  toWork: $("to-work"),
  needs: $("needs"),
  more: $("more"),
  menu: $("menu"),
  newChat: $("new-chat"),
  newTask: $("new-task"),
  renameTask: $("rename-task"),
  archiveTask: $("archive-task"),
  messages: $("messages"),
  empty: $("empty"),
  noAgent: $("no-agent"),
  earlier: $("earlier"),
  earlierText: $("earlier-text"),
  earlierOpen: $("earlier-open"),
  pick: $("pick"),
  pickModel: $("pick-model"),
  pickEffort: $("pick-effort"),
  picker: $("picker"),
  pickSearch: $("pick-search"),
  pickFam: $("pick-fam"),
  pickNote: $("pick-note"),
  pickList: $("pick-list"),
  pickFly: $("pick-fly"),
  box: $("box"),
  handback: $("handback"),
  handbackText: $("handback-text"),
  handbackKeep: $("handback-keep"),
  input: $("input"),
  send: $("send"),
  stop: $("stop"),
  steer: $("steer"),
  queue: $("queue"),
  queueList: $("queue-list"),
  chip: $("chip"),
  chipText: $("chip-text"),
  attachments: $("attachments"),
  attach: $("attach"),
  fileInput: $("file-input"),
  extBar: $("ext-bar"),
  extBarText: $("ext-bar-text"),
  extStop: $("ext-stop"),
  archivedBar: $("archived-bar"),
  archivedText: $("archived-text"),
  unarchive: $("unarchive"),
  offer: $("offer"),
  offerGo: $("offer-go"),
  offerClose: $("offer-close"),
  answerMenu: $("answer-menu"),
  answerRetry: $("answer-retry"),
  answerBranch: $("answer-branch"),
};

let conv = null;
let unsubscribe = null;
let editing = null; // the question being edited: { message, el }
let renaming = null; // the task whose name the header edits: { conv, field, start }, start being the name it began with (startRename)
// The last send whose files are still being read, { conv, back }: its chat's
// box says so and takes no other send meanwhile (waits). back is the chat's
// count of queued messages come back into its box (conv.backToBox) when the
// send began: once it has moved, the send is off (composed), and the box
// takes the next send, whichever chat was shown when they came back. This
// holds one send of one chat.
let waitingFor = null;
// A self-check window's panel lists and counts its own tasks alone, and has
// no agent to pick (glue.scope; selfcheck.sys.mjs). A browser window's has none.
const scope = glue?.scope ?? null;
let harnesses = AgentService.harnessList(scope);
// Each conversation keeps its own list of message elements while the panel is
// open, so switching tabs swaps lists instead of rendering every answer again.
const lists = new WeakMap(); // conversation -> <div class="list">
const rendered = new WeakMap(); // message -> { el, v }
const messageOf = new WeakMap(); // message element -> message
// While an answer streams, render at most this often (the Markdown of the
// whole answer is parsed again each time).
const RENDER_INTERVAL = 50;
let renderTimer = null;
let lastRender = 0;

// --- Rendering --------------------------------------------------------------

// The attributes an answer's HTML keeps once sanitized. An id or a class
// could pass part of an answer for the panel's own: a look-alike "The agent
// wants to:" line, or a second #send for the tests' hooks. A code block's
// language stays, for Save as.
const KEPT_ATTRIBUTES = { a: ["href"], ol: ["start"], th: ["align"], td: ["align"], code: ["class"] };

/** Markdown from the model, through Firefox's HTML sanitizer: no scripts,
 * no event handlers, no forms or media; then only KEPT_ATTRIBUTES, and links
 * that show where they go. */
function renderMarkdown(el, markdown) {
  const html = marked.parse(markdown || "", { gfm: true, async: false });
  const fragment = parser.parseFragment(
    html,
    Ci.nsIParserUtils.SanitizerDropForms | Ci.nsIParserUtils.SanitizerDropMedia,
    false,
    BLANK,
    el
  );
  for (const node of fragment.querySelectorAll("*")) {
    const kept = KEPT_ATTRIBUTES[node.localName] ?? [];
    for (const { name } of [...node.attributes]) {
      if (!kept.includes(name)) {
        node.removeAttribute(name);
      }
    }
    if (node.localName === "code" && node.hasAttribute("class") && !/^language-[\w+#.-]{1,32}$/.test(node.className)) {
      node.removeAttribute("class");
    }
  }
  for (const link of fragment.querySelectorAll("a")) {
    showHost(link);
  }
  el.replaceChildren(fragment);
}

/** A web link shows its host after its text, unless the text already names
 * that host, and its address on hover. Any other link becomes its text. */
function showHost(link) {
  let url = null;
  try {
    url = new URL(link.getAttribute("href") ?? "");
  } catch {}
  if (!url || !/^https?:$/.test(url.protocol)) {
    link.replaceWith(...link.childNodes);
    return;
  }
  link.title = url.href;
  const text = link.textContent.trim();
  let named = null;
  try {
    named = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).host;
  } catch {}
  if (named !== url.host) {
    link.append(span("host", url.host));
  }
}

function div(className, text) {
  const el = document.createElement("div");
  el.className = className;
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

/**
 * Fill `el` with a task's source ("From <label> on <address>", remoteSource;
 * "<agent> on <terminal>", sourceParts), its address or terminal, the last
 * isolate, set apart as a chip. The text stays the same. The isolate's marks
 * stay outside the chip: Gecko breaks a line after a leading one even in a
 * nowrap span, which leaves a sliver of the chip on the line before (seen in
 * Zen's narrow sidebar).
 */
function fillSource(el, text) {
  const end = text.lastIndexOf("\u2069");
  const start = end < 0 ? -1 : text.lastIndexOf("\u2068", end);
  if (start < 0) {
    el.textContent = text;
  } else {
    el.replaceChildren(text.slice(0, start + 1), span("addr", text.slice(start + 1, end)), text.slice(end));
  }
  return el;
}

/**
 * An age as a phrase ends with it, short as the panel's ages are: "2 min
 * ago", or "just now" ("Finished 2 min ago"). AgentService's ago() spells
 * it out ("5 minutes ago") for the way back.
 */
function minAgo(since) {
  const when = age(since);
  return when === "now" ? "just now" : `${when} ago`;
}

function span(className, text) {
  const el = document.createElement("span");
  el.className = className;
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

const FILE_ICONS = { image: "🖼", pdf: "📕", text: "📄" };

/** An attached file: its thumbnail, or an icon for its kind. */
function fileBadge(file, className) {
  const el = div(className);
  el.title = file.info ? `${file.name} · ${file.info}` : file.name;
  if (file.thumb) {
    const img = document.createElement("img");
    img.src = file.thumb;
    img.alt = "";
    el.append(img);
  } else {
    el.append(div("icon", FILE_ICONS[file.kind] ?? FILE_ICONS.text));
  }
  return el;
}

function listFor(c) {
  let list = lists.get(c);
  if (!list) {
    list = c.external ? externalView() : div("list");
    lists.set(c, list);
  }
  return list;
}

// --- A task the sidebar doesn't drive (external.sys.mjs) ---------------------
//
// Read-only, since another program drives it: where it's driven from, its steps
// from the runtime's own record (the input layer's ring), a card while it needs the
// user, then the live card. Every part from the page or the agent goes in as
// text, and each name a step quotes sits in its own isolate, so a step can't
// pass for a row of the panel's or pull the panel's words around.

function externalView() {
  const view = div("list ext-view");
  const src = div("ext-src");
  src.id = "ext-src";
  const steps = div("ext-steps");
  steps.id = "ext-steps";
  view.append(src, steps);
  return view;
}

/** One line of text, at most `max` characters, for what a step or the agent says. */
function plainText(text, max) {
  return typeof text === "string" ? text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, max) : "";
}

/**
 * A step's text, each double-quoted name in its own isolate (dir="auto"):
 * the input layer quotes a page's names and turns quote marks inside them into
 * apostrophes, so the pairs can't mix ('Drag "Card" to "Done"').
 */
function fillStepText(el, text) {
  const parts = text.split('"');
  const nodes = [];
  parts.forEach((part, i) => {
    if (i % 2 === 1 && i < parts.length - 1) {
      const name = span("ext-name", part);
      name.dir = "auto";
      nodes.push('"', name, '"');
    } else if (part) {
      nodes.push(i % 2 === 1 ? `"${part}` : part);
    }
  });
  el.replaceChildren(...nodes);
}

/** "14:03:27": when a step began. */
function clockTime(at) {
  return Number.isFinite(at) ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "";
}

/** A step's row: its text, its page when the task has more than one, its
 * outcome, its time (unless `time` is false: a script's line). `prev` is the
 * step before it: the look shows a page where it changes (data-same-page).
 * A call its client canceled, or whose connection closed, ended without
 * acting: the runtime's "stopped", shown as the sidebar's own stopped steps
 * are, not as a failure. */
function stepRow(step, withPage, prev = null, { time = true } = {}) {
  const outcome = ["running", "ok", "stopped"].includes(step.outcome) ? step.outcome : "failed";
  const row = div("ext-step");
  if (Number.isSafeInteger(step.id)) {
    row.dataset.step = String(step.id);
  }
  row.dataset.outcome = outcome;
  const text = span("ext-text");
  fillStepText(text, plainText(step.text, 300));
  row.append(text);
  if (withPage && step.page) {
    row.append(span("ext-page", plainText(step.page, 40)));
    if (prev?.page === step.page) {
      row.dataset.samePage = "true";
    }
  }
  row.append(span("ext-outcome", outcome === "failed" ? plainText(String(step.outcome ?? ""), 60) : ""));
  if (time) {
    row.append(span("ext-time", clockTime(step.at)));
  }
  return row;
}

/** The external view's source line, steps and needs card, from the task as it stands. */
function renderExternal() {
  if (!conv?.external) {
    return;
  }
  const view = listFor(conv);
  // The task's state, for the look: a running step waits for the user while
  // it needs them, and has stopped once the task ended.
  view.dataset.state = conv.task.state;
  const src = view.querySelector(".ext-src");
  const parts = sourceParts(conv.from);
  const line = `Read-only, driven from ${parts ? parts.text : "elsewhere"}`;
  if (parts?.terminal) {
    fillSource(src, line);
  } else {
    src.textContent = line;
  }
  const steps = AgentService.externalTasks()?.steps(conv) ?? [];
  const withPage = new Set(steps.map(step => step.page).filter(Boolean)).size > 1;
  const box = view.querySelector(".ext-steps");
  // As the chat's drawings (renderMessages): after a wheel or trackpad
  // scroll up, the view stays where the user put it, near the end or not.
  const bottom = !scrolledUp && nearBottom();
  box.replaceChildren(...(steps.length ? steps.map((step, i) => stepRow(step, withPage, steps[i - 1])) : [div("ext-empty", "No steps yet")]));
  view.querySelector(".ext-needs")?.remove();
  // A hand-off has the hand-off card, with the agent's whole message
  // (renderHandOff); this one stays for the other ways a task waits for the
  // user (a page's permission prompt, a choice).
  if (conv.task.state === "needs" && !AgentService.handOff(conv)) {
    const card = div("ext-needs");
    const text = span("ext-needs-text", conv.task.text);
    text.dir = "auto";
    const watch = document.createElement("button");
    watch.className = "ghost";
    watch.textContent = "Watch";
    watch.addEventListener("click", () => {
      if (conv?.external) {
        glue.watch(conv.uid).then(shown => shown || renderLive());
      }
    });
    card.append(span("ext-needs-title", "Needs you"), text, watch);
    view.append(card);
  }
  if (bottom) {
    toEnd();
  }
  renderExternalBar();
}

/** The composer's line for an external task: Stop while it runs, how it ended once done. */
function renderExternalBar() {
  // An archived one has the archived bar instead (renderArchivedBar).
  const external = !!conv?.external && !conv.archivedAt;
  els.extBar.hidden = !external;
  if (!external) {
    return;
  }
  const done = conv.task.state === "done";
  els.extBarText.textContent = done ? `${ENDED_TEXT[conv.ended] ?? "Ended"} ${minAgo(conv.endedAt || conv.task.since)}` : replyLine(conv);
  els.extStop.hidden = done;
  // How it ended, for the look's mark.
  if (done && ENDED_TEXT[conv.ended]) {
    els.extBar.dataset.ended = conv.ended;
  } else {
    delete els.extBar.dataset.ended;
  }
}

/**
 * The composer's line for an archived task (AgentService.archiveTask), in
 * the box's place: since when, and Unarchive, which brings it back to the
 * list. Own and external alike.
 */
function renderArchivedBar() {
  const archived = conv?.kind === "work" && !!conv.archivedAt;
  els.archivedBar.hidden = !archived;
  if (archived) {
    // Since when is the tooltip's: the bar says only what the box's place
    // shows already.
    els.archivedText.textContent = "Archived";
    els.archivedText.title = `Archived ${minAgo(conv.archivedAt)}`;
  }
}

/** Icon buttons, [action, title] each: copy and save for a whole answer or one
 * code block, edit for a question. */
function actionRow(buttons) {
  const row = div("actions");
  for (const [action, title] of buttons) {
    const button = document.createElement("button");
    button.className = `icon ${action}`;
    button.dataset.action = action;
    button.title = title;
    button.setAttribute("aria-label", title);
    row.append(button);
  }
  return row;
}

function languageOf(code) {
  return code?.className.match(/(?:^|\s)language-(\S+)/)?.[1] ?? "";
}

/** Give each code block of a finished answer its own buttons. */
function addCodeActions(body) {
  for (const pre of body.querySelectorAll("pre")) {
    const block = div("code");
    pre.replaceWith(block);
    const extension = extensionFor(languageOf(pre.querySelector("code")));
    block.append(pre, actionRow([["copy", "Copy the code"], ["save", `Save as .${extension}`]]));
  }
}

/**
 * A Chat question's page link, or null: on a question that attached its
 * page, or was asked on another page than the question before it. The link
 * shows the page's address (pageAddress: no query or fragment, which may hold
 * a token; a local file's name) and title (pageTitle); a click opens the page
 * as the chat keeps it (the messages' click handler, the glue's
 * openChatPage).
 */
function pageLinkOf(message) {
  const url = message.page?.url;
  const index = conv?.kind === "chat" ? conv.messages.indexOf(message) : -1;
  if (index < 0 || message.hidden || typeof url !== "string" || !/^(https?|file):/.test(url)) {
    return null;
  }
  const before = conv.messages.slice(0, index).findLast(m => m.role === "user" && m.page?.url);
  if (!message.attached && before?.page.url === url) {
    return null;
  }
  return { address: pageAddress(url), title: pageTitle(message.page) };
}

/** One of a question's page link buttons (pageLinkOf). */
function pageLinkButton(link, className = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `meta-link ${className}`.trim();
  button.title = [link.title, link.address].filter(Boolean).join("\n");
  return button;
}

/**
 * The chat a task's first question took along (Continue in Work,
 * AgentService.continueInWork), over its words: the page it was about, how
 * many of its messages came, Show for them, each cut to a few lines, and
 * Open chat, back to the chat itself while it's kept (glue.openChat).
 */
function fillCarried(el, carried) {
  const messages = (Array.isArray(carried?.messages) ? carried.messages : []).filter(m => typeof m?.text === "string");
  const title = pageTitle(carried) || pageAddress(String(carried?.url ?? ""));
  const head = div("carried-head", title ? `From your chat about “${title}”` : "From your chat");
  head.dir = "auto";
  const count = `${messages.length} ${messages.length === 1 ? "message" : "messages"}`;
  const meta = div("carried-meta");
  meta.append(span("carried-count", carried?.cut ? `${count}, the latest` : count));
  const list = div("carried-list");
  list.hidden = true;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.textContent = "Show";
  toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", () => {
    if (!list.childElementCount) {
      for (const m of messages) {
        const line = div(`carried-line ${m.role === "user" ? "user" : "answer"}`);
        const who = document.createElement("b");
        who.textContent = m.role === "user" ? "You: " : "Chat: ";
        line.append(who, m.text);
        line.dir = "auto";
        list.append(line);
      }
    }
    list.hidden = !list.hidden;
    toggle.textContent = list.hidden ? "Show" : "Hide";
    toggle.setAttribute("aria-expanded", String(!list.hidden));
  });
  meta.append(toggle);
  const uid = typeof carried?.uid === "string" ? carried.uid : "";
  if (uid && glue?.keepsChats) {
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Open chat";
    open.title = "The chat in its tab, as it is now";
    open.addEventListener("click", async event => {
      if (event.isTrusted && !(await glue.openChat?.(uid))) {
        open.replaceWith(span("carried-gone", CHAT_GONE));
      }
    });
    meta.append(open);
  }
  el.replaceChildren(head, meta, list);
  return el;
}

/** A question: where it came from, the passage it is about, its files, its
 * text, its page and a link to it, and a button to edit it. A task's first
 * question may carry a chat (fillCarried). */
function fillQuestion(el, message) {
  const parts = [];
  if (message.carried) {
    parts.push(fillCarried(div("carried"), message.carried));
  }
  if (message.steered) {
    // Sent into the running turn (Steer, Cmd+Enter): the answer above it was
    // still coming, and it goes on below.
    parts.push(div("src", "steered into the agent's turn"));
  }
  if (message.source === "urlbar") {
    parts.push(div("src", "from the address bar"));
  } else if (message.source === "phone") {
    // The user sent it from their phone, through their own app (zenius's
    // hub socket), in Work or in Chat, with the same line: a Work turn left
    // the steps that can't be undone to them, and Chat's agent only reads.
    parts.push(div("src", "from your phone"));
  } else if (message.source === "remote") {
    // Another of the user's agents sent it (remote tasks): which one.
    const from = remoteSource(conv);
    if (from) {
      parts.push(fillSource(div("src"), from));
    }
  }
  if (message.selection) {
    parts.push(div("selection", message.selection));
  }
  if (message.files?.length) {
    const row = div("files");
    for (const file of message.files) {
      const badge = fileBadge(file, `file ${file.kind}`);
      badge.append(div("name", file.name));
      row.append(badge);
    }
    parts.push(row);
  }
  parts.push(div("text", message.text));
  const link = pageLinkOf(message);
  if (message.attached) {
    // One phrase, the page's title quoted as the cards quote names: 'Page
    // “Flights to Tokyo” attached'. The title sits in its own isolate, as a
    // step's quoted names do. With a page link, the phrase is one too. A
    // title that is the page's address isn't one (pageTitle).
    const what = message.attached.kind === "pdf" ? "PDF" : "Page";
    const how = message.attached.update ? "updated" : "attached";
    const cut = message.attached.truncated ? ", truncated" : "";
    const title = pageTitle(message.page);
    const meta = div("meta");
    const phrase = link ? pageLinkButton(link) : meta;
    if (link) {
      meta.append(phrase);
    }
    if (title) {
      const name = span("meta-title", title);
      name.dir = "auto";
      phrase.append(`${what} “`, name, `” ${how}${cut}`);
    } else {
      phrase.textContent = `${what} ${how}${cut}`;
    }
    parts.push(meta);
  }
  if (link) {
    const row = div("meta-url-row");
    const address = pageLinkButton(link, "meta-url");
    address.textContent = `↗ ${link.address}`;
    row.append(address);
    parts.push(row);
  }
  parts.push(actionRow([["edit", "Edit"]]));
  el.replaceChildren(...parts);
}

// --- The agent's own question (the explicit ask) ------------------------------
//
// AgentService turns an agent's ask (elicitation/create: Claude Code's
// AskUserQuestion, Codex's request_user_input, an MCP server's form) into
// { role: "ask", title, questions: [{ key, text, header, multi, options:
// [{ value, label, description }], other, secret }], answer }, and answers it
// with answerAsk(conv, message, { [key]: { picks, text } } or null for Skip).
// The card is Needs you's: the question with its options as buttons. With
// one question of one pick, a click answers at once; otherwise the picks wait
// for Send. Words go in the question box (Enter), which answers the first
// question that takes words; a secret one has a masked field of its own in
// the card, since the box's text is the chat's draft, which Stop puts back.
// The card names who asks: the chat's agent, or an MCP server (message.from).
// An ask for a password or a code (AgentService's isCredentialAsk) masks
// every field of words and says in a fixed line where those go: an injected
// agent can ask, but only the prompt kept passwords in the site.
// AgentService keeps none of its answer. A masked question shows its field
// right under it, and its options after the field as quiet pills, each
// one's description its tooltip.

/** The card's own line on an ask for a password or a code, which nothing the agent sends can change. */
const CREDENTIAL_LINE = "Passwords and codes go into the site itself: use Take over to sign in.";
/** Its Take over, the live card's button in the panel's ink, set like it (labels.mjs). */
const CREDENTIAL_NAMES = { "Take over": "label-ink" };

/** Who asks: an MCP server's name for its form (message.from), else the chat's agent. */
function askerOf(message) {
  return message.from || harnesses.find(h => h.id === conv?.harness)?.name || conv?.harness || "The agent";
}

/** What the user gave each question of an open ask so far: { picks, text } by key. */
const askState = new WeakMap();

function heldFor(message) {
  let held = askState.get(message);
  if (!held) {
    held = new Map(message.questions.map(q => [q.key, { picks: [], text: "" }]));
    askState.set(message, held);
  }
  return held;
}

/** The agent's open ask in `target`, which it waits on: the box answers it. */
function openAsk(target = conv) {
  return target?.busy ? target.messages.findLast(m => m.role === "ask" && m.answer === null) : null;
}

/** One question of one pick, with no masked field: its option's click is the whole answer. */
function answersAtOnce(message) {
  const [q, ...rest] = message.questions;
  return !!q && !rest.length && !q.multi && !masked(message, q) && q.options.length > 0;
}

/** Whether `q` takes words at all: its "other" field, or a question of words only. */
function wordsFor(q) {
  // Mirrored for the phone's answers in hub.sys.mjs's askChecked: change both.
  return !!q.other || !q.options.length;
}

/** Whether `q`'s words go in a masked field of the card's own: a secret, or any of an ask for a password or a code. */
function masked(message, q) {
  return q.secret || (wordsFor(q) && isCredentialAsk(message));
}

/** Whether the question box's words can answer `q`. */
function takesWords(message, q) {
  return wordsFor(q) && !masked(message, q);
}

function isAnswered(held) {
  return held.picks.length > 0 || !!held.text.trim();
}

/** Every question has a pick or words: Send may go. */
function askComplete(message) {
  // Mirrored for the phone's answers in hub.sys.mjs's askChecked: change both.
  const held = heldFor(message);
  return message.questions.every(q => isAnswered(held.get(q.key)));
}

/** The answers answerAsk takes, from what the card holds. */
function askAnswers(message) {
  const held = heldFor(message);
  const answers = {};
  for (const q of message.questions) {
    const { picks, text } = held.get(q.key);
    if (picks.length || text.trim()) {
      answers[q.key] = { picks: [...picks], text: text.trim() };
    }
  }
  return answers;
}

function sendAsk(message, answers) {
  if (message.answer === null && conv?.messages.includes(message)) {
    AgentService.answerAsk(conv, message, answers);
    followUp(conv);
  }
}

/** Words from the question box for the first question that takes them and has no answer yet: they answer it, and the ask goes once every question has one. */
function askWords(message, words) {
  const held = heldFor(message);
  const q =
    message.questions.find(q => takesWords(message, q) && !isAnswered(held.get(q.key))) ??
    message.questions.find(q => takesWords(message, q));
  if (!q) {
    return false;
  }
  held.get(q.key).text = words;
  if (askComplete(message)) {
    sendAsk(message, askAnswers(message));
  } else {
    const entry = rendered.get(message);
    if (entry) {
      fillAsk(entry.el, message);
    }
  }
  return true;
}

/** Questions as one line: "Which date? Which seat?", a comma after one without its own mark. */
function questionsLine(texts) {
  const asked = texts.map(text => String(text ?? "").trim()).filter(Boolean);
  return asked.map((text, i) => (i < asked.length - 1 && !/[.!?。！？]$/.test(text) ? `${text},` : text)).join(" ");
}

/** The card of an ask: open, its question and options; answered, what the user said. */
function fillAsk(el, message) {
  const first = message.questions[0];
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", `${askerOf(message)} asks: ${first?.text || message.title || ""}`);
  if (message.answer !== null) {
    el.classList.add("answered");
    const { action, summary } = message.answer;
    const said = action === "accept" ? `→ ${summary ?? ""}` : action === "decline" ? "Skipped" : "Not answered";
    // The question it answers: the ask's own title, else its questions', one
    // after another, each ending in its own mark, else a comma.
    const asked = message.title || questionsLine(message.questions.map(q => q.text));
    el.replaceChildren(div("ask-text", asked), div("ask-answer", said));
    // What the user typed, a secret's too, lives no longer than the card's question.
    askState.delete(message);
    return;
  }
  el.classList.remove("answered");
  const held = heldFor(message);
  // Needs you's dot and color, with the agent that asks: in Work, the user's
  // tasks may run on different agents.
  const parts = [div("ask-title", `${askerOf(message)} asks`)];
  if (isCredentialAsk(message)) {
    const guard = div("ask-guard");
    setLabelled(guard, CREDENTIAL_LINE, CREDENTIAL_NAMES);
    parts.push(guard);
  }
  if (message.title) {
    parts.push(div("ask-lead", message.title));
  }
  const send = document.createElement("button");
  send.className = "pill ask-send";
  send.textContent = "Send";
  const update = () => {
    send.disabled = !askComplete(message);
  };
  for (const q of message.questions) {
    const box = div("ask-q");
    if (q.header) {
      box.append(span("ask-header", q.header));
    }
    box.append(div("ask-text", q.text));
    // A masked question's field comes first, since its answer goes there,
    // and its options follow as one row of quiet pills: Claude Code's
    // AskUserQuestion brings 2 to 4 options even for a code.
    const hidden = masked(message, q);
    let list = null;
    if (q.options.length) {
      list = div(hidden ? "ask-pills" : "ask-options");
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", q.text);
      const buttons = new Map();
      const press = () => {
        for (const [button, value] of buttons) {
          button.setAttribute("aria-pressed", String(held.get(q.key).picks.includes(value)));
        }
      };
      for (const option of q.options) {
        const button = document.createElement("button");
        if (hidden) {
          button.className = "ask-pill";
          button.textContent = option.label;
          if (option.description) {
            button.title = option.description;
          }
        } else {
          button.className = q.multi ? "ask-opt multi" : "ask-opt";
          button.append(span("label", option.label));
          if (option.description) {
            button.append(span("desc", option.description));
          }
        }
        button.addEventListener("click", () => {
          if (answersAtOnce(message)) {
            sendAsk(message, { [q.key]: { picks: [option.value], text: "" } });
            return;
          }
          const mine = held.get(q.key);
          // Mirrored for the phone's answers in hub.sys.mjs's askChecked: change both.
          mine.picks = !q.multi
            ? [option.value]
            : mine.picks.includes(option.value)
              ? mine.picks.filter(value => value !== option.value)
              : [...mine.picks, option.value];
          press();
          update();
        });
        buttons.set(button, option.value);
        list.append(button);
      }
      press();
      if (!hidden) {
        box.append(list);
      }
    }
    if (hidden) {
      const input = document.createElement("input");
      input.type = "password";
      input.className = "ask-secret";
      input.autocomplete = "off";
      input.spellcheck = false;
      // Beside options, the field is the adapter's "Other" box, which is
      // what Claude tells the user to type in ("type the code in Other").
      input.placeholder = q.options.length ? "Other: hidden as you type" : "Hidden as you type. It goes to the agent, not into the chat.";
      input.setAttribute("aria-label", q.text);
      input.value = held.get(q.key).text;
      input.addEventListener("input", () => {
        held.get(q.key).text = input.value;
        update();
      });
      input.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          if (askComplete(message)) {
            sendAsk(message, askAnswers(message));
          }
        }
      });
      box.append(input);
      if (list) {
        box.append(list);
      }
    } else if (takesWords(message, q) && held.get(q.key).text) {
      // Words the box gave this question while others still wait.
      box.append(div("ask-words", held.get(q.key).text));
    }
    parts.push(box);
  }
  const actions = div("ask-actions");
  actions.append(
    span("ask-hint", message.questions.some(q => takesWords(message, q)) ? "Or answer in your own words below." : "")
  );
  const skip = document.createElement("button");
  skip.className = "ask-skip";
  skip.textContent = "Skip";
  skip.addEventListener("click", () => sendAsk(message, null));
  actions.append(skip);
  if (!answersAtOnce(message)) {
    send.addEventListener("click", () => sendAsk(message, askAnswers(message)));
    actions.append(send);
  }
  update();
  parts.push(actions);
  el.replaceChildren(...parts);
}

// --- The upload card (AgentService.askUpload; issue #13's C) ----------------------
//
// A Work task's script asks to upload attachments of the task's questions
// into one of its pages: the card names the files and the page's host, and
// waits for Upload or Don't upload. Only a trusted click answers it, and
// only once its buttons are armed: UPLOAD_ARM_MS after the card shows, the
// window comes to the front or the panel shows again, as the problem
// report card's (feedback.mjs). The words are uploadcard.sys.mjs's.

const UPLOAD_ARM_MS = 400;
/** An open card's button row → {armed, timer}. */
const uploadArms = new WeakMap();

/** Disable the row's buttons, then enable them UPLOAD_ARM_MS later, while the panel shows. */
function armUpload(actions) {
  let state = uploadArms.get(actions);
  if (!state) {
    state = { armed: false, timer: null };
    uploadArms.set(actions, state);
  }
  state.armed = false;
  clearTimeout(state.timer);
  for (const button of actions.querySelectorAll("button")) {
    button.disabled = true;
  }
  if (!actions.isConnected || document.visibilityState !== "visible") {
    return;
  }
  state.timer = setTimeout(() => {
    if (!actions.isConnected) {
      return;
    }
    state.armed = true;
    for (const button of actions.querySelectorAll("button")) {
      button.disabled = false;
    }
  }, UPLOAD_ARM_MS);
}

/** Arm every open card's buttons again: the panel or its window just came back into view, or another chat's list did. */
function rearmUploads() {
  for (const actions of document.querySelectorAll(".msg.upload[data-state=open] .upload-actions")) {
    armUpload(actions);
  }
}
document.addEventListener("visibilitychange", rearmUploads);
window.browsingContext.topChromeWindow.addEventListener("activate", rearmUploads);
window.addEventListener("unload", () => window.browsingContext.topChromeWindow?.removeEventListener("activate", rearmUploads), { once: true });

/**
 * A template of uploadcard.sys.mjs's in `el`: its words as text, each value
 * in an isolate of its own, so a file's name or a host can't move the words
 * around it. With `names`, a button's name in the words is set like that
 * button (labels.mjs).
 */
function fillTemplate(el, template, values, names = null) {
  const parts = textParts(template, values);
  if (names) {
    setLabelled(el, parts.map(part => (typeof part === "string" ? part : isolated(part.value))).join(""), names);
    return el;
  }
  el.replaceChildren(
    ...parts.map(part => {
      if (typeof part === "string") {
        return part;
      }
      // A class of the values' own: the file rows' .upload-name cuts only
      // as a flex item, and the title cuts its name itself (panel.css).
      const value = document.createElement("bdi");
      value.className = "upload-value";
      value.dataset.key = part.key;
      value.textContent = part.value;
      return value;
    })
  );
  return el;
}

function fillUpload(el, message) {
  const target = conv;
  const { template, values } = titleOf(message);
  const open = message.answer === null && message.state !== "uploading";
  el.dataset.state = open ? "open" : message.state === "uploading" ? "uploading" : "done";
  el.classList.toggle("answered", el.dataset.state === "done");
  el.setAttribute("role", "group");
  const title = fillTemplate(div("upload-title"), template, values);
  el.setAttribute("aria-label", title.textContent);
  const parts = [title];
  if (message.frameOf) {
    parts.push(fillTemplate(div("upload-frame"), UPLOAD_TEXT.frame, { tabHost: message.frameOf }));
  }
  const files = div("upload-files");
  for (const file of message.files) {
    const row = fileBadge(file, `upload-file ${file.kind || "text"}`);
    const name = document.createElement("bdi");
    name.className = "upload-name";
    name.textContent = file.name;
    row.title = file.name;
    row.append(name, span("upload-size", sizeText(file.size)));
    files.append(row);
  }
  parts.push(files);
  const result = resultOf(message);
  if (open) {
    const actions = div("upload-actions");
    const skip = document.createElement("button");
    skip.className = "upload-skip";
    skip.dataset.action = "skip";
    skip.textContent = UPLOAD_TEXT.skip;
    const upload = document.createElement("button");
    upload.className = "upload-go";
    upload.dataset.action = "upload";
    upload.textContent = UPLOAD_TEXT.upload;
    actions.append(skip, upload);
    actions.addEventListener("click", event => {
      const button = event.target?.closest?.("button[data-action]");
      const state = uploadArms.get(actions);
      if (!event.isTrusted || event.type !== "click" || !button || !actions.contains(button) || !state?.armed || button.disabled) {
        return;
      }
      // One answer: the row takes no other click.
      state.armed = false;
      for (const b of actions.querySelectorAll("button")) {
        b.disabled = true;
      }
      AgentService.answerUpload(target, message, button.dataset.action === "upload").catch(e => console.error("[agent-sidebar] the upload card's answer failed", e));
    });
    parts.push(actions);
    el.replaceChildren(...parts);
    armUpload(actions);
    return;
  }
  parts.push(fillTemplate(div("upload-result"), result.template, result.values, UPLOAD_NAMES));
  el.replaceChildren(...parts);
}

/** How a step's mark shows: done ✓, running, failed, or waiting for the user. */
function stepStatus(message) {
  if (message.moved) {
    // Claude Code moved the call to the background, where it goes on: a wait
    // for the user still waits while the task is theirs.
    return message.zen === "wait" && message.args?.user && AgentService.isHeld(conv) ? "waiting" : "done";
  }
  if (message.status === "failed") {
    // Refused because the user has the task (their Take over, a hand-off, a
    // browser prompt): they stopped it (AgentService's userStopped).
    if (message.userStopped) {
      return "stopped";
    }
    // Cut short by the user's Stop (stopped, which the step keeps from its
    // turn's end on: AgentService's keepStop), or by their message or the
    // session's end (Claude Code's words, cutShort): not a failure of the
    // step.
    return message.cut && (message.stopped || message.cutShort) ? "stopped" : "failed";
  }
  if (message.status === "completed") {
    return "done";
  }
  // A step the user's Stop cut short that its harness never ended keeps the
  // Stop (keepStop): it neither waits nor runs again in a later turn.
  if (message.zen === "wait" && message.args?.user && !message.stopped) {
    return "waiting";
  }
  // The agent's own work, outside a turn, runs as a turn does (ownWork).
  return !message.stopped && (conv?.busy || conv?.ownWork) ? "running" : "stopped";
}

/**
 * Chat `uid`, as its row in Chats and tasks opens it (directory.sys.mjs): a
 * Work chat in Work, a Chat on its tab. The question box takes the keys when
 * the chat shows in this panel. False when the chat is no longer kept.
 */
async function openByUid(uid) {
  const task = AgentService.taskByUid(uid, scope);
  if (task) {
    glue.showTask(task);
    api.focus();
    return true;
  }
  if (!(await glue.openChat?.(uid))) {
    return false;
  }
  if (glue.currentChat === uid) {
    api.focus();
  }
  return true;
}

/** What stands for a link to a chat, once a click finds the chat gone. */
const CHAT_GONE = "That chat is no longer kept";

/** Whether chat `uid`'s name is a link here: a private window's sidebar lists no Chats, so there only a Work chat's is. */
const linksHere = uid => !!(glue?.keepsChats || AgentService.taskByUid(uid, scope));

/**
 * A chat's name as a link to it, on the user's own click or Enter. An `a`, not
 * a button, so a long name wraps with the words around it; it has no address
 * to show or to open elsewhere. `gone` runs when the chat is no longer kept.
 */
function chatLink(className, name, uid, gone) {
  const link = document.createElement("a");
  link.className = className;
  link.setAttribute("role", "link");
  link.tabIndex = 0;
  link.dir = "auto";
  link.textContent = name;
  const open = async event => {
    // A second press while the first still looks finds the name plain.
    if (event.isTrusted && !(await openByUid(uid)) && link.isConnected) {
      gone();
    }
  };
  link.addEventListener("click", open);
  link.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      open(event);
    }
  });
  return link;
}

/**
 * The name a read step quotes (read_chat), as a link to that chat (chatLink).
 * The step's text stays the same: the name is what's between its two quote
 * marks, since the sidebar turned any of the name's own into apostrophes. Its
 * focus ring goes around `.step-name`: the name with its quote marks, and the
 * colon a skipped step has after them. When the chat is no longer kept, the
 * name is plain text again and a line under the step says so.
 */
function linkChatName(label, uid) {
  const text = label.textContent;
  const from = text.indexOf('"') + 1;
  const to = text.lastIndexOf('"');
  if (!from || to <= from || !linksHere(uid)) {
    return;
  }
  const link = chatLink("step-chat", text.slice(from, to), uid, () => {
    link.closest(".step").append(div("sub", CHAT_GONE));
    link.replaceWith(link.textContent);
  });
  const after = to + text.slice(to).search(/\s|$/);
  const name = span("step-name");
  name.append(text.slice(from - 1, from), link, text.slice(to, after));
  label.replaceChildren(text.slice(0, from - 1), name, text.slice(after));
}

/**
 * A tool call as a step the user can read (AgentService's describeTool): a
 * zenius tool's step as its result starts, or the agent's description of a
 * command with the command folded under it. finish's kept tabs are lines
 * under its step.
 */
function fillStep(el, message) {
  el.dataset.status = stepStatus(message);
  const [first, ...more] = String(message.step || message.title || "Tool").split("\n");
  const label = span("label", first);
  // A read that failed read no chat, so its step names one as plain text.
  if (message.chat && el.dataset.status === "done") {
    linkChatName(label, message.chat);
  }
  const line = [span("mark"), label];
  const sub = more.map(text => div("sub", text.trim()));
  const earlierOpen = !!el.querySelector(":scope > .script-lines > .script-earlier")?.open;
  // A step the user stopped folds nothing: the agent's note on the stop
  // ("The user doesn't want to proceed…") is for the agent. One refused
  // because the user has the task keeps the server's words on what the
  // agent does next.
  if (message.detail && (el.dataset.status !== "stopped" || message.userStopped)) {
    const wasOpen = !!el.querySelector(":scope > details")?.open;
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.append(...line);
    const pre = document.createElement("pre");
    pre.textContent = message.detail;
    details.append(summary, ...sub, pre);
    details.open = wasOpen;
    el.replaceChildren(details);
  } else {
    el.replaceChildren(div("line"), ...sub);
    el.firstChild.append(...line);
  }
  if (message.zen === "script") {
    const box = scriptLines(message, message.scriptRunning || el.dataset.status === "running", earlierOpen);
    if (box) {
      el.append(box);
    }
  }
  el.title = message.step?.includes("\n") ? message.step : "";
}

/** How many of a script's lines show under its step: the newest. */
const SCRIPT_LINES_SHOWN = 12;

/**
 * A script's lines under its step (AgentService's onScriptStep): each a step
 * of the script, as the directory's view draws a task's steps (stepRow, each
 * quoted name in its own isolate), without the time. The newest
 * SCRIPT_LINES_SHOWN show, under one row that opens to the earlier ones, so
 * a long script stays a short block with its newest line in view. Where the
 * chat kept only the first and the last ones, a row counts those between.
 * Then the files the script touched, as the server listed them: records,
 * with no mark. A line still running once the script isn't (`live`) stopped
 * with it.
 */
function scriptLines(message, live, earlierOpen) {
  const lines = Array.isArray(message.lines) ? message.lines : [];
  const files = Array.isArray(message.files) ? message.files : [];
  if (!lines.length && !files.length) {
    return null;
  }
  const rows = lines.map(line => {
    const row = stepRow(line.outcome === "running" && !live ? { ...line, outcome: "stopped" } : line, false, null, { time: false });
    row.classList.add("script-line");
    return row;
  });
  const between = Math.max(0, Math.floor(Number(message.moreLines) || 0));
  if (between) {
    rows.splice(Math.min(SCRIPT_LINES_FIRST, rows.length), 0, div("script-gap", `${between} more ${between === 1 ? "step" : "steps"}`));
  }
  const box = div("script-lines");
  const hidden = rows.length > SCRIPT_LINES_SHOWN ? rows.splice(0, rows.length - SCRIPT_LINES_SHOWN) : [];
  if (hidden.length) {
    const count = hidden.filter(row => row.classList.contains("script-line")).length + (hidden.some(row => row.classList.contains("script-gap")) ? between : 0);
    const earlier = document.createElement("details");
    earlier.className = "script-earlier";
    const summary = document.createElement("summary");
    summary.textContent = `${count} earlier ${count === 1 ? "step" : "steps"}`;
    earlier.append(summary, ...hidden);
    earlier.open = earlierOpen;
    box.append(earlier);
  }
  box.append(...rows, ...files.map(text => div("script-file", plainText(text, 300))));
  return box;
}

// --- The agent's wait for its first words --------------------------------------
//
// AgentService's thought, from the moment the question goes out until the
// agent's first words, step or question for the user: "Thinking for 12 s,
// <what it's on>" while it lasts (Codex's reasoning titles; Claude Code's
// thinking shows no words), then "Thought for 23 s", which opens to what it
// thought. Codex at a high effort can think for half a minute before its first
// word, which looked like a stall. A thought
// with nothing to keep goes when it ends (endThought).

let thoughtTimer = null;

function thoughtSeconds(s) {
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * The row's words, one phrase: "Thinking for 12 s, <title>" while it lasts,
 * "Thought for 23 s" after. The row clamps to two lines (Claude Code's
 * titles are whole sentences). The seconds come right after "Thinking", so a
 * long title never hides them, and the whole title is the row's tooltip.
 */
function fillThoughtLine(line, message) {
  const ended = message.ms !== null && message.ms !== undefined;
  const s = ended ? Math.max(1, Math.round(message.ms / 1000)) : Math.floor((Date.now() - message.started) / 1000);
  const label = ended ? `Thought for ${thoughtSeconds(s)}` : "Thinking";
  const title = ended ? "" : message.title || "";
  const time = !ended && s >= 1 ? ` for ${thoughtSeconds(s)}` : "";
  const key = `${label}\n${time}\n${title}`;
  if (line.dataset.key === key) {
    return;
  }
  line.dataset.key = key;
  // The parts keep their elements, and only their words change: a new label
  // each second, or with each new title, would start its pulse over, a
  // blink right where the user looks during the wait. Only "Thinking" pulses.
  const head = line.firstElementChild;
  if (line.childElementCount !== 1 || head?.childElementCount !== 4) {
    const parts = span("head");
    parts.append(span("label"), span("time"), span("sep"), span("title"));
    line.replaceChildren(parts);
  }
  const words = [label, time, title ? ", " : "", title];
  for (const [i, el] of [...line.firstElementChild.children].entries()) {
    if (el.textContent !== words[i]) {
      el.textContent = words[i];
    }
  }
  if (title) {
    line.title = title;
  } else {
    line.removeAttribute("title");
  }
}

function fillThought(el, message) {
  const ended = message.ms !== null && message.ms !== undefined;
  el.classList.toggle("live", !ended);
  if (message.text?.trim()) {
    let details = el.querySelector(":scope > details");
    if (!details) {
      details = document.createElement("details");
      details.append(document.createElement("summary"), div("body"));
      el.replaceChildren(details);
    }
    fillThoughtLine(details.firstChild, message);
    renderMarkdown(details.lastChild, message.text);
  } else {
    const line = el.querySelector(":scope > .line") ?? div("line");
    fillThoughtLine(line, message);
    if (line.parentNode !== el) {
      el.replaceChildren(line);
    }
  }
}

/** The seconds of a live row go on with no word from the agent, while one shows (renderMessages). */
function tickThoughtsWhileLive() {
  if (!thoughtTimer && els.messages.querySelector(".msg.thought.live")) {
    thoughtTimer = setInterval(tickThoughts, 250);
  }
}

function tickThoughts() {
  const live = [...els.messages.querySelectorAll(".msg.thought.live")];
  for (const el of live) {
    const message = messageOf.get(el);
    const line = el.querySelector(":scope > .line, :scope > details > summary");
    if (message && line) {
      fillThoughtLine(line, message);
    }
  }
  if (!live.length) {
    clearInterval(thoughtTimer);
    thoughtTimer = null;
  }
}

/** The element of a new message, in its place: a tool call joins the steps
 * box of the tool calls right before it. So does a thought that comes after
 * a step, as a line of the box, and the steps after it go on in the same box
 * (the box stays one list). */
function placeMessage(message, index, el) {
  const list = listFor(conv);
  if (message.role !== "tool" && message.role !== "thought") {
    list.append(el);
    return;
  }
  let i = index - 1;
  while (i >= 0 && conv.messages[i].hidden) {
    i--;
  }
  const before = conv.messages[i];
  const beforeEl = before?.role === "tool" || before?.role === "thought" ? rendered.get(before)?.el : null;
  let group = beforeEl?.parentElement?.classList.contains("steps") ? beforeEl.parentElement : null;
  if (!group || group !== list.lastElementChild) {
    if (message.role === "thought") {
      list.append(el);
      return;
    }
    group = div("steps");
    list.append(group);
  }
  group.append(el);
}

function renderMessage(message, index) {
  if (message.hidden) {
    // AgentService's HIDDEN_TOOLS, and an ask's own tool call, which the
    // ask's card stands for: hidden once the ask comes (AgentService.onAsk),
    // which may be after the step showed.
    const shown = rendered.get(message);
    if (shown) {
      const group = shown.el.parentElement;
      shown.el.remove();
      rendered.delete(message);
      if (group?.classList.contains("steps") && !group.childElementCount) {
        group.remove();
      }
    }
    return;
  }
  let entry = rendered.get(message);
  if (!entry) {
    entry = { el: div(message.role === "tool" ? "step" : `msg ${message.role}`), v: 0 };
    rendered.set(message, entry);
    messageOf.set(entry.el, message);
    placeMessage(message, index, entry.el);
  }
  if (entry.v === message.v && message.role !== "tool") {
    return;
  }
  const status = message.role === "tool" ? stepStatus(message) : null;
  if (entry.v === message.v && entry.status === status) {
    return;
  }
  entry.v = message.v;
  entry.status = status;
  const { el } = entry;
  switch (message.role) {
    case "user":
      if (editing?.message !== message) {
        fillQuestion(el, message); // an open editor shows it again when it closes
      }
      break;
    case "assistant": {
      // A code block's buttons come once its part of the answer is complete:
      // while it streams, it is parsed again every 50 ms. The answer's own
      // come with the turn's end (renderAnswerActions).
      const body = el.firstChild ?? el.appendChild(div("body"));
      renderMarkdown(body, message.text);
      entry.looks = null; // its links go with the old text (renderAnswerLinks)
      el.dataset.state = message.state;
      if (message.state !== "streaming") {
        addCodeActions(body);
      }
      break;
    }
    case "tool":
      fillStep(el, message);
      break;
    case "ask":
      fillAsk(el, message);
      break;
    case "upload":
      fillUpload(el, message);
      break;
    case "thought":
      fillThought(el, message);
      break;
    case "permission": {
      const row = div("options");
      if (message.answer === null) {
        for (const option of message.options) {
          const button = document.createElement("button");
          button.textContent = option.name;
          button.dataset.kind = option.kind;
          button.addEventListener("click", () => AgentService.answerPermission(conv, message, option.id));
          row.append(button);
        }
      } else if (message.replied) {
        // The user wrote back instead of choosing (steer declines it).
        row.textContent = "Declined: you replied";
      } else {
        const chosen = message.options.find(o => o.id === message.answer);
        row.textContent = chosen ? `→ ${chosen.name}` : "Not allowed";
      }
      el.replaceChildren(div("title", `The agent wants to: ${message.title}`), row);
      break;
    }
    case "error": {
      // The no-agent line, laid out as in the empty chat (fillNoAgent),
      // while it's still what the sidebar finds; else as it came.
      const lines = message.text === AgentService.missing ? AgentService.missingLines : null;
      if (lines) {
        fillNoAgent(el, lines);
      } else {
        el.classList.remove("no-agent-line");
        el.textContent = message.text;
      }
      break;
    }
    default:
      fillNote(el, message);
  }
}

/**
 * A note's text, with the page it cites (`link`, as pdfTextNote's issue) as
 * a link where the text names it. Only an https page: a saved chat's file
 * could hold any URL.
 */
function fillNote(el, message) {
  // A chat a task took up (Continue in Work): the task's name, and Open
  // task while the task is there.
  const task = typeof message.task === "string" && message.task ? AgentService.taskByUid(message.task, scope) : null;
  if (task) {
    const name = span("note-name", taskName(task) || "New task");
    name.dir = "auto";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "note-task";
    open.textContent = "Open task";
    open.addEventListener("click", event => {
      if (!event.isTrusted) {
        return;
      }
      // Removed since the note was drawn: the note as it shows after a
      // restart, without the task.
      if (!AgentService.taskByUid(message.task, scope)) {
        fillNote(el, message);
        return;
      }
      glue.showTask?.(message.task);
    });
    el.replaceChildren(`${message.text}: `, name, open);
    return;
  }
  const link = message.link;
  const at = link?.text && /^https:\/\//.test(link.url ?? "") ? message.text.indexOf(link.text) : -1;
  if (at < 0) {
    el.textContent = message.text;
    return;
  }
  const a = document.createElement("a");
  a.href = link.url;
  a.textContent = link.text;
  el.replaceChildren(message.text.slice(0, at), a, message.text.slice(at + link.text.length));
}

function nearBottom() {
  const m = els.messages;
  return m.scrollHeight - m.scrollTop - m.clientHeight < 40;
}

// --- Following the answer ----------------------------------------------------
// A message the user sends takes the chat to its end, even from an earlier
// answer they scrolled up to read: they want the answer. From there the view
// follows it, as from the end before, through what moves the end meanwhile
// (the queue's row, a box the next message grows), until the user scrolls up
// themselves: then it stays where they put it.

/** The chat whose view follows its end since a send, else null. */
let following = null;
/** Where the view was when the panel last looked at it or moved it. */
let lastTop = 0;
/**
 * The user's wheel or trackpad went up since the view was last back near its
 * end: no drawing takes the view to the end, near it or not.
 */
let scrolledUp = false;

/** A send: `target`'s view goes to its end now, and keeps to it (renderMessages). */
function followUp(target) {
  following = target;
  if (conv === target) {
    scrolledUp = false;
    toEnd();
  }
}

/**
 * The panel's own move to the chat's end. The user's next move counts from
 * where this one lands: Gecko sends one scroll event a frame, so one event
 * can carry this move down and the user's own move up together.
 */
function toEnd() {
  els.messages.scrollTop = els.messages.scrollHeight;
  lastTop = els.messages.scrollTop;
}

/**
 * Up, and away from the end: the user's own scroll, which ends the
 * following. The view's own moves go down, or keep to the end as the list
 * shrinks. Each drawing looks too, before it moves the view: a scroll's
 * event comes only at the next frame, and a drawing in between would take
 * the view back to the end first.
 */
function noteScroll() {
  const top = els.messages.scrollTop;
  if (following && top < lastTop && !nearBottom()) {
    following = null;
  }
  // Down, and back near the end: the user's own way back, after which the
  // view keeps to the end again.
  if (scrolledUp && top > lastTop && nearBottom()) {
    scrolledUp = false;
  }
  lastTop = top;
}

els.messages.addEventListener("scroll", noteScroll, { passive: true });

// A wheel or trackpad scroll up is the user's at once, however small. A
// trackpad's slow scroll goes a few pixels a frame, which stays within
// nearBottom()'s 40 px between two drawings, so by where the view is alone,
// each drawing would take it back to the end. On a step's own scrolling
// output too: the user is reading. Ctrl or Shift with the wheel zooms or
// goes sideways, and a list at its top has nowhere to go up.
els.messages.addEventListener(
  "wheel",
  event => {
    if (event.deltaY < 0 && !event.ctrlKey && !event.shiftKey && els.messages.scrollTop > 0) {
      following = null;
      scrolledUp = true;
    }
  },
  { passive: true }
);

function renderMessages() {
  clearTimeout(renderTimer);
  renderTimer = null;
  lastRender = Date.now();
  if (!conv) {
    return;
  }
  noteScroll();
  const stick = !scrolledUp && (nearBottom() || following === conv);
  conv.messages.forEach((message, i) => renderMessage(message, i));
  renderAnswerLinks();
  renderAnswerActions();
  if (stick) {
    toEnd();
  }
  tickThoughtsWhileLive();
  renderStatus();
}

// --- The chats an answer names ------------------------------------------------
// The name of a chat that the agent looked up is a link to it in the answer
// too. A link only ever leads to a chat that a look in this chat gave the agent
// (message.looked, AgentService's chatsGiven). The answer's words only choose
// among those, by an exact name in a marked place (chatnames.mjs), and each link
// is an element of the panel's own.

const looksOf = new WeakMap(); // conversation -> what its looks gave (chatLooks)

/**
 * What the looks in the shown chat gave its agent: { given, uids }, each look's
 * chats and each name's uid, null for a name that two chats have. The same
 * object until a look comes or goes.
 */
function chatLooks() {
  const given = conv.messages.flatMap(m => (m.looked?.length ? [m.looked] : []));
  const last = looksOf.get(conv);
  if (last?.given.length === given.length && given.every((chats, i) => chats === last.given[i])) {
    return last;
  }
  const uids = new Map();
  for (const { uid, name } of given.flat()) {
    uids.set(name, uids.has(name) && uids.get(name) !== uid ? null : uid);
  }
  const looks = { given, uids };
  looksOf.set(conv, looks);
  return looks;
}

/**
 * The links in the answers: each part's once it's complete, since it is drawn
 * again every 50 ms while it streams. They're looked over again when a look
 * comes: a second chat by a name takes that name's links away.
 */
function renderAnswerLinks() {
  const looks = chatLooks();
  const told = new Map(); // the names that a look before the part gave, as in looks.uids
  for (const message of conv.messages) {
    for (const { name } of message.looked ?? []) {
      told.set(name, looks.uids.get(name));
    }
    const entry = message.role === "assistant" && message.state !== "streaming" ? rendered.get(message) : null;
    if (entry && entry.looks !== looks) {
      entry.looks = looks;
      linkChats(entry, told);
    }
  }
}

/**
 * Make each name of a chat in a part of an answer a link to it (chatPlaces),
 * and plain text again where it no longer is one. The focus ring goes around
 * `.answer-name`: the name with its quote marks and what else touches it. When
 * the chat turns out to be no longer kept, its names in the part are plain
 * text, and a line under the part says so, one however many chats went.
 */
function linkChats(entry, uids) {
  const body = entry.el.firstChild;
  body.normalize();
  const places = chatPlaces(body, uids).filter(({ uid }) => uid && !entry.gone?.has(uid) && linksHere(uid));
  const linkAt = ({ node }) => node.parentElement.closest(".answer-chat");
  const kept = new Set(places.map(linkAt));
  const unlink = which => {
    for (const link of body.querySelectorAll(".answer-chat")) {
      if (which(link)) {
        const name = link.closest(".answer-name");
        link.replaceWith(link.textContent);
        name.replaceWith(...name.childNodes);
      }
    }
  };
  unlink(link => !kept.has(link));
  // From the end of each text node, whose first part keeps its place.
  for (const { name, uid, node, from, ring } of places.filter(place => !linkAt(place)).sort((a, b) => b.from - a.from)) {
    const link = chatLink("answer-chat", name, uid, () => {
      (entry.gone ??= new Set()).add(uid);
      unlink(other => uids.get(other.textContent) === uid);
      if (!entry.el.querySelector(":scope > .gone")) {
        body.after(div("gone", CHAT_GONE));
      }
    });
    const text = node.splitText(from);
    text.splitText(name.length);
    const around = span("answer-name");
    if (ring) {
      text.replaceWith(link);
      ring.surroundContents(around);
    } else {
      text.replaceWith(around);
      around.append(link);
    }
  }
}

/** A turn's answer: its parts, from the question to the next one, without
 * thoughts, steps, asks or notes. A steer starts a turn of its own. */
function turnParts(message) {
  const i = conv.messages.indexOf(message);
  let from = i;
  while (from > 0 && conv.messages[from - 1].role !== "user") {
    from--;
  }
  let to = i;
  while (to + 1 < conv.messages.length && conv.messages[to + 1].role !== "user") {
    to++;
  }
  return conv.messages.slice(from, to + 1).filter(m => m.role === "assistant" && !m.hidden && m.text.trim());
}

/**
 * One copy and save row per turn, on its last part, once the turn has ended:
 * the parts between thoughts and steps are one answer, which the row copies
 * and saves whole (act). In Chat, its ⋯ opens Retry and Branch into Work
 * (openAnswerMenu). Code blocks keep their own buttons.
 */
function renderAnswerActions() {
  const buttons = [["copy", "Copy the Markdown"], ["save", "Save as .md"]];
  if (conv.kind !== "work" && !conv.external) {
    buttons.push(["more", "More"]);
  }
  // The turn the agent is on, steers and all, hasn't ended.
  const going = conv.busy ? conv.messages.findLastIndex(m => m.role === "user" && !m.steered) : conv.messages.length;
  const ends = new Set();
  let last = null;
  conv.messages.forEach((message, i) => {
    if (message.role === "user") {
      if (last && i <= going) {
        ends.add(last);
      }
      last = null;
    } else if (message.role === "assistant" && !message.hidden && message.text.trim()) {
      last = message;
    }
  });
  if (last && !conv.busy) {
    ends.add(last);
  }
  for (const el of listFor(conv).querySelectorAll(":scope > .msg.assistant")) {
    const has = el.querySelector(":scope > .actions");
    const wanted = ends.has(messageOf.get(el));
    if (wanted && !has) {
      const row = actionRow(buttons);
      row.querySelector(".more")?.setAttribute("aria-haspopup", "menu");
      el.append(row);
    } else if (!wanted && has) {
      has.remove();
    }
  }
}

/**
 * A chat shown again: the panel hears only the chat it shows, so what left
 * it meanwhile (a thought with nothing to keep, endThought) leaves its list
 * now.
 */
function pruneList() {
  const kept = new Set(conv.messages);
  const list = listFor(conv);
  for (const el of list.querySelectorAll(".msg, .step")) {
    const message = messageOf.get(el);
    if (message && !kept.has(message)) {
      el.remove();
    }
  }
  for (const group of list.querySelectorAll(":scope > .steps:empty")) {
    group.remove();
  }
}

function scheduleRender() {
  if (!renderTimer) {
    const wait = Math.max(0, lastRender + RENDER_INTERVAL - Date.now());
    renderTimer = setTimeout(() => window.requestAnimationFrame(renderMessages), wait);
  }
}

/** A task keeps the agent it started with: a session can't move to another. */
function harnessLocked() {
  return conv?.kind === "work" && conv.messages.length > 0;
}

/**
 * An agent's settings as the panel shows them: its session's own, or,
 * before a session exists, the last ones it reported, with the user's
 * choice in them. A pick the session hasn't taken yet shows at once, as
 * one made while the agent answers does until the turn ends
 * (AgentService.pickModel).
 */
function settingsOf(harness) {
  const live = conv?.harness === harness && conv.configOptions;
  const picked = live && conv.pickedModel;
  const options = (live ? conv.configOptions : AgentService.options.get(harness)) ?? [];
  const value = (option, wanted) => (optionValues(option).includes(wanted) ? wanted : option.currentValue);
  const model = options.find(o => o.id === MODEL_OPTION) ?? null;
  const effort = options.find(o => EFFORT_OPTIONS.includes(o.id)) ?? null;
  // Claude Code's "default" shows as the model it runs as (concreteModel).
  const modelValue =
    model && concreteModel(model, picked ? value(model, picked) : live ? model.currentValue : value(model, AgentService.preferredValue(harness, model.id)));
  // Each model keeps its own effort (AgentService.effortFor).
  const effortValue = effort && (live && !picked ? effort.currentValue : value(effort, AgentService.effortFor(harness, effort.id, modelValue)));
  return { model, modelValue, effort, effortValue };
}

/** The name an option gives one of its values. */
function nameOf(option, value) {
  const choice = modelChoices(option).find(o => o.value === value);
  return choice?.name || choice?.value || value || "";
}

/** A model option's flat list of { value, name } (ACP may group them). */
function modelChoices(option) {
  return (option?.options ?? []).flatMap(o => (Array.isArray(o.options) ? o.options : [o]));
}

/**
 * Whether an agent can run here: AgentService.harnessAvailable (the process
 * side's, the observe layer's) says, with the reason when it can't, such as Codex
 * until it can be held to the browser. Without it, every agent can.
 *
 * @returns {{ok: boolean, reason?: string}}
 */
function availability(harness) {
  try {
    return AgentService.harnessAvailable?.(harness) ?? { ok: true };
  } catch {
    return { ok: true };
  }
}

/**
 * With no agent to offer (no config.json, and no CLI found), the empty chat
 * says what to install in the built-in agents' own line
 * (AgentService.missingLines, laid out by fillNoAgent), in place of the
 * hints. Never in a self-check window, whose agent is its own.
 */
function renderNoAgent() {
  const lines = !scope && !harnesses.length ? AgentService.missingLines : null;
  els.noAgent.hidden = !lines;
  if (lines) {
    fillNoAgent(els.noAgent, lines);
  } else {
    els.noAgent.replaceChildren();
  }
}

/**
 * The no-agent line laid out (builtinAgents' lines), in the empty chat and
 * in a question's error: its sentences, with the CLIs' names in them as
 * code, and each install command under its agent's name in a block of code
 * of its own. A command breaks at a space: each word is a span of its own
 * that never breaks (not after -fsSL's hyphen). A URL breaks too, but only
 * where it can't fit on a line of its own (commandWord). A pipe shares its
 * span with the shell it feeds, so a wrap starts the next line with "| sh"
 * rather than leaving "sh" alone there, as if it were a command of its own.
 */
function fillNoAgent(el, lines) {
  el.classList.add("no-agent-line");
  el.replaceChildren(
    ...lines.map(line => {
      if (!line.command) {
        const say = div("say");
        say.append(...withCliCode(line.text));
        return say;
      }
      const code = document.createElement("code");
      const words = [];
      for (const word of line.command.split(" ")) {
        if (words.at(-1) === "|") {
          words[words.length - 1] = `| ${word}`;
        } else {
          words.push(word);
        }
      }
      for (const [i, word] of words.entries()) {
        code.append(...(i ? [" "] : []), commandWord(word));
      }
      const install = div("install");
      install.append(div("agent", line.name), code);
      return install;
    })
  );
}

/**
 * One word of an install command, as a span that never breaks. A URL's span
 * is a box of its own (panel.css) holding the URL in pieces, split where
 * style guides break a URL: after "://" and before each later slash. The
 * box moves to a line of its own whole where it fits there, as a word
 * would, and its pieces wrap only where it doesn't: in a sidebar under
 * about 300 px Codex's URL was wider than its block, and a Mac shows no
 * scrollbar until it scrolls, so it looked cut. A <wbr> adds no character,
 * so a copy is still the command.
 */
function commandWord(word) {
  const span = Object.assign(document.createElement("span"), { textContent: word });
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) {
    return span;
  }
  span.className = "url";
  span.replaceChildren(
    ...word
      .split(/(?<=:\/\/)|(?<=[^:/])(?=\/)/)
      .flatMap((piece, i) => [...(i ? [document.createElement("wbr")] : []), Object.assign(document.createElement("span"), { textContent: piece })])
  );
  return span;
}

/** A sentence as nodes, each CLI's name as code where it stands alone, not inside a folder's path. */
function withCliCode(text) {
  const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const alone = new RegExp(`(?<![\\w./-])(?:${CLI_NAMES.map(escape).join("|")})(?![\\w./-])`, "g");
  const nodes = [];
  let last = 0;
  for (const match of text.matchAll(alone)) {
    nodes.push(text.slice(last, match.index), Object.assign(document.createElement("code"), { textContent: match[0] }));
    last = match.index + match[0].length;
  }
  nodes.push(text.slice(last));
  return nodes;
}

/**
 * The composer's label: the chat's model and its effort ("Opus 5.5 Low",
 * the effort in gray, with no dot), or the agent's name until it reports
 * its models. It opens the model picker, which redraws with it.
 */
function renderOptions() {
  if (!conv) {
    return;
  }
  const current = settingsOf(conv.harness);
  const agent = harnesses.find(h => h.id === conv.harness)?.name ?? conv.harness;
  const model = current.model ? nameOf(current.model, current.modelValue) : "";
  const effort = current.effort ? nameOf(current.effort, current.effortValue) : "";
  els.pickModel.textContent = model || agent;
  els.pickEffort.textContent = effort;
  els.pickEffort.hidden = !effort;
  els.pick.title = `${agent}${model ? ` · ${model}` : ""}${effort ? ` · ${effort}` : ""}${harnessLocked() ? " (this task's agent)" : ""}`;
  els.pick.hidden = !harnesses.length;
  if (!els.picker.hidden) {
    renderPicker();
  }
}

// --- The model picker ---------------------------------------------------------
// A search; a segmented bar of model families,
// one per agent that may run here (Claude: Claude Code's models, GPT:
// Codex's), gone while only one can; the open family's newest generation,
// each model with its own effort and a ✓ on the chat's; and the efforts in a
// flyout beside the row. The search field keeps the focus and drives both
// lists (aria-activedescendant): ↑ ↓ move, → opens the efforts and ← closes
// them, Enter picks, Esc closes, and typing filters.

// `asked` is the family whose agent the picker last asked for its models.
const picking = { family: null, asked: null, active: null, flyFor: null, flyActive: null, hover: null };

/** The bar's families: every agent that may run here, and the chat's own.
 * Claude first, then GPT; other agents after, in
 * config.json's order. */
function families() {
  const rank = f => ["Claude", "GPT"].indexOf(f.name) >>> 0;
  const list = harnesses
    .filter(h => h.id === conv?.harness || availability(h.id).ok)
    .map(h => ({ harness: h.id, agent: h.name, name: AgentService.familyOf(h.id) }))
    .sort((a, b) => rank(a) - rank(b));
  // Two agents of one family go by their own names.
  for (const f of list) {
    if (list.filter(g => g.name === f.name).length > 1) {
      f.name = f.agent;
    }
  }
  return list;
}

/** A family's rows: its newest models, each with the effort it runs with. */
function rowsOf(harness) {
  const { model, modelValue, effort, effortValue } = settingsOf(harness);
  const mine = harness === conv.harness;
  // Every model but Claude Code's "default", which names no model, of the
  // newest generation.
  const choices = newestModels(modelChoices(model).filter(c => c.value !== "default"), mine ? modelValue : null);
  if (!choices.length) {
    // An agent that hasn't reported its models yet: its name starts it.
    return [{ value: "", name: harnesses.find(h => h.id === harness)?.name ?? harness, effort: "", current: mine }];
  }
  return choices.map(c => {
    let value = "";
    if (effort) {
      value = mine && conv.configOptions && c.value === modelValue ? effortValue : AgentService.effortFor(harness, effort.id, c.value);
      if (!optionValues(effort).includes(value)) {
        value = effort.currentValue;
      }
    }
    return {
      value: c.value,
      name: c.name || c.value,
      effort: value,
      effortName: effort ? nameOf(effort, value) : "",
      current: mine && c.value === modelValue,
      versioned: modelGeneration(c) !== null,
    };
  });
}

function renderPicker() {
  const list = families();
  const locked = harnessLocked();
  // Another family's model starts a new chat (setHarness), which would take
  // the answer the agent is writing with it: while the agent answers, its
  // tab waits, and the picker shows the chat's own family.
  const own = locked || !!conv.busy;
  if (!list.some(f => f.harness === picking.family) || (own && picking.family !== conv.harness)) {
    picking.family = list.some(f => f.harness === conv.harness) ? conv.harness : list[0]?.harness ?? conv.harness;
  }
  els.pickFam.hidden = list.length < 2;
  // The tabs are made anew, also as a read's models come: the selected one
  // takes the focus that one of them had, or the keys would no longer reach
  // the picker.
  const onTab = els.pickFam.contains(document.activeElement);
  els.pickFam.replaceChildren(
    ...list.map(f => {
      const tab = document.createElement("button");
      tab.setAttribute("role", "tab");
      tab.dataset.harness = f.harness;
      tab.textContent = f.name;
      tab.title = f.agent;
      const on = f.harness === picking.family;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      if (locked && f.harness !== conv.harness) {
        tab.disabled = true;
        tab.title = `${f.agent}: a task keeps the agent it started with`;
      } else if (conv.busy && f.harness !== conv.harness) {
        tab.disabled = true;
        tab.title = `${f.agent}: once this answer ends, picking one of its models starts a new chat`;
      } else if (f.harness !== conv.harness && conv.messages.length) {
        tab.title = `${f.agent}: picking one of its models starts a new chat`;
      }
      return tab;
    })
  );
  if (onTab) {
    els.pickFam.querySelector('[aria-selected="true"]')?.focus();
  }
  // A session can't move to another agent, so in a chat with messages
  // another family's model starts the chat over (setHarness). The rows say
  // so, with no question to answer, which would interrupt.
  const anew = !locked && picking.family !== conv.harness && conv.messages.length > 0;
  els.pickNote.hidden = !anew;
  els.pickNote.textContent = anew ? "Picking a model here starts a new chat" : "";
  // The search field keeps the focus and points at the rows
  // (aria-activedescendant), so a screen reader hears the note from it.
  for (const el of [els.pickList, els.pickSearch]) {
    if (anew) {
      el.setAttribute("aria-describedby", "pick-note");
    } else {
      el.removeAttribute("aria-describedby");
    }
  }
  // As the picker comes to a family's tab, its agent is asked for the models
  // its CLI offers now, and the picker redraws if they're others than the
  // ones it shows until then.
  if (picking.asked !== picking.family) {
    picking.asked = picking.family;
    AgentService.learnOptions(picking.family);
  }
  const words = els.pickSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = rowsOf(picking.family).filter(r => words.every(w => r.name.toLowerCase().includes(w)));
  // Models without a version first, then a rule.
  const ordered = [...rows.filter(r => !r.versioned), ...rows.filter(r => r.versioned)];
  const items = [];
  ordered.forEach((row, i) => {
    if (i > 0 && row.versioned && !ordered[i - 1].versioned) {
      items.push(Object.assign(document.createElement("div"), { className: "pick-rule" }));
    }
    const el = document.createElement("div");
    el.className = "pick-row";
    el.id = `pick-option-${i}`;
    el.setAttribute("role", "option");
    el.setAttribute("aria-selected", String(row.current));
    el.dataset.value = row.value;
    el.dataset.effort = row.effort;
    const end = span("end");
    if (row.current) {
      end.append(span("pick-check"));
    }
    if (row.value && row.effort) {
      end.append(span("more", "›"));
    }
    el.append(span("name", row.name));
    if (row.effortName) {
      el.append(span("eff", row.effortName));
    }
    el.append(end);
    items.push(el);
  });
  if (!ordered.length) {
    items.push(Object.assign(document.createElement("div"), { className: "pick-none", textContent: "No models match" }));
  }
  els.pickList.replaceChildren(...items);
  const values = ordered.map(r => r.value);
  if (!values.includes(picking.active)) {
    picking.active = ordered.find(r => r.current)?.value ?? values[0] ?? null;
  }
  if (picking.flyFor !== null && !values.includes(picking.flyFor)) {
    closeFly();
  }
  showActive();
  if (picking.flyFor !== null) {
    openFly(rowEl(picking.flyFor), { keep: true });
  }
}

const rowEl = value => (value === null ? null : els.pickList.querySelector(`.pick-row[data-value="${CSS.escape(value)}"]`));

/** Mark the active row, or the flyout's active effort, for the keys and for
 * assistive technology. */
function showActive({ scroll = true } = {}) {
  for (const el of els.pickList.querySelectorAll(".pick-row.active")) {
    el.classList.remove("active");
  }
  const row = rowEl(picking.active);
  row?.classList.add("active");
  if (scroll) {
    row?.scrollIntoView({ block: "nearest" });
  }
  let id = row?.id ?? "";
  if (!els.pickFly.hidden) {
    for (const el of els.pickFly.children) {
      el.classList.toggle("active", el.dataset.value === picking.flyActive);
    }
    id = els.pickFly.querySelector(".pick-eff.active")?.id ?? id;
  }
  if (id) {
    els.pickSearch.setAttribute("aria-activedescendant", id);
  } else {
    els.pickSearch.removeAttribute("aria-activedescendant");
  }
}

function placePicker() {
  const box = els.box.getBoundingClientRect();
  const fly = 124;
  const width = Math.min(window.innerWidth - 16, Math.max(208, Math.min(300, window.innerWidth - 16 - fly)));
  els.picker.style.width = `${width}px`;
  els.picker.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - 8 - width))}px`;
  els.picker.style.bottom = `${window.innerHeight - box.top + 6}px`;
  els.picker.style.maxHeight = `${Math.max(160, Math.min(480, box.top - 14))}px`;
}

function openPicker() {
  // A CLI installed since shows as its family (AgentService.subscribeAgents).
  AgentService.refreshAgents();
  if (!conv) {
    return;
  }
  closeMenu();
  picking.family = conv.harness;
  picking.asked = null;
  picking.active = null;
  els.pickSearch.value = "";
  els.picker.hidden = false;
  els.pick.setAttribute("aria-expanded", "true");
  placePicker();
  renderPicker();
  els.pickSearch.focus();
}

function closePicker({ focus = true } = {}) {
  if (els.picker.hidden) {
    return;
  }
  closeFly();
  clearTimeout(picking.hover);
  els.picker.hidden = true;
  els.pick.setAttribute("aria-expanded", "false");
  if (focus) {
    els.input.focus();
  }
}

/** The efforts the agent offers, for one row, beside it. */
function openFly(row, { keep = false } = {}) {
  const option = row?.dataset.value ? AgentService.effortOption(picking.family, conv) : null;
  if (!option) {
    closeFly();
    return;
  }
  const own = row.dataset.effort;
  if (!keep || picking.flyFor !== row.dataset.value) {
    picking.flyActive = own;
  }
  picking.flyFor = row.dataset.value;
  els.pickFly.replaceChildren(
    ...modelChoices(option).map((o, i) => {
      const el = document.createElement("div");
      el.className = "pick-eff";
      el.id = `pick-effort-${i}`;
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", String(o.value === own));
      el.dataset.value = o.value;
      el.append(span("name", o.name || o.value));
      if (o.value === own) {
        el.append(span("pick-check"));
      }
      return el;
    })
  );
  els.pickFly.setAttribute("aria-label", `Effort for ${row.querySelector(".name")?.textContent ?? ""}`);
  els.pickFly.hidden = false;
  const r = row.getBoundingClientRect();
  const p = els.picker.getBoundingClientRect();
  const w = els.pickFly.offsetWidth;
  const h = els.pickFly.offsetHeight;
  // Beside the list; over its edge where the sidebar has no room.
  const left = Math.max(4, Math.min(p.right + 4, window.innerWidth - 4 - w));
  const top = Math.max(4, Math.min(r.top - 5, window.innerHeight - 4 - h));
  els.pickFly.style.left = `${left}px`;
  els.pickFly.style.top = `${top}px`;
  showActive({ scroll: false });
}

function closeFly() {
  if (els.pickFly.hidden && picking.flyFor === null) {
    return;
  }
  els.pickFly.hidden = true;
  picking.flyFor = null;
  picking.flyActive = null;
  showActive({ scroll: false });
}

/** Pick a model of the open family, with an effort or with its own. Another
 * family's starts its agent: a session can't move. While the agent answers,
 * the pick is the next answer's (AgentService.pickModel). */
async function pickModel(value, effort = null) {
  const harness = picking.family;
  closePicker();
  if (!conv) {
    return;
  }
  if (harness !== conv.harness) {
    if (harnessLocked() || conv.busy) {
      renderOptions();
      return;
    }
    AgentService.setHarness(conv, harness);
  }
  if (value) {
    await AgentService.pickModel(conv, value, effort);
  }
}

function selectFamily(harness) {
  if (harness === picking.family) {
    return;
  }
  picking.family = harness;
  picking.active = null;
  closeFly();
  renderPicker();
}

/** Move through the rows, or through the efforts while the flyout is open. */
function step(by) {
  if (!els.pickFly.hidden) {
    const values = [...els.pickFly.children].map(el => el.dataset.value);
    const i = values.indexOf(picking.flyActive);
    picking.flyActive = values[Math.max(0, Math.min(values.length - 1, i + by))] ?? null;
    showActive({ scroll: false });
    return;
  }
  const values = [...els.pickList.querySelectorAll(".pick-row")].map(el => el.dataset.value);
  const i = values.indexOf(picking.active);
  picking.active = values[Math.max(0, Math.min(values.length - 1, i < 0 ? 0 : i + by))] ?? null;
  showActive();
}

els.pick.addEventListener("click", () => (els.picker.hidden ? openPicker() : closePicker()));
els.pickSearch.addEventListener("input", () => {
  closeFly();
  picking.active = null;
  renderPicker();
});
els.pickSearch.addEventListener("keydown", event => {
  if (event.isComposing) {
    return;
  }
  const fly = !els.pickFly.hidden;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    step(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "ArrowRight" && !fly && els.pickSearch.selectionStart === els.pickSearch.value.length) {
    const row = rowEl(picking.active);
    if (row?.querySelector(".more")) {
      event.preventDefault();
      openFly(row);
    }
  } else if (event.key === "ArrowLeft" && fly) {
    event.preventDefault();
    closeFly();
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (fly) {
      pickModel(picking.flyFor, picking.flyActive);
    } else if (rowEl(picking.active)) {
      pickModel(picking.active);
    }
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (fly) {
      closeFly();
    } else {
      closePicker();
    }
  }
});
els.pickFam.addEventListener("click", event => {
  const tab = event.target.closest?.("button[role='tab']");
  if (tab && !tab.disabled) {
    selectFamily(tab.dataset.harness);
    els.pickSearch.focus();
  }
});
els.pickFam.addEventListener("keydown", event => {
  const tabs = [...els.pickFam.querySelectorAll("button:not(:disabled)")];
  const i = tabs.indexOf(document.activeElement);
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    const next = tabs[(i + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    if (next) {
      selectFamily(next.dataset.harness);
    }
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closePicker();
  } else if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    els.pickSearch.focus();
  } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    // Typing anywhere in the picker filters.
    event.preventDefault();
    els.pickSearch.focus();
    els.pickSearch.setRangeText(event.key, els.pickSearch.value.length, els.pickSearch.value.length, "end");
    els.pickSearch.dispatchEvent(new Event("input"));
  }
});
// The pointer: a row it rests on opens its efforts; a click picks.
els.pickList.addEventListener("mousedown", event => event.preventDefault());
els.pickFly.addEventListener("mousedown", event => event.preventDefault());
els.pickList.addEventListener("pointermove", event => {
  const row = event.target.closest?.(".pick-row");
  if (!row) {
    return;
  }
  if (picking.active !== row.dataset.value) {
    picking.active = row.dataset.value;
    showActive({ scroll: false });
  }
  if (picking.flyFor !== row.dataset.value) {
    clearTimeout(picking.hover);
    picking.hover = setTimeout(() => {
      if (!els.picker.hidden && picking.active === row.dataset.value) {
        openFly(row);
      }
    }, 160);
  }
});
els.pickList.addEventListener("click", event => {
  const row = event.target.closest?.(".pick-row");
  if (row) {
    pickModel(row.dataset.value);
  }
});
els.pickFly.addEventListener("pointermove", event => {
  clearTimeout(picking.hover);
  const option = event.target.closest?.(".pick-eff");
  if (option && picking.flyActive !== option.dataset.value) {
    picking.flyActive = option.dataset.value;
    showActive({ scroll: false });
  }
});
els.pickFly.addEventListener("click", event => {
  const option = event.target.closest?.(".pick-eff");
  if (option) {
    pickModel(picking.flyFor, option.dataset.value);
  }
});
els.pickList.addEventListener("scroll", () => closeFly());
window.addEventListener("resize", () => closePicker({ focus: false }));

// --- The header (the chat's title) and the Chat | Work switch ---------------------

function setFavicon(src) {
  const url = src || DEFAULT_FAVICON;
  if (els.favicon.getAttribute("src") !== url) {
    els.favicon.src = url;
  }
}
els.favicon.addEventListener("error", () => {
  if (els.favicon.getAttribute("src") !== DEFAULT_FAVICON) {
    els.favicon.src = DEFAULT_FAVICON;
  }
});

/**
 * Under a task that ended, the sites where it left the user's tabs on
 * another account (AgentService.accountsLeft), one line each, in the thread
 * after its last answer. Each line goes in as text: the site and the
 * account are the agent's words (accountsLeftLine).
 */
function renderAccountsLeft() {
  const left = conv?.kind === "work" ? AgentService.accountsLeft(conv) : [];
  els.accountsLeft.hidden = !left.length;
  els.accountsLeft.replaceChildren(...left.map(entry => div("accounts-left-line", accountsLeftLine(entry))));
}

function renderBinding() {
  const work = conv?.kind === "work";
  document.documentElement.dataset.mode = work ? "work" : "chat";
  document.documentElement.dataset.external = String(!!conv?.external);
  // An archived task reads as it was, without a box (renderArchivedBar),
  // and without an editor left open on a question, in another window say.
  document.documentElement.dataset.archived = String(work && !!conv.archivedAt);
  if (work && conv.archivedAt && editing) {
    stopEditing();
  }
  els.toChat.setAttribute("aria-pressed", String(!work));
  els.toWork.setAttribute("aria-pressed", String(work));
  // The directory, from either mode: from Chat, with the chats, where the
  // window keeps them.
  const dirLabel = !work && glue.keepsChats ? "Chats and tasks" : "All tasks";
  els.dir.title = dirLabel;
  els.dir.setAttribute("aria-label", dirLabel);
  els.favicon.hidden = work;
  if (work) {
    // The task's state is the directory's to show; hovering the title says it too.
    const { state, since, text } = conv.task;
    const name = taskName(conv) || "New task";
    if (renaming?.conv !== conv) {
      // Another chat shows: what the field said stays, as after a click outside.
      endRename({ keep: true, render: false });
      els.title.textContent = name;
      // With the first question whole where the name isn't it (taskTip).
      const tip = taskTip(conv) || name;
      els.title.title = state === "new" ? tip : `${tip}\n${STATE_LABELS[state]} · ${age(since)}${text ? `: ${text}` : ""}`;
    }
  } else {
    endRename({ keep: true, render: false });
    const info = glue.pageInfo();
    els.title.textContent = info.title;
    // The address with no query or fragment, which may hold a token; not
    // twice, for a page named by its address.
    const address = pageAddress(info.url);
    els.title.title = address && address !== info.title ? `${info.title}\n${address}` : info.title;
    setFavicon(info.image);
  }
  // A remote task that ended says why under its last answer (the observe layer's
  // stop reasons).
  const ended = work && !conv.busy ? remoteEnd(conv) : null;
  els.remoteEnd.hidden = !ended;
  els.remoteEnd.textContent = ended ?? "";
  renderAccountsLeft();
  renderNeeds();
  renderMenu();
  renderExternalBar();
  renderArchivedBar();
  renderLive();
  renderEarlier();
}

/**
 * Chat's way back: the first line of the empty Chat view offers back the
 * newest earlier chat about this page, as the glue finds it, with its age,
 * and its first question as the tooltip.
 */
function renderEarlier() {
  const offer = conv?.kind === "chat" && !conv.external && !conv.messages.length && !conv.busy ? (glue.earlierChat?.() ?? null) : null;
  els.earlier.hidden = !offer;
  if (!offer) {
    delete els.earlier.dataset.chat;
    els.earlier.removeAttribute("title");
    return;
  }
  els.earlier.dataset.chat = offer.uid;
  els.earlier.title = offer.question;
  const what = document.createElement("span");
  what.className = "earlier-what";
  what.textContent = "Earlier chat about this page";
  const when = document.createElement("span");
  when.className = "earlier-when";
  when.textContent = `, ${ago(offer.at)}`;
  els.earlierText.replaceChildren(what, when);
}

/** The Work switch's orange count: the tasks that need the user. */
function renderNeeds() {
  const n = AgentService.needsCount(scope);
  els.needs.hidden = n === 0;
  els.needs.textContent = String(n);
  els.toWork.title = n
    ? `Your tasks: ${n === 1 ? "1 needs" : `${n} need`} you`
    : "Your tasks, whichever tab you're on";
}

let bindingFrame = 0;
function scheduleBinding() {
  if (!bindingFrame) {
    bindingFrame = window.requestAnimationFrame(() => {
      bindingFrame = 0;
      renderBinding();
    });
  }
}

els.toChat.addEventListener("click", () => {
  if (conv?.kind === "work") {
    glue.setMode("chat");
  }
  els.input.focus();
});
els.toWork.addEventListener("click", () => {
  if (conv?.kind !== "work") {
    glue.setMode("work");
  } else {
    glue.toggleDirectory();
  }
  els.input.focus();
});
els.dir.addEventListener("click", () => glue.toggleDirectory());
// The way back's Open: the earlier chat comes back on this tab, ready for a
// question. One a tab took meanwhile isn't offered any more.
els.earlierOpen.addEventListener("click", async () => {
  const uid = els.earlier.dataset.chat;
  if (uid && (await glue.openChat?.(uid))) {
    els.input.focus();
  } else {
    renderEarlier();
  }
});

// A click anywhere in the panel is outside the directory (but its button).
document.addEventListener(
  "mousedown",
  event => {
    if (glue.directoryOpen && !event.target.closest?.("#dir, #to-work")) {
      glue.closeDirectory();
    }
    if (!els.menu.hidden && !event.target.closest?.("#menu, #more")) {
      closeMenu();
    }
    // Not on a ⋯: its click opens that answer's menu, or closes this one.
    if (!els.answerMenu.hidden && !event.target.closest?.("#answer-menu, .actions .more")) {
      closeAnswerMenu({ focus: false });
    }
    if (!els.picker.hidden && !event.target.closest?.("#picker, #pick-fly, #pick")) {
      closePicker({ focus: false });
    }
  },
  true
);

// --- The ⋯ menu -------------------------------------------------------------------

function renderMenu() {
  const work = conv?.kind === "work";
  // One New, for what the mode shows: a chat for this tab, or a task.
  els.newChat.hidden = work;
  els.newTask.hidden = !work;
  els.renameTask.hidden = !renamable();
  els.archiveTask.hidden = !archivable();
  els.archiveTask.textContent = conv?.archivedAt ? "Unarchive" : "Archive";
  els.archiveTask.title = els.archiveTask.hidden ? "" : archiveTip();
}

/** Can the shown task go to Archived, or come back? (taskmenu.sys.mjs) */
function archivable() {
  return TaskMenu.archivable(conv);
}

/** What Archive does, told before the click (taskmenu.sys.mjs). */
function archiveTip() {
  return TaskMenu.archiveTip(conv);
}

function closeMenu() {
  els.menu.hidden = true;
  els.more.setAttribute("aria-expanded", "false");
}

els.more.addEventListener("click", () => {
  if (els.menu.hidden) {
    renderMenu();
    els.menu.hidden = false;
    els.more.setAttribute("aria-expanded", "true");
    els.menu.querySelector("button:not([hidden])")?.focus();
  } else {
    closeMenu();
  }
});
els.menu.addEventListener("keydown", event => {
  const items = [...els.menu.querySelectorAll("button:not([hidden])")];
  const i = items.indexOf(document.activeElement);
  if (event.key === "Escape") {
    event.preventDefault();
    closeMenu();
    els.more.focus();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next = (i + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }
});
/**
 * New chat for this tab, from the menu's New or Chat's directory: the tab's
 * chat starts over, its thread kept as an earlier chat (AgentService.reset),
 * and the cursor goes in the empty box.
 */
function startChatOver() {
  if (conv && conv.kind !== "work") {
    AgentService.reset(conv);
    els.input.value = "";
    autoGrow();
    els.input.focus();
  }
}
els.newChat.addEventListener("click", () => {
  closeMenu();
  startChatOver();
});
els.newTask.addEventListener("click", () => {
  closeMenu();
  glue.newTask();
});
els.archiveTask.addEventListener("click", () => {
  closeMenu();
  if (!archivable()) {
    return;
  }
  if (conv.archivedAt) {
    unarchive();
    return;
  }
  // The panel moves on, as from a task the user is done with; Archived
  // opens it again.
  const archived = conv;
  AgentService.archiveTask(archived);
  glue.leaveTask(archived);
});

/** Back to the list, and to the box: the task stays shown. */
function unarchive() {
  if (conv?.archivedAt) {
    AgentService.unarchiveTask(conv);
    renderBinding();
    renderStatus();
    els.input.focus();
  }
}
els.unarchive.addEventListener("click", unarchive);

// --- Renaming a task ---------------------------------------------------------
// More's Rename task, or a double-click on the header's name, turns the name
// into a field. Enter, or a click outside, keeps what it says, and an empty
// one gives the task its own name back, the one round one settled
// (AgentService.renameTask, ownTaskName); Esc leaves the name as it was. A
// task another program drives keeps its name.

function renamable() {
  return conv?.kind === "work" && !conv.external;
}

function startRename() {
  closeMenu();
  if (!renamable() || renaming) {
    return;
  }
  const field = document.createElement("input");
  field.type = "text";
  field.value = taskName(conv);
  // The task's own name: what an empty name goes back to.
  field.placeholder = ownTaskName(conv) || "New task";
  field.setAttribute("aria-label", "Task name");
  renaming = { conv, field, start: field.value };
  els.title.title = "";
  els.title.replaceChildren(field);
  field.addEventListener("keydown", event => {
    // As in the question box: the IME's own keys only compose.
    if (event.isComposing) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      endRename({ keep: true });
      els.input.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      endRename();
      els.input.focus();
    }
  });
  // A click outside keeps it; the focus stays where the click put it.
  field.addEventListener("blur", () => endRename({ keep: true }));
  field.focus();
  field.select();
}

/**
 * The header's name again, the field's words kept if `keep`. A name left as
 * it was renames nothing, as in All tasks: it would make the name it shows
 * the user's own, which round one would no longer settle
 * (AgentService.settleName), and a question cut short would keep its "…".
 */
function endRename({ keep = false, render = true } = {}) {
  const edit = renaming;
  if (!edit) {
    return;
  }
  renaming = null;
  // Mirrored for the phone's Rename in hub.sys.mjs's hub.rename: change both.
  if (keep && edit.field.value !== edit.start) {
    AgentService.renameTask(edit.conv, edit.field.value);
  }
  if (render) {
    renderBinding();
  }
}

els.renameTask.addEventListener("click", startRename);
els.title.addEventListener("dblclick", () => startRename());
$("close").addEventListener("click", () => {
  closeMenu();
  glue.closePanel();
});

// --- The composer --------------------------------------------------------------

/** What the idle box says, longest first (hintsFor). */
function placeholders() {
  const available = conv ? availability(conv.harness) : { ok: true };
  if (!available.ok) {
    return [available.reason, "This agent isn't available"].filter(Boolean);
  }
  if (conv?.kind === "work") {
    return [conv.messages.length ? PLACEHOLDERS.reply : PLACEHOLDERS.task];
  }
  return [PLACEHOLDERS.chat];
}

/**
 * What the empty box says, longest first: it shows the first that fits its
 * two lines (fitHint). A busy chat's says only what Enter and Steer do: the
 * thinking row, the steps and Stop show that the agent works (with no
 * "Working… ·" before it).
 */
function hintsFor(busy) {
  if (!busy) {
    return waits(conv) ? ["Reading the files…"] : placeholders();
  }
  const ask = openAsk();
  if (ask) {
    return ask.questions.some(q => takesWords(ask, q))
      ? ["Answer in your own words, or pick above…", "Type an answer, or pick above…"]
      : ["Answer the agent's question above, or Skip", "Answer above, or Skip"];
  }
  if (openPermission()) {
    return ["Reply to decline, and say what to do instead…", "Reply to decline…"];
  }
  return [`Enter queues, ${STEER_KEY} steers`];
}

/** The empty box's words, longest first (hintsFor). */
let hints = [];

function setHints(texts) {
  if (texts.length === hints.length && texts.every((text, i) => text === hints[i])) {
    return;
  }
  hints = texts;
  fitHint();
}

/**
 * The box shows the first hint that fits its two lines, else the last.
 * Gecko counts an empty box's placeholder in scrollHeight, so one that
 * doesn't fit reads as a scrollHeight past clientHeight. Words in the box
 * hide the placeholder: it fits again once they go (autoGrow), and when the
 * box's width changes.
 */
function fitHint() {
  const input = els.input;
  for (const [i, text] of hints.entries()) {
    input.placeholder = text;
    if (input.value || i === hints.length - 1 || input.scrollHeight <= input.clientHeight + 1) {
      return;
    }
  }
}

/** The agent's open permission request, which a message sent now declines
 * (AgentService.steer): the user wrote back instead of choosing. */
function openPermission(target = conv) {
  return target?.busy ? target.messages.findLast(m => m.role === "permission" && m.answer === null) : null;
}

/** While the agent works, the empty question box says what it is doing and
 * what Enter and Steer do, and Send turns into Stop. */
function renderStatus() {
  // For every chat, since it hides the bar too: called only for a task
  // another agent drives, it left "Finished · now" on the next chat shown.
  renderExternalBar();
  if (conv?.external) {
    // Read-only: no question box, no Send, Steer or Stop of the chat's.
    els.send.hidden = true;
    els.stop.hidden = true;
    els.steer.hidden = true;
    els.empty.hidden = true;
    document.body.classList.remove("busy");
    return;
  }
  const busy = !!conv?.busy;
  els.send.hidden = busy;
  els.stop.hidden = !busy;
  setHints(hintsFor(busy));
  document.body.classList.toggle("busy", busy);
  els.empty.hidden = !!conv?.messages.length;
  renderEarlier();
  updateSend();
}

/**
 * Whether the chat ends in a thought row that's still live (fillThought): it
 * already says the agent is thinking, so the busy box leaves its status out.
 * A later wait has no row, and the box says it.
 */
function thinkingRow() {
  const last = conv?.messages.findLast(m => !m.hidden);
  return last?.role === "thought" && (last.ms === null || last.ms === undefined);
}

/** Send is dimmed while there is nothing to send. While the agent works,
 * Steer shows beside Stop once there is: Enter queues the message, and Steer
 * sends it into the running turn. With a permission open, Enter sends it at
 * once as well (openPermission), so Steer would only repeat it. */
function updateSend() {
  const draft = conv?.draft;
  const empty = !els.input.value.trim() && !draft?.selection && !draft?.attachments?.length;
  els.send.disabled = empty;
  els.steer.hidden = empty || !conv?.busy || !!conv.external || !!openPermission() || !!openAsk();
  els.steer.title = `Send it now, into the agent's turn (${STEER_KEY}). Enter queues it for when the turn ends.`;
}

function renderChip() {
  const selection = conv?.draft?.selection ?? "";
  els.chip.hidden = !selection;
  els.chipText.textContent = selection;
  updateSend();
}

/** The files waiting in the composer, each with a ✕ to take it out. */
function renderAttachments() {
  const items = conv?.draft?.attachments ?? [];
  els.attachments.hidden = !items.length;
  updateSend();
  els.attachments.replaceChildren(
    ...items.map(item => {
      const el = fileBadge(item, `attachment ${item.state}`);
      if (item.error) {
        el.title = `${item.name}: ${item.error}`;
      }
      const label = div("label");
      label.append(div("name", item.name), div("info", item.state === "reading" ? "Reading…" : item.error || item.info));
      const remove = document.createElement("button");
      remove.className = "icon remove";
      remove.title = "Remove";
      remove.textContent = "✕";
      remove.addEventListener("click", () => {
        if (conv?.draft) {
          AgentService.setDraft(conv, { ...conv.draft, attachments: conv.draft.attachments.filter(file => file !== item) });
        }
        renderAttachments();
        els.input.focus();
      });
      onePress(remove);
      el.append(label, remove);
      return el;
    })
  );
}

function renderAll() {
  els.messages.replaceChildren(listFor(conv), els.handoff, els.accountsLeft, els.live);
  // An upload card back in view arms again before it takes a click.
  rearmUploads();
  pruneList();
  renderExternal();
  renderBinding();
  renderOptions();
  renderOffer();
  renderChip();
  renderHandBack();
  renderAttachments();
  renderQueue();
  renderMessages();
  toEnd();
}

function onChange(change) {
  if (change.type === "reset") {
    editing = null;
    closeAnswerMenu({ focus: false });
    listFor(conv).replaceChildren();
    renderAll();
  } else if (change.type === "offer") {
    renderOffer();
  } else if (change.type === "truncate") {
    // An edited question: it and what came after it go.
    if (answerFor && change.dropped.includes(answerFor.message)) {
      closeAnswerMenu({ focus: false });
    }
    for (const message of change.dropped) {
      rendered.get(message)?.el.remove();
    }
    for (const group of listFor(conv).querySelectorAll(":scope > .steps:empty")) {
      group.remove();
    }
  } else if (change.type === "session" || change.type === "options") {
    renderOptions();
  } else if (change.type === "status" || change.type === "busy") {
    if (conv?.busy) {
      stopEditing();
    }
    renderStatus();
    // What Enter and Steer do follows the turn (renderHandBack).
    renderHandBack();
    if (change.type === "busy") {
      scheduleRender(); // steps stop running with the turn
      renderOptions();
      renderLive();
      // Retry waits for the turn's end (renderAnswerMenu).
      if (!els.answerMenu.hidden) {
        renderAnswerMenu();
      }
    }
  } else if (change.type === "task" || change.type === "zen") {
    scheduleBinding();
    renderExternal();
    renderHandBack();
  } else if (change.type === "steps") {
    renderExternal();
  } else if (change.type === "queue") {
    renderQueue();
  } else if (change.type === "draft") {
    // Stop, a failed turn or a queued row's Edit put queued messages back in
    // the box.
    loadDraft();
  } else if (change.type === "files") {
    // A file's read ended, in this panel or another window's: only the
    // files draw again, so what's typed in the box and its caret stay.
    renderAttachments();
  } else {
    scheduleRender();
  }
}

// --- Composer ---------------------------------------------------------------

/** The box grows with what the user types. Empty, it keeps its two lines
 * (rows, min-height), and its hint fits them (fitHint): Gecko counts an
 * empty box's placeholder in scrollHeight, so a busy chat's that wrapped
 * past two lines at Zen's narrowest sidebar sized the box, and the next
 * chat's too, since show() grows the box before that chat's placeholder
 * goes in. */
function autoGrow() {
  els.input.style.height = "auto";
  if (els.input.value) {
    els.input.style.height = `${Math.min(els.input.scrollHeight, 200)}px`;
  } else {
    fitHint();
  }
}

/** The box's words, selection and files go into the conversation's draft,
 * which AgentService keeps in its own realm (setDraft): a draft this panel
 * made, left in the box, kept the panel's whole window for as long as the
 * chat or the task was kept. */
function saveDraft() {
  if (conv) {
    AgentService.setDraft(conv, { text: els.input.value, selection: conv.draft?.selection ?? "", attachments: conv.draft?.attachments ?? [] });
  }
}

// The files this panel is reading. One whose read hasn't ended when the
// panel goes says it wasn't read, so nothing waits on it to send.
const reading = new Set();

/** Attach files to the shown conversation's next question. They are read
 * right away, while the user types, into files of AgentService's own. */
function addFiles(files) {
  if (!conv || conv.external || !files.length) {
    return;
  }
  const target = conv;
  const maxChars = Services.prefs.getIntPref(PREF_MAX_CHARS, 120000);
  const added = [];
  for (const file of files) {
    const item = AgentService.newDraftFile({ name: file.name || "file", kind: kindOf(file) });
    reading.add(item);
    // A Work task keeps the file as attached too, for a script's upload
    // (issue #13's C): the file is ready once both are done.
    Promise.all([readAttachment(file, { maxChars }), AgentService.keepDraftFile(target, item, file)])
      .then(
        ([read]) => AgentService.fileRead(item, read),
        e => {
          if (!(e instanceof Refused)) {
            console.error("[agent-sidebar] could not read", item.name, e);
          }
          AgentService.fileFailed(item, e instanceof Refused ? e.message : "could not read it");
        }
      )
      // The file draws again in every sidebar on its draft, this one too
      // (AgentService's "files" change).
      .then(() => reading.delete(item));
    added.push(item);
  }
  const draft = target.draft;
  AgentService.setDraft(target, { text: draft ? draft.text : els.input.value, selection: draft?.selection ?? "", attachments: [...(draft?.attachments ?? []), ...added] });
  renderAttachments();
}

/** Whether `chat`'s box waits for its send's files: it says so and takes no
 * other send. Not once queued messages came back into it since the send
 * began (composed): that send is off, and the user's next Enter is a new
 * one, also when it comes before the files are read. */
function waits(chat) {
  return waitingFor?.conv === chat && waitingFor.back === chat.backToBox;
}

/** The box's message for `target` once its files are read, and the box
 * emptied; null when there is nothing to send, or another tab is shown by
 * then (the files stay with this one), or queued messages came back into
 * the box meanwhile (AgentService.queueToDraft), whichever chat was shown
 * then and whatever send of another chat waited after this one. A file
 * whose read didn't end (its panel closed first) isn't sent. */
async function composed(target) {
  if ((target.draft?.attachments ?? []).some(item => item.state === "reading")) {
    const wait = (waitingFor = { conv: target, back: target.backToBox });
    renderStatus();
    try {
      // AgentService's word that each read ended, whichever panel reads it.
      await Promise.all(target.draft.attachments.map(item => AgentService.fileSettled(item)));
    } finally {
      if (waitingFor === wait) {
        waitingFor = null;
      }
    }
    if (conv !== target || target.backToBox !== wait.back) {
      return null;
    }
    renderStatus();
  }
  const items = target.draft?.attachments ?? [];
  const selection = target.draft?.selection ?? "";
  const attachments = items
    .filter(item => (item.state ?? "ready") === "ready")
    .map(({ state, error, ...attachment }) => attachment);
  const question = els.input.value.trim() || (selection || attachments.length ? glue.defaultQuestion() : "");
  if (!question) {
    return null;
  }
  els.input.value = "";
  autoGrow();
  AgentService.setDraft(target, null);
  renderChip();
  renderAttachments();
  return { question, selection, attachments };
}

/** The chat whose send is giving its task back right now (handBackBySend),
 * and that hand back's promise, which a second press waits for (submit). */
let handingBack = null;
let handBackRun = null;

/** What a send that gives the task back clears, in the hold card's words. */
const HANDBACK_CLEARS = "Password, card and code fields there are cleared, so submit what you type first.";
/**
 * The buttons the line names, each set like itself (labels.mjs): the
 * page card's Resume agent, a filled button in the card's ink, and Steer,
 * the accent pill by the box.
 */
const HANDBACK_NAMES = { "Resume agent": "label-ink", Steer: "label-accent" };

/**
 * Does the user's press send the message to the agent now, as submit
 * decides? Enter does while the agent is idle, and while it waits on a
 * permission, which the message declines; Steer does while its turn runs.
 * An open question takes the box's words as its answer, and a turn that is
 * stopping takes no message until it ends.
 */
function goesNow(target, steer) {
  if (openAsk(target)) {
    return false;
  }
  return !target.busy || ((steer || !!openPermission(target)) && !target.stopRequested);
}

/**
 * The line over the box while the user holds the chat's task by Take over
 * (AgentService.isHeld). When this window shows one of the task's pages on
 * a site it had at the Take over (glue.sendHandBack), sending is Resume
 * agent: the line says so before the press, in the hold card's terms, and
 * offers Keep control, which lasts for this hold. Otherwise it says that
 * only Resume agent on the page's card gives the task back. An agent's
 * hand-off, a permission hold and every other chat show none.
 */
function renderHandBack() {
  // A self-check window's tasks (scope) run scripted: never the user's press.
  const held = conv?.kind === "work" && !conv.external && !conv.scope && AgentService.isHeld(conv) === "takeover";
  els.handback.hidden = !held;
  if (!held) {
    els.input.removeAttribute("aria-describedby");
    return;
  }
  const state = glue.sendHandBack?.(conv) ?? null;
  const agent = isolated(AgentService.agentName(conv));
  const site = (state?.applies && state.site && isolated(state.site)) || null;
  // The line says what the user's Enter and Steer do now: while the agent's
  // turn runs, Enter queues the message and gives nothing back.
  const enter = goesNow(conv, false);
  const steer = goesNow(conv, true);
  const giving = handingBack === conv;
  let text;
  if (giving) {
    text = `Giving ${site ?? "the task"} back to ${agent}\u2026`;
  } else if (site && conv.keepControl) {
    text = `You keep control of ${site}: sending doesn't give it back. Resume agent on the page's card does.`;
  } else if (site && enter) {
    text = `Sending gives ${site} back to ${agent}. ${HANDBACK_CLEARS}`;
  } else if (site && steer) {
    text = `The agent's turn is running: Steer gives ${site} back to ${agent} now. Enter waits for the turn to end and gives nothing back. ${HANDBACK_CLEARS}`;
  } else if (site) {
    text = `You have control of ${site}: sending now doesn't give it back. Resume agent on the page's card does.`;
  } else {
    text = "You have control of this task's pages: sending doesn't give them back. Resume agent on the page's card does.";
  }
  setLabelled(els.handbackText, text, HANDBACK_NAMES);
  els.handbackKeep.hidden = !site || giving || !(enter || steer || conv.keepControl);
  els.handbackKeep.setAttribute("aria-pressed", String(!!conv.keepControl));
  els.input.setAttribute("aria-describedby", "handback-text");
}

els.handbackKeep.addEventListener("click", event => {
  if (event.isTrusted && conv) {
    AgentService.setKeepControl(conv, !conv.keepControl);
    renderHandBack();
  }
});

/**
 * Send the box's message. While the agent works, Enter queues it for when
 * the turn ends, and Steer (or Cmd+Enter) sends it into the running turn;
 * with a permission open, it goes at once and declines the request. Whether
 * the agent works is decided once the files are read.
 *
 * The user's own press (Enter, Send or Steer: `trusted`) on a message that
 * goes to the agent now gives the task back as Resume agent does, when the
 * line over the box says so: the hold card's path runs first, and the
 * message goes once it's done, with a note that tells the agent. A message
 * queued for the turn's end, and every other sender, give nothing back.
 */
async function submit({ steer = false, trusted = false } = {}) {
  // An archived task is read-only until Unarchive.
  if (!conv || conv.external || conv.archivedAt || waits(conv)) {
    return;
  }
  const target = conv;
  const ask = openAsk(target);
  if (ask) {
    // The agent waits on its question: the box's words answer it. What
    // else the box holds (the selection, files) stays for the next message.
    const words = els.input.value.trim();
    if (words && askWords(ask, words)) {
      els.input.value = "";
      autoGrow();
      saveDraft();
      updateSend();
      followUp(target);
    }
    return;
  }
  const message = await composed(target);
  if (!message) {
    return;
  }
  // Only the user's own press marks it: as it goes out, now or from the
  // queue, such a message gives back a Work chat's task that had ended
  // (AgentService.resumeFinished).
  if (trusted) {
    message[USER_SEND] = true;
  }
  // A press while this chat's send gives the task back waits for it: the
  // first message goes first, with its note, and this one after it.
  if (handingBack === target && handBackRun) {
    await handBackRun.catch(() => null);
  }
  if (trusted && goesNow(target, steer) && target.kind === "work" && !target.scope && AgentService.isHeld(target) === "takeover" && !target.keepControl) {
    handingBack = target;
    const run = (handBackRun = glue.handBackBySend(target));
    renderHandBack();
    try {
      message.handBack = await run;
    } catch (e) {
      console.error("[agent-sidebar] the send didn't give the task back", e);
    } finally {
      if (handBackRun === run) {
        handingBack = null;
        handBackRun = null;
      }
      renderHandBack();
    }
  }
  // Each goes to the chat's end once it's out (followUp): a queued one
  // shows its row first, which moves the end.
  if (!target.busy) {
    const sent = glue.submit(target, message);
    followUp(target);
    await sent;
  } else if (steer || openPermission(target)) {
    const sent = glue.steer(target, message);
    followUp(target);
    await sent;
  } else {
    glue.enqueue(target, message);
    followUp(target);
  }
}

/** The box shows the conversation's draft again: Stop, a failed turn or a
 * queued row's Edit put queued messages back in it
 * (AgentService.queueToDraft). A send still waiting for its files is off
 * (composed): what came back would go with it, before the user has read it
 * again. So the box no longer says it waits, and takes the next send. */
function loadDraft() {
  if (waitingFor?.conv === conv) {
    waitingFor = null;
    renderStatus();
  }
  // The box grows over the chat with what came back: a view at the chat's
  // end stays there, as the answer's drawings keep it (renderMessages).
  noteScroll();
  const stick = !scrolledUp && (nearBottom() || following === conv);
  els.input.value = conv?.draft?.text ?? "";
  autoGrow();
  renderChip();
  renderAttachments();
  updateSend();
  if (stick) {
    toEnd();
  }
}

// --- One press a click series ------------------------------------------------
// Some buttons take themselves away: a queued row's Steer, Edit and ✕, and
// the ✕ of the box's selection and of a file. A double click's second press
// comes down on what is there by then, which the user didn't mean:
// - another queued row's button, as the rows move: it would send a second
//   message into the agent's turn, for good, or drop one;
// - after Edit, which fills the box, the ✕ of a file that just came back,
//   which would go off the message, and in Work lose its kept bytes; the
//   box's words, which it would select for the next key to replace; or the
//   chat, which would take the focus off the box.
// So the rest of such a series does nothing, wherever in the panel it lands.
// `detail` counts a series' presses: one at 1 starts a new series, and does
// what it always does.
//
// So does a press over a second after the series' last one, whatever its
// count. Another series' first press can miss the panel, as on a Mac, where
// a click on a window that isn't in front may only bring it there, and its
// second, on Stop, has to work. The cost: where the system's double-click
// interval is set to over a second, a double click slower than a second
// isn't caught.

/** The longest between two presses of one series (above). */
const SERIES_GAP_MS = 1000;
/** When the last press of a series that began on one of those buttons came
 * (its event's timeStamp), else null. */
let seriesPress = null;

for (const type of ["mousedown", "click", "dblclick"]) {
  window.addEventListener(
    type,
    event => {
      // A press's mousedown says whose it is, and its click goes with it,
      // however long the button was held.
      if (type === "mousedown") {
        const rest = seriesPress !== null && event.detail > 1 && event.timeStamp - seriesPress <= SERIES_GAP_MS;
        seriesPress = rest ? event.timeStamp : null;
      }
      if (seriesPress !== null && event.detail > 1) {
        // A mousedown's default moves the focus and selects.
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );
}

/** A double click on `button`, or a longer series, counts as one press. */
function onePress(button) {
  button.addEventListener("click", event => {
    seriesPress = event.timeStamp;
  });
}

/** Edit on a queued row: its message leaves the queue for the box, as the
 * whole queue does at Stop (AgentService.queueToDraft), and the user goes on
 * with it there: the caret at its end, before the words the box had. One
 * that has gone out meanwhile stays sent, and only its row goes. */
function editQueued(item) {
  const typed = els.input.value;
  if (!conv || !AgentService.queueToDraft(conv, [item]).length) {
    renderQueue();
    return;
  }
  els.input.focus();
  const end = els.input.value.length - (typed.trim() ? typed.length + 2 : 0);
  els.input.setSelectionRange(end, end);
}

/** The messages waiting for the agent's turn to end, oldest first, each on
 * one line with its files' count, Steer (send it now), Edit (back into the
 * box) and ✕. */
function renderQueue() {
  const items = conv && !conv.external ? (conv.queue ?? []) : [];
  els.queue.hidden = !items.length;
  els.queueList.replaceChildren(
    ...items.map(item => {
      const row = document.createElement("li");
      row.append(div("text", item.question));
      const files = item.files?.length ?? item.attachments?.length ?? 0;
      if (files) {
        row.append(div("count", files === 1 ? "1 file" : `${files} files`));
      }
      const steer = document.createElement("button");
      steer.className = "pill";
      steer.textContent = "Steer";
      steer.title = "Send it now, into the agent's turn";
      steer.addEventListener("click", () => {
        const target = conv;
        AgentService.dequeue(target, item.id);
        glue.steer(target, item);
        followUp(target);
      });
      // The pencil a sent question has (fillQuestion).
      const pencil = actionRow([["edit", "Edit"]]);
      const edit = pencil.firstChild;
      edit.addEventListener("click", () => editQueued(item));
      const remove = document.createElement("button");
      remove.className = "icon remove";
      remove.textContent = "✕";
      remove.title = "Don't send it";
      remove.setAttribute("aria-label", "Don't send it");
      // Never sent: the bytes its files kept for uploads go with it.
      remove.addEventListener("click", () => AgentService.dequeue(conv, item.id, { discard: true }));
      // Every row's buttons have the same names, so a screen reader hears
      // each one's message after its name, and what Steer does before it.
      const message = plainText(item.question, 100);
      steer.setAttribute("aria-description", `${steer.title}: ${message}`);
      edit.setAttribute("aria-description", message);
      remove.setAttribute("aria-description", message);
      [steer, edit, remove].forEach(onePress);
      const buttons = div("queue-buttons");
      buttons.append(steer, pencil, remove);
      row.append(buttons);
      return row;
    })
  );
}

// The box's width follows the sidebar's: its words take their lines again,
// and its hint fits again. A frame later, since growing the box in the
// observer's own callback is a resize loop the observer reports.
let inputWidth = -1;
new ResizeObserver(() => {
  if (els.input.clientWidth !== inputWidth) {
    inputWidth = els.input.clientWidth;
    requestAnimationFrame(autoGrow);
  }
}).observe(els.input);

/** Typing a question starts the agent and the session if they were stopped
 * (after sitting unused) or closed, so they are ready by the time it is sent. */
function warmUp() {
  if (conv && !conv.busy && (!conv.sessionId || !conv.conn || conv.conn.exited)) {
    AgentService.prewarm(conv);
  }
}

els.input.addEventListener("input", () => {
  autoGrow();
  // The draft stays current, so that putting queued messages back in the box
  // (AgentService.queueToDraft: Stop, a queued row's Edit) keeps what is
  // typed.
  saveDraft();
  updateSend();
  warmUp();
});
els.input.addEventListener("focus", warmUp);
// Back from installing a CLI: the agents are looked for again, and the
// panel follows (subscribeAgents), with no restart.
els.input.addEventListener("focus", () => AgentService.refreshAgents());
els.input.addEventListener("keydown", event => {
  // A key the user's IME takes (a Chinese or Japanese composition's Enter or
  // Escape) only commits or cancels the composition, whichever way the
  // platform's keydown reads.
  if (event.isComposing) {
    return;
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    // Once a press: Enter on a queued row's Edit brings the focus here, and
    // the same key, still held down, would send what just came back.
    if (!event.repeat) {
      submit({ steer: steerKey(event), trusted: event.isTrusted });
    }
  } else if (event.key === "Escape") {
    event.preventDefault();
    if (glue.directoryOpen) {
      glue.closeDirectory();
    } else {
      glue.focusPage();
    }
  }
});
els.send.addEventListener("click", event => submit({ trusted: event.isTrusted }));
els.steer.addEventListener("click", event => submit({ steer: true, trusted: event.isTrusted }));
els.stop.addEventListener("click", () => conv && AgentService.cancel(conv));
onePress($("chip-remove"));
$("chip-remove").addEventListener("click", () => {
  if (conv?.draft) {
    AgentService.setDraft(conv, { ...conv.draft, selection: "" });
  }
  renderChip();
  els.input.focus();
});

// Files: the + button, a paste (a screenshot, or files copied in Finder), or
// a drop anywhere on the panel.
els.attach.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", () => {
  addFiles([...els.fileInput.files]);
  els.fileInput.value = "";
  els.input.focus();
});
els.input.addEventListener("paste", event => {
  const data = event.clipboardData;
  if (!data) {
    return;
  }
  let files = [...data.files]; // files copied in Finder
  // An image, unless the paste is really text that also has a picture of
  // itself (some apps add one). "Copy Image" adds the image's URL as text.
  const text = data.getData("text/plain");
  if (!files.length && (!text.trim() || /^\s*(https?|data|blob|file):\S*\s*$/.test(text))) {
    try {
      const image = imageFromClipboard(data);
      files = image ? [image] : [];
    } catch (e) {
      console.error("[agent-sidebar] could not read the pasted image", e);
    }
  }
  if (files.length) {
    event.preventDefault();
    addFiles(files);
  }
});
let dragDepth = 0;
const carriesFiles = event => [...(event.dataTransfer?.types ?? [])].includes("Files");
function endDrag() {
  dragDepth = 0;
  document.body.classList.remove("dragging");
}
document.addEventListener("dragenter", event => {
  if (carriesFiles(event)) {
    event.preventDefault();
    dragDepth++;
    document.body.classList.add("dragging");
  }
});
document.addEventListener("dragover", event => {
  if (carriesFiles(event)) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }
});
document.addEventListener("dragleave", event => {
  if (carriesFiles(event) && --dragDepth <= 0) {
    endDrag();
  }
});
document.addEventListener("drop", event => {
  if (carriesFiles(event)) {
    event.preventDefault();
    endDrag();
    addFiles([...event.dataTransfer.files]);
    // Files dragged in from another app: the address bar may still be open.
    glue.releaseAddressBar?.();
    els.input.focus();
  }
});


// --- A remote task's arrival ---------------------------------------------------

let arrivalActions = null;
let arrivalTimer = null;

/** The arrival card: `text`, with Watch and Stop, for `ms`. It takes no focus. */
function showArrival(text, actions, ms) {
  fillSource(els.arrivalText, text);
  els.arrival.setAttribute("aria-label", text);
  els.arrival.hidden = false;
  arrivalActions = actions;
  armArrival(ms);
}

/** Go after `ms`, but not from under the pointer or the keyboard's focus. */
function armArrival(ms) {
  clearTimeout(arrivalTimer);
  arrivalTimer = setTimeout(() => (els.arrival.matches(":hover, :focus-within") ? armArrival(ms) : hideArrival()), ms);
}

function hideArrival() {
  clearTimeout(arrivalTimer);
  arrivalTimer = null;
  arrivalActions = null;
  els.arrival.hidden = true;
}

for (const [button, name] of [
  [els.arrivalWatch, "watch"],
  [els.arrivalStop, "stop"],
]) {
  button.addEventListener("click", () => {
    const actions = arrivalActions;
    hideArrival();
    actions?.[name]?.();
  });
}
els.arrivalClose.addEventListener("click", hideArrival);

// --- Editing a question -------------------------------------------------------

/** Edit a question in place. Sending it asks again from there: the question
 * and everything after it go, and the agent forgets them (AgentService.send).
 * The passage and the files go with it as they were. When the agent can't go
 * back to right before the question, a line under the box says what else it
 * forgets, before the edit goes (AgentService.editPlan). */
function startEditing(el) {
  const message = messageOf.get(el);
  // Mirrored for the phone's edit in hub.sys.mjs's editTarget: change both.
  if (!conv || conv.busy || conv.archivedAt || !message) {
    return;
  }
  stopEditing();
  editing = { message, el };
  const box = document.createElement("textarea");
  box.rows = 1;
  box.value = message.text;
  box.setAttribute("aria-label", "Edit the question");
  const cancel = document.createElement("button");
  cancel.className = "cancel";
  cancel.textContent = "Cancel";
  // The same round Send as the question box's.
  const send = document.createElement("button");
  send.className = "send round";
  send.title = "Send (Enter)";
  send.setAttribute("aria-label", "Send");
  const buttons = div("buttons");
  buttons.append(cancel, send);
  const editor = div("editor");
  editor.append(box);
  const loss = editLossText(AgentService.editPlan(conv, conv.messages.indexOf(message)), conv.kind === "work");
  if (loss) {
    const line = div("edit-loss", loss);
    line.id = "edit-loss";
    box.setAttribute("aria-describedby", line.id);
    editor.append(line);
  }
  editor.append(buttons);
  el.querySelector(":scope > .text").replaceWith(editor);
  el.querySelector(":scope > .meta")?.remove();
  el.querySelector(":scope > .meta-url-row")?.remove();
  el.querySelector(":scope > .actions")?.remove();
  el.classList.add("editing");
  const grow = () => {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 300)}px`;
  };
  box.addEventListener("input", grow);
  box.addEventListener("keydown", event => {
    // As in the question box: the IME's own keys only compose.
    if (event.isComposing) {
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendEdit(box.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      stopEditing();
      els.input.focus();
    }
  });
  cancel.addEventListener("click", () => {
    stopEditing();
    els.input.focus();
  });
  send.addEventListener("click", () => sendEdit(box.value));
  grow();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

/** Close the editor; the question shows as it was. */
function stopEditing() {
  if (!editing) {
    return;
  }
  const { message, el } = editing;
  editing = null;
  el.classList.remove("editing");
  fillQuestion(el, message);
}

/** A question's source once the user sends it again here (Edit, Retry): a
 * remote task's or the phone's words are the user's own then. */
function ownSource(source) {
  return source === "remote" || source === "phone" ? null : source;
}

function sendEdit(text) {
  const message = editing?.message;
  // Mirrored for the phone's edit in hub.sys.mjs's editTarget: change both.
  if (!message || !conv || conv.busy || conv.archivedAt) {
    return;
  }
  const attachments = message.attachments ?? [];
  // Mirrored for the phone's blank words in hub.sys.mjs's hub.edit: change both.
  const question = text.trim() || (message.selection || attachments.length ? glue.defaultQuestion() : "");
  if (!question) {
    return;
  }
  editing = null; // the question's element goes with it
  els.input.focus();
  // The edit is the user's own words, here, even of a question another of
  // their agents sent (a remote task's) or they sent from their phone: it
  // doesn't keep that source. A task's first question keeps the chat it
  // carries.
  glue.submit(conv, {
    question,
    selection: message.selection,
    attachments,
    replace: message,
    source: ownSource(message.source),
    carried: message.carried ?? null,
  });
  followUp(conv);
}

// --- An answer's ⋯ (Chat): Retry and Branch into Work ------------------------

let answerFor = null; // the answer whose ⋯ opened the menu: { message, button }

/** The question an answer replies to: the user's message its turn started with. */
function questionOf(message) {
  const i = conv?.messages.indexOf(message) ?? -1;
  return i < 0 ? null : (conv.messages.slice(0, i).findLast(m => m.role === "user" && !m.hidden) ?? null);
}

/** Open the ⋯ menu of an answer's row under its button, or over it where the panel ends; a second click closes it. */
function openAnswerMenu(button) {
  const message = messageOf.get(button.closest(".msg"));
  if (!els.answerMenu.hidden && answerFor?.button === button) {
    closeAnswerMenu();
    return;
  }
  closeAnswerMenu({ focus: false });
  if (!message || !conv || conv.kind === "work" || conv.external) {
    return;
  }
  answerFor = { message, button };
  renderAnswerMenu();
  els.answerMenu.hidden = false;
  placeAnswerMenu();
  button.setAttribute("aria-expanded", "true");
  els.answerMenu.querySelector("button:not(:disabled)")?.focus();
}

/** The menu by its button: under it, or over it where the panel ends. Once the button leaves the thread's view, the menu closes. */
function placeAnswerMenu() {
  const button = answerFor?.button;
  const at = button?.isConnected ? button.getBoundingClientRect() : null;
  const view = els.messages.getBoundingClientRect();
  if (!at || at.bottom <= view.top || at.top >= view.bottom) {
    closeAnswerMenu({ focus: false });
    return;
  }
  const menu = els.answerMenu.getBoundingClientRect();
  const below = at.bottom + 4 + menu.height <= window.innerHeight - 8;
  els.answerMenu.style.top = `${below ? at.bottom + 4 : Math.max(8, at.top - 4 - menu.height)}px`;
  els.answerMenu.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - menu.width - 8))}px`;
}

/** Retry waits while the agent works, as Edit does; both need the answer's question. */
function renderAnswerMenu() {
  const question = answerFor ? questionOf(answerFor.message) : null;
  els.answerRetry.disabled = !question || !!conv?.busy;
  els.answerBranch.disabled = !question || !glue?.branchIntoWork;
}

function closeAnswerMenu({ focus = true } = {}) {
  if (els.answerMenu.hidden) {
    return;
  }
  els.answerMenu.hidden = true;
  const button = answerFor?.button;
  answerFor = null;
  button?.setAttribute("aria-expanded", "false");
  if (focus && button?.isConnected) {
    button.focus();
  }
}

/** Retry: the answer's question goes again as it was, as Edit with the same words does. */
function retry(message) {
  const question = questionOf(message);
  if (!question || !conv || conv.busy || conv.kind === "work") {
    return;
  }
  stopEditing();
  els.input.focus();
  glue.submit(conv, {
    question: question.text,
    selection: question.selection,
    attachments: question.attachments ?? [],
    replace: question,
    source: ownSource(question.source),
  });
  followUp(conv);
}

els.answerRetry.addEventListener("click", () => {
  const message = answerFor?.message;
  closeAnswerMenu({ focus: false });
  if (message) {
    retry(message);
  }
});
els.answerBranch.addEventListener("click", event => {
  // Only the user's own click, as for Open chat and Open task: the press
  // starts a Work agent at once.
  if (!event.isTrusted) {
    return;
  }
  const message = answerFor?.message;
  closeAnswerMenu({ focus: false });
  if (message && conv && conv.kind !== "work") {
    const question = questionOf(message);
    // On the answer the offer came with, the offer goes too, as its own
    // button's press drops it: a turn starts one task either way. An
    // earlier answer's branch leaves it up.
    if (question && conv.workOffer?.question === question) {
      AgentService.dropOffer(conv);
    }
    glue.branchIntoWork?.(conv, { upTo: message, question: question?.text ?? "" });
  }
});
els.answerMenu.addEventListener("keydown", event => {
  const items = [...els.answerMenu.querySelectorAll("button:not(:disabled)")];
  const i = items.indexOf(document.activeElement);
  if (event.key === "Escape") {
    event.preventDefault();
    closeAnswerMenu();
  } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && items.length) {
    event.preventDefault();
    items[(i + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  }
});
// The menu follows its button as the thread scrolls: an answer streaming in, or the user's scroll.
els.messages.addEventListener(
  "scroll",
  () => {
    if (!els.answerMenu.hidden) {
      placeAnswerMenu();
    }
  },
  { passive: true }
);

// --- Continue in Work: the offer (Chat) --------------------------------------

/**
 * The offer of Work under a Chat answer, while the chat has one
 * (AgentService.offerWork), in a window that can branch into Work: not the
 * self-check window's.
 */
function renderOffer() {
  els.offer.hidden = !(conv && conv.kind !== "work" && !conv.external && conv.workOffer && glue?.branchIntoWork);
}

els.offerGo.addEventListener("click", event => {
  // Only the user's own click, as for Branch into Work.
  if (!event.isTrusted) {
    return;
  }
  const chat = conv;
  const offer = chat?.workOffer;
  if (!offer || chat.kind === "work") {
    return;
  }
  AgentService.dropOffer(chat);
  glue.branchIntoWork?.(chat, { upTo: null, question: offer.question?.text ?? "" });
});
els.offerClose.addEventListener("click", () => {
  AgentService.dropOffer(conv);
  els.input.focus();
});

// --- Copying and saving answers ---------------------------------------------

/** The page of the question an answer replies to. */
function pageBefore(message) {
  const i = conv?.messages.indexOf(message) ?? -1;
  return i < 0 ? null : (conv.messages.slice(0, i).findLast(m => m.role === "user")?.page ?? null);
}

const feedbackTimers = new WeakMap();

/** Say what a button did, next to it, for a moment. A check mark replaces
 * its icon unless it failed. */
function flash(row, action, text, failed = false) {
  clearTimeout(feedbackTimers.get(row));
  if (failed) {
    delete row.dataset.done;
  } else {
    row.dataset.done = action;
  }
  row.dataset.feedback = text;
  row.classList.toggle("failed", failed);
  feedbackTimers.set(
    row,
    setTimeout(() => {
      delete row.dataset.done;
      delete row.dataset.feedback;
      row.classList.remove("failed");
    }, 2500)
  );
}

/** Copy or save an answer's Markdown, or one of its code blocks. */
async function act(button) {
  const row = button.closest(".actions");
  const message = messageOf.get(row.closest(".msg"));
  const block = row.closest(".code");
  const action = button.dataset.action;
  let text, extension;
  if (block) {
    const code = block.querySelector("pre code") ?? block.querySelector("pre");
    text = code.textContent.replace(/\n$/, "");
    extension = extensionFor(languageOf(code));
  } else {
    text = turnParts(message)
      .map(m => m.text.trim())
      .join("\n\n");
    extension = "md";
  }
  try {
    if (action === "copy") {
      copyText(window, text);
      flash(row, action, "Copied");
    } else {
      const page = pageBefore(message);
      const path = await saveText(window, {
        name: fileName(text, extension, page?.title ?? (conv?.kind === "work" ? taskName(conv) : undefined)),
        text: `${text}\n`,
        source: page?.url,
      });
      if (path) {
        flash(row, action, `Saved “${PathUtils.filename(path)}”`);
      }
    }
  } catch (e) {
    console.error(`[agent-sidebar] could not ${action} it`, e);
    flash(row, action, action === "copy" ? "Could not copy it" : "Could not save it", true);
  }
}

els.messages.addEventListener("click", event => {
  const button = event.target.closest(".actions button");
  if (button) {
    if (button.dataset.action === "edit") {
      startEditing(button.closest(".msg"));
    } else if (button.dataset.action === "more") {
      openAnswerMenu(button);
    } else {
      act(button);
    }
    return;
  }
  // A question's page link, on the user's own click: the page it was asked
  // on, which the glue reads from the chat (openChatPage), never from the
  // panel. The question counts among the chat's questions as they are now:
  // one dropped before it since it showed has moved it up.
  const pageLink = event.target.closest(".msg.user button.meta-link");
  if (pageLink) {
    event.preventDefault();
    const message = messageOf.get(pageLink.closest(".msg"));
    const question = message ? (conv?.messages.filter(m => m.role === "user").indexOf(message) ?? -1) : -1;
    if (event.isTrusted && question >= 0) {
      glue.openChatPage?.(conv.uid, question);
    }
    return;
  }
  // Links in answers open in a new tab, never inside the panel, and only on
  // the user's own click.
  const link = event.target.closest("a[href]");
  if (link) {
    event.preventDefault();
    if (event.isTrusted) {
      glue.openLink(link.href);
    }
  }
});

// --- The page the agent is on (Work) -----------------------------------------
//
// The card is drawn only while the user can see it, and only on a timer: one
// picture when it appears (or its task moves to another tab), then one every
// 2 s while the agent works there. Each picture is painted in the page's own
// process, only the part the card shows and at the card's own scale
// (AgentSidebarPictureParent.sys.mjs), so a page that is costly to paint
// can't stall the user's browser through the card: the parent only copies
// the pixels in. A costly page is drawn less often, and after a very slow
// picture the card keeps it until the card appears again.

const { drawPicture } = ChromeUtils.importESModule(new URL("AgentSidebarPictureParent.sys.mjs", import.meta.url).href);
// After a picture that took longer than LIVE_SLOW_MS to come (timed here, so
// the page's process can't say it was quick), the next waits 40 times as long
// (at most LIVE_MAX_MS); past LIVE_STOP_MS the card keeps the picture it has.
const LIVE_SLOW_MS = 50;
const LIVE_STOP_MS = 1000;
const LIVE_MAX_MS = 30000;

let liveTimer = null;
let liveSeen = false; // some of the card is on screen (liveObserver)
let liveDrawing = false;
let liveAgain = false; // the card's tab changed during a picture: one more
let liveTab = null; // the tab the card's picture is of; null: draw one once it can be seen
let liveEvery = LIVE_EVERY_MS;
let liveKept = false; // a picture was too slow to paint again: the card keeps it
// The task whose page the card's picture is of; null: the card is blank. The
// card keeps a picture only for its own task: drawPicture paints a page only
// while the agent has it, so a finished task's card would keep the last
// task's picture, another task's page.
let livePictureOf = null;

/**
 * A blank card, until a picture of the shown task's page comes. While the
 * agent isn't on the page, none comes, so the card shows only its foot
 * (data-pictured, panel.css).
 */
function clearLive() {
  const canvas = els.liveShot;
  canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
  livePictureOf = null;
  els.live.dataset.pictured = "false";
}

/**
 * The card is drawn only while the user can see it: some of it on screen
 * (the implicit root clips by the thread's scroll, the sidebar's frame and
 * the window), and the panel's document shown. A closed sidebar unloads the
 * panel, which stops it too.
 */
function liveVisible() {
  return liveSeen && !els.live.hidden && !document.hidden;
}

const liveObserver = new IntersectionObserver(entries => {
  liveSeen = entries.at(-1).isIntersecting;
  if (liveSeen) {
    liveTab = null; // it appears: one picture now
    renderLive();
  } else {
    stopLive();
  }
});
liveObserver.observe(els.live);

/** The host a tab's page is on, as the card names it. */
function hostOf(tab) {
  const uri = tab.linkedBrowser?.currentURI;
  let host = "";
  try {
    host = uri?.displayHost || "";
  } catch {}
  // Not the whole URL, whose query or fragment may hold a token.
  return host || pageAddress(uri?.spec ?? "") || tab.label || "";
}

/** The shown task's tab for the card, and whether the agent works on it; null without one. */
function liveState() {
  const rec = conv?.kind === "work" ? AgentService.zenRecord(conv) : null;
  const tab = rec ? AgentService.zenFrontTab(conv) : null;
  if (!tab) {
    return null;
  }
  const held = AgentService.isHeld(conv);
  return { rec, tab, held, live: !!conv.busy && !held && rec.ownership === "agent" };
}

/** The hand-off card's Resume agent, an accent pill, as its lines name it (labels.mjs). */
const HANDOFF_NAMES = { "Resume agent": "label-accent" };

/**
 * The agent's hand-off card, before the live card at the end of a Work chat
 * (the user's pick): from the task's state (AgentService.handOff), so it
 * stays while the task is the user's, whatever becomes of the agent's wait
 * call (a harness may end it early or move it to the background), and goes
 * at Resume agent or the task's end. Its title is zenius's words for what the
 * task waits for, as the strip says it; the agent's whole message follows as
 * its words (isolated, in the ask card's quote), then what Resume agent
 * clears. Show tab goes to the task's page; Resume agent gives it back. A
 * task another agent drives has it too, in its read-only view, where
 * zenius's Open shows it: that agent's whole message goes in as text, as a
 * Work chat's does, and zenius's last line follows what Resume agent
 * clears: that something waits for Resume agent, or to tell that agent
 * (ZeniusUI.afterResume), since zenius can't reach it. Above the buttons,
 * "This step shows a secret": the user's own mark of the step as one, as
 * on zenius's pill (ZeniusUI.secretToggle). When the agent marked it, it's
 * ticked at full strength with "set by the agent", and a click changes
 * nothing: a dimmed box would read as off. The user's own is dimmed while
 * Resume agent is under way. zenius's lines set the name of the card's
 * Resume agent like that button (HANDOFF_NAMES).
 */
function renderHandOff() {
  const off = conv?.kind === "work" && !conv.scope ? AgentService.handOff(conv) : null;
  els.handoff.hidden = !off;
  if (!off) {
    return;
  }
  els.handoffTitle.textContent = off.title;
  els.handoffWords.hidden = !off.message;
  els.handoffWords.textContent = off.message ? `\u2068${off.message}\u2069` : "";
  els.handoffClears.hidden = !off.clears;
  setLabelled(els.handoffClears, off.clears ?? "", HANDOFF_NAMES);
  els.handoffAfter.hidden = !off.after;
  setLabelled(els.handoffAfter, off.after ?? "", HANDOFF_NAMES);
  els.handoffSecret.hidden = !off.secret;
  els.handoffSecretBox.checked = !!off.secret?.checked;
  const agents = off.secret?.by === "agent";
  els.handoffSecret.toggleAttribute("signed", agents);
  els.handoffSecretSign.hidden = !agents;
  els.handoffSecretBox.disabled = !agents && (!off.secret || off.secret.fixed || els.handoffResume.disabled);
}

/**
 * The card at the end of a work chat: the page the agent is on (its zenius
 * task's front tab), with Watch (while this window watches the task, "⌃Tab
 * back to your tabs" in its place: ⌃Tab is the way back)
 * and Take over (while the agent has the page, unless zenius reports the
 * Take over refused). Hidden until the task has a tab. Its line and buttons
 * follow every change; its picture doesn't (see above).
 */
function renderLive() {
  renderHandOff();
  const state = liveState();
  els.live.hidden = !state;
  if (!state) {
    liveTab = null;
    stopLive();
    return;
  }
  const { rec, tab, held, live } = state;
  if (livePictureOf !== conv.uid) {
    clearLive();
  }
  const host = hostOf(tab);
  const watching = glue.watching === conv.uid;
  els.live.dataset.live = String(live);
  els.live.dataset.watching = String(watching);
  // A remote task's card says which of the user's agents sent it.
  const from = remoteSource(conv);
  els.liveSrc.hidden = !from;
  fillSource(els.liveSrc, from ?? "");
  els.liveText.textContent =
    held === "takeover" ? `You have control on ${host}` : held ? `Waiting for you on ${host}` : live ? `Live on ${host}` : host;
  // The page's title and address, neither its whole URL (pageTitle, pageAddress).
  const spec = tab.linkedBrowser?.currentURI?.spec ?? "";
  els.liveText.title = [pageTitle({ url: spec, title: tab.label }), pageAddress(spec)].filter(Boolean).join("\n");
  els.watch.hidden = watching;
  els.watchHint.hidden = !watching;
  // After a refusal, zenius's card on the page holds the user's choices, with
  // Try again only where it can work: pressed here, Take over would fail the
  // same way (the snapshot layer).
  els.takeOver.hidden = rec.ownership !== "agent" || AgentService.takeOverRefused(conv);
  if (!liveVisible()) {
    stopLive();
    return;
  }
  if (tab !== liveTab) {
    // The card appeared, or the task moved to another tab: one picture now,
    // and the pace starts over.
    liveTab = tab;
    liveEvery = LIVE_EVERY_MS;
    liveKept = false;
    els.live.dataset.every = String(liveEvery);
    drawLive(tab);
  }
  if (live && !liveKept) {
    scheduleLive();
  } else {
    stopLive();
  }
}

/** The next picture, liveEvery from now, while the card is seen and the agent works. */
function scheduleLive() {
  if (liveTimer) {
    return;
  }
  liveTimer = setTimeout(async () => {
    liveTimer = null;
    const state = liveVisible() ? liveState() : null;
    if (!state?.live || liveKept) {
      return;
    }
    if (state.tab !== liveTab) {
      renderLive();
      return;
    }
    await drawLive(state.tab);
    if (liveVisible() && liveState()?.live && !liveKept) {
      scheduleLive();
    }
  }, liveEvery);
}

function stopLive() {
  clearTimeout(liveTimer);
  liveTimer = null;
}

/**
 * One picture of the top of `tab`'s page, as wide as the card, painted in
 * the page's process; the panel copies its pixels in. The picture is for the
 * user's eyes only and never goes to the agent. drawPicture paints only an
 * agent's page of the chat's own task while the agent has it: otherwise, as
 * while the user holds the task, the card keeps its last picture of that task
 * (livePictureOf), or stays blank.
 */
async function drawLive(tab) {
  const canvas = els.liveShot;
  if (liveDrawing) {
    liveAgain = true;
    return;
  }
  if (!liveVisible() || !canvas.clientWidth) {
    return;
  }
  liveDrawing = true;
  const of = conv?.uid ?? null;
  try {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(canvas.clientWidth * dpr);
    const height = Math.round(canvas.clientHeight * dpr);
    // Timed here, the whole ask: the page's process can only make it longer,
    // and an ask it never answers (drawPicture gives up after 5 s) counts as
    // a very slow picture.
    const asked = performance.now();
    const picture = await drawPicture(conv, tab, { width, height });
    const ms = performance.now() - asked;
    if (tab !== liveTab || (conv?.uid ?? null) !== of) {
      return;
    }
    if (ms > LIVE_SLOW_MS) {
      liveEvery = Math.min(LIVE_MAX_MS, Math.max(liveEvery, Math.round(ms * 40)));
    }
    if (ms > LIVE_STOP_MS) {
      liveKept = true;
      stopLive();
    }
    // The wait for the next picture ("kept" after a very slow one): tests
    // check it.
    els.live.dataset.every = liveKept ? "kept" : String(liveEvery);
    if (!picture || !liveVisible()) {
      return;
    }
    // A copy in this document's own compartment, of exactly the picture's
    // bytes, so ImageData takes it whole.
    const copy = structuredClone(picture.pixels);
    const pixels = new Uint8ClampedArray(copy.buffer, copy.byteOffset, copy.byteLength);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    ctx.putImageData(new ImageData(pixels, picture.width, picture.height), 0, 0);
    livePictureOf = of;
    els.live.dataset.pictured = "true";
    // How many pictures the card has drawn: tests count them.
    els.live.dataset.drawn = String(Number(els.live.dataset.drawn ?? 0) + 1);
  } catch (e) {
    // A page between documents has nothing to draw; the next round does.
    if (Services.prefs.getBoolPref("uc.agent-sidebar.debug", false)) {
      console.debug("[agent-sidebar] no live picture:", e.message);
    }
  } finally {
    liveDrawing = false;
    if (liveAgain) {
      liveAgain = false;
      if (liveTab && liveTab !== tab) {
        drawLive(liveTab);
      }
    }
  }
}

els.watch.title = `Show the task's tabs here; ${CTRL_TAB} brings you back`;
els.watchHint.replaceChildren(Object.assign(document.createElement("kbd"), { textContent: CTRL_TAB }), " back to your tabs");
els.watch.addEventListener("click", () => {
  if (conv && glue.watching !== conv.uid) {
    glue.watch(conv.uid).then(shown => shown || renderLive());
  }
});

els.extStop.addEventListener("click", () => {
  if (conv?.external) {
    AgentService.stopExternal(conv);
  }
});

els.takeOver.addEventListener("click", () => {
  if (conv) {
    glue.takeOver(conv.uid).then(() => renderLive());
  }
});

els.handoffShow.addEventListener("click", () => {
  if (conv) {
    AgentService.showHandOffTab(conv, window.browsingContext.topChromeWindow).catch(e => console.error(e));
  }
});

els.handoffSecretBox.addEventListener("click", event => {
  const target = conv;
  // Only the user's own click or Space: the agent's input never reaches the
  // sidebar. The agent's own mark stays as it is (zenius refuses it too).
  if (!event.isTrusted || !target || els.handoffSecret.hasAttribute("signed")) {
    event.preventDefault();
    return;
  }
  AgentService.markSecret(target, els.handoffSecretBox.checked);
  // The card from zenius's state, a refusal's included.
  if (conv === target) {
    renderHandOff();
  }
});

els.handoffResume.addEventListener("click", () => {
  const target = conv;
  if (!target || els.handoffResume.disabled) {
    return;
  }
  // One press: the hand back reloads a page that holds a typed secret first.
  // The step's secret toggle stays as it is from here: the user's own
  // dimmed, the agent's as it was.
  els.handoffResume.disabled = true;
  els.handoffSecretBox.disabled = !els.handoffSecret.hasAttribute("signed");
  AgentService.handBack(target)
    .catch(e => console.error(e))
    .finally(() => {
      els.handoffResume.disabled = false;
      if (conv === target) {
        renderLive();
      }
    });
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopLive();
  } else {
    liveTab = null; // it appears again: one picture now
    renderLive();
  }
});

// --- Wiring to the window -----------------------------------------------------

const api = {
  /** Show a conversation: the selected tab's, or a task's. */
  show(next) {
    if (conv === next) {
      renderBinding();
      return;
    }
    stopEditing();
    saveDraft();
    closePicker({ focus: false });
    closeAnswerMenu({ focus: false });
    unsubscribe?.();
    conv = next;
    // A chat shown starts at its end (renderAll), following nothing.
    following = null;
    scrolledUp = false;
    unsubscribe = conv.subscribe(onChange);
    els.input.value = conv.draft?.text ?? "";
    autoGrow();
    renderAll();
  },
  /** Show the conversation with the selection ready, and the cursor in the box. */
  compose(next, { selection }) {
    this.show(next);
    if (selection) {
      AgentService.setDraft(conv, { ...conv.draft, text: els.input.value, selection });
      renderChip();
    }
    // From ⌘⇧A or the '>' row the address bar may be open: it closes first.
    glue.releaseAddressBar?.();
    els.input.focus();
  },
  /** The selected tab changed or went to another page: the Page header follows. */
  pageChanged() {
    if (conv?.kind !== "work") {
      scheduleBinding();
    }
    // Whether a send gives the task back follows this window's tab and site.
    renderHandBack();
  },
  /** The directory opened or closed (its button shows it). */
  directoryChanged(open) {
    els.dir.classList.toggle("on", open);
    els.dir.setAttribute("aria-expanded", String(open));
  },
  /** Put the cursor in the question box (an open address bar closes first). */
  focus() {
    glue.releaseAddressBar?.();
    els.input.focus();
  },
  /** Chat's directory's '+ New chat': the tab's chat starts over, as the menu's New does. */
  newChat() {
    glue.releaseAddressBar?.();
    startChatOver();
  },
  /** The window started or stopped watching a task (the live card's Watch says Back). */
  watchChanged() {
    renderLive();
  },
  /** A remote task just started (the glue's arrival): its card, with Watch and Stop, for `ms`. */
  arrive(text, actions, ms) {
    showArrival(text, actions, ms);
  },
};

const unsubscribeTasks = AgentService.subscribeTasks(() => scheduleBinding(), scope);
// The agents changed (AgentService.setAgents): a CLI installed or removed
// since, or no agent at all.
const unsubscribeAgents = AgentService.subscribeAgents(() => {
  harnesses = AgentService.harnessList(scope);
  renderOptions();
  renderNoAgent();
  // The box's placeholder names why the chat's agent can't run (placeholders).
  renderStatus();
});
// A self-check window's panel is synthetic: the user's problem reports never show there.
const unmountFeedback = scope ? null : mountFeedback({ el: $("feedback"), service: AgentService, openLink: url => glue.openLink(url) });

window.addEventListener("unload", () => {
  unmountFeedback?.();
  stopLive();
  liveObserver.disconnect();
  saveDraft();
  unsubscribe?.();
  // Reads this panel won't end: their files say so, in the sidebars that
  // show them (not this one, which is going), and a send waits on none.
  for (const item of reading) {
    AgentService.fileFailed(item);
  }
  reading.clear();
  unsubscribeTasks();
  unsubscribeAgents();
  glue?.detachPanel(api);
});

AgentService.harnesses(scope)
  .then(list => {
    harnesses = list;
    renderOptions();
    renderNoAgent();
  })
  .catch(e => {
    // No agent: the empty chat says what to install.
    renderNoAgent();
    console.error("[agent-sidebar]", e);
  });

glue?.attachPanel(api);
