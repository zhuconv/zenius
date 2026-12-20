// Attachments a Work task's script uploads (the input layer; issue #13's C;
// docs/SPI.md, "Attachment uploads"; PROTOCOL "Uploads"). A script names
// files the user attached to the questions of its own task in the agent
// sidebar, never a path:
//
//   page.setInputFiles {space, page, target, attachments: ["passport.jpg"], timeout?}
//   filechooser.setFiles {chooser, attachments: [...], timeout?}
//
// Nothing goes into the page until the user's click on the sidebar's card,
// which asks "Upload <file> to <site>?" in the task's chat
// (AgentService.askUpload). The agent can't press it: no zenius method
// answers a card, and the agents' socket reaches no chrome. One click allows
// one upload, into the one input or chooser the ask resolved, in the one
// document it was in.
//
// The call shows the card, then waits for the answer for at most `timeout`
// (30 s by default): the files' upload, a refusal (ZEN_UPLOAD_REFUSED with
// data.reason), or ZEN_UPLOAD_PENDING, after which the card stays open and
// uploads.wait waits on across calls. The bytes are the sidebar's
// (attached.sys.mjs): at the click they're copied into the tab's upload
// folder (filechooser.sys.mjs's copyUploadFiles) and set from there.
//
// What settles a card with nothing uploaded: the user's Don't upload, Stop,
// the task's end and Zen's quit (the sidebar's), and here the page's own
// end: its document goes (page_changed), its tab closes (closed), its
// chooser goes (chooser_gone). The click checks the page again in any case,
// and refuses a document where the agent's own code ran (page_code): the
// card names the page that gets the files, and code of the agent's in it
// could send them anywhere.

import { ZenError } from "chrome://userscripts/content/zenius/modules/errors.sys.mjs";
import { agentCodeTop } from "chrome://userscripts/content/zenius/observe/agentcode.sys.mjs";
import { cancelChooser, checkChooserFiles, chooserInfo, copyUploadFiles, holdForCard, leafName, setChooserFiles, typeForName, watchChooser } from "chrome://userscripts/content/zenius/input/filechooser.sys.mjs";
import { noteUploadStep } from "chrome://userscripts/content/zenius/input/steps.sys.mjs";
import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const SIDEBAR = "chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs";
/** How long a call waits for the user's answer before ZEN_UPLOAD_PENDING, unless it says. */
export const ASK_WAIT_MS = 30000;
/** The most a call or uploads.wait waits: a script's own limit. */
export const WAIT_MAX_MS = 600000;
/** The most attachments one call names. */
const MAX_NAMES = 20;
/** How long the click waits for the page to take the files. */
const SET_TIMEOUT_MS = 10000;
/** Settled asks kept for uploads.wait, per task: the latest one. */
const latest = new Map();
/** Every ask still known, by id: open ones, and each task's latest. */
const byId = new Map();
let nextUpload = 1;

/** Reasons a card settles with nothing uploaded, as ZEN_UPLOAD_REFUSED's data.reason gives them. */
const MESSAGES = {
  declined: "the user said Don't upload, so nothing was uploaded. Go on without it, or ask the user; don't ask to upload it again unless they say so",
  stopped: "the user stopped the task before they answered, so nothing was uploaded",
  ended: "the task ended before the user answered, so nothing was uploaded",
  quit: "Zen quit before the user answered, so nothing was uploaded",
  page_changed: "the page changed before the user's answer took effect (it navigated, reloaded, or the file input changed), so nothing was uploaded. Read the page again and ask again",
  closed: "the tab closed before the user answered, so nothing was uploaded",
  chooser_gone: "the page's file chooser closed before the user answered, so nothing was uploaded. Open it again and ask again",
  page_code:
    "your own code ran in this page (page.evaluate, page.waitForFunction, or code of yours the page runs), so zenius won't upload an attachment into it: the page could send the file anywhere. Reload the page, then upload before you run any code there",
  failed: "the upload failed",
};

const invalid = message => new ZenError("ZEN_INVALID_ARGUMENT", message);

/** The names a call gives, checked: 1 to MAX_NAMES different non-empty strings. */
export function attachmentNames(value, method) {
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || !list.length) {
    throw invalid(`${method}: attachments must be an attachment's name or a list of names`);
  }
  if (list.length > MAX_NAMES) {
    throw invalid(`${method}: at most ${MAX_NAMES} attachments in one upload`);
  }
  for (const name of list) {
    if (typeof name !== "string" || !name || name.length > 255) {
      throw invalid(`${method}: each attachment is named by a string of 1 to 255 characters, as the task's question names it`);
    }
  }
  if (new Set(list).size !== list.length) {
    throw invalid(`${method}: an attachment is named twice`);
  }
  return [...list];
}

/** A call's wait in ms: `timeout`, else ASK_WAIT_MS, at most WAIT_MAX_MS. */
export function waitOf(value, method, fallback = ASK_WAIT_MS) {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== "number" || !(value >= 0)) {
    throw invalid(`${method}: timeout must be a number of ms`);
  }
  return Math.min(value, WAIT_MAX_MS);
}

/** The sidebar's AgentService, once a window has started the sidebar; null without it. */
function sidebarService() {
  try {
    const A = ChromeUtils.importESModule(SIDEBAR).AgentService;
    return A?.base ? A : null;
  } catch {
    return null;
  }
}

/** The agent sidebar's error (AgentService's zenError) as zenius's. */
function asZenError(e) {
  return e?.zenCode ? new ZenError(e.zenCode, e.message, e.zenData) : e;
}

/**
 * The Work chat whose task is `rec`: the sidebar's, never an external
 * task's view, a remote task's or a self-check's. Throws
 * ZEN_ATTACHMENT_NOT_FOUND without one: only a Work task has attachments.
 */
function workChatOf(rec, names) {
  const A = sidebarService();
  const conv = A?.chatOfSpace(rec.id) ?? null;
  if (!A || !conv || conv.kind !== "work" || conv.external || conv.remote || conv.scope) {
    throw new ZenError(
      "ZEN_ATTACHMENT_NOT_FOUND",
      `no attachment named ${JSON.stringify(names[0])}: only a task of the agent sidebar's Work has attachments, the files the user attached to its questions; this task isn't one. Other files go through the working folder`,
      { name: names[0], attachments: [] }
    );
  }
  return { A, conv };
}

/**
 * A document's host as the card names it: the address bar's form of an
 * http(s) principal's host (an IDN in Unicode only where Firefox finds it
 * safe), with a port that isn't the scheme's own, and "http://" before an
 * http one, so it can't pass for the https site. Null for anything else.
 */
export function hostOf(principal) {
  try {
    if (!principal?.isContentPrincipal || !(principal.schemeIs("http") || principal.schemeIs("https"))) {
      return null;
    }
    const uri = principal.URI;
    let host = uri.displayHost || uri.host;
    if (!host) {
      return null;
    }
    if (host.includes(":")) {
      host = `[${host}]`;
    }
    const port = uri.port > 0 ? `:${uri.port}` : "";
    return uri.scheme === "https" ? `${host}${port}` : `http://${host}${port}`;
  } catch {
    return null;
  }
}

/** Do two principals belong to one site (scheme and registrable domain)? */
function sameSite(a, b) {
  try {
    return !!a && !!b && a.siteOriginNoSuffix === b.siteOriginNoSuffix;
  } catch {
    return false;
  }
}

/** Where the files go: the frame's host, and the tab's when the frame is another site's. */
function placeOf(bc) {
  const principal = bc?.currentWindowGlobal?.documentPrincipal;
  const host = hostOf(principal);
  if (!host) {
    throw invalid("attachments upload only into a website's page (http or https), and this document isn't one");
  }
  const top = bc.top?.currentWindowGlobal?.documentPrincipal;
  const frameOf = bc.top !== bc && !sameSite(principal, top) ? hostOf(top) || "another site" : null;
  return { host, frameOf };
}

/** The refusal of a page where the agent's code ran: answer 7 on issue #13. */
function pageCodeRefusal() {
  return new ZenError("ZEN_UPLOAD_REFUSED", `Not uploaded: ${MESSAGES.page_code}.`, { reason: "page_code" });
}

/**
 * Ask the user to upload attachments: the card, then the in-call wait.
 * `find(extra)` resolves an input (page.setInputFiles' element action, with
 * content's askFiles); a chooser's call has `chooser` instead.
 *
 * @param {object} ctx  the call's
 * @param {object} params
 * @param {{method: string, find?: (extra: object) => Promise<{value: object}>}} how
 */
export async function askUpload(ctx, params, { method, find = null }) {
  const names = attachmentNames(params.attachments, method);
  if (params.files !== undefined) {
    throw invalid(`${method}: send files or attachments, not both`);
  }
  const timeout = waitOf(params.timeout, method);
  // The task and its page.
  let rec;
  let browser;
  let label;
  if (find) {
    const rp = ctx.resolvePage(params);
    ({ browser } = rp);
    rec = rp.space;
    label = rp.page.label;
  } else {
    ({ browser } = chooserInfo(params.chooser));
    const page = ctx.pages.forBrowser(browser);
    if (!page) {
      throw new ZenError("ZEN_PAGE_NOT_FOUND", "this file chooser's tab is no longer one of the agent's pages", { chooser: String(params.chooser) });
    }
    await ctx.gate(page.spaceId);
    ctx.step = { space: page.spaceId, page: page.label };
    rec = ctx.spaces.get(page.spaceId);
    label = page.label;
  }
  const { A, conv } = workChatOf(rec, names);
  let files;
  try {
    files = A.uploadableFiles(conv, names);
  } catch (e) {
    throw asZenError(e);
  }
  const open = A.openUpload(conv);
  if (open) {
    const ask = [...byId.values()].find(a => a.message === open);
    throw new ZenError(
      "ZEN_UPLOAD_PENDING",
      "an upload card is already open in this task, waiting for the user: one card at a time. Call wait with upload: true for its answer",
      { upload: ask?.id ?? null }
    );
  }
  if (agentCodeTop(browser)) {
    throw pageCodeRefusal();
  }
  // The one target the card is for, resolved once.
  const token = `${Date.now()}-${Math.random()}`;
  let bc;
  let innerWindowId;
  let chooser = null;
  if (find) {
    const { value } = await find({ fn: "askFiles", askToken: token, count: names.length });
    bc = BrowsingContext.get(value?.bcId);
    innerWindowId = value?.innerWindowId ?? null;
    if (!bc || !innerWindowId || !shows({ browser, bc, innerWindowId })) {
      throw new ZenError("ZEN_PAGE_UNRESPONSIVE", "the page changed while zenius found its file input: ask again", { reason: "context_destroyed" });
    }
  } else {
    chooser = String(params.chooser);
    checkChooserFiles(chooser, names.length);
    ({ bc } = chooserInfo(chooser));
    innerWindowId = bc?.currentWindowGlobal?.innerWindowId ?? null;
  }
  const { host, frameOf } = placeOf(bc);
  const ask = {
    id: `u${nextUpload++}`,
    space: rec.id,
    page: label,
    names,
    files,
    host,
    frameOf,
    browser,
    bc,
    innerWindowId,
    token: find ? token : null,
    chooser,
    service: ctx.service,
    A,
    conv,
    message: null,
    result: null,
    reported: false,
    waiters: new Set(),
    unwatch: [],
  };
  ask.message = A.askUpload(conv, {
    files,
    host,
    frameOf,
    perform: () => perform(ask),
    onSettle: result => settled(ask, result),
  });
  byId.set(ask.id, ask);
  forgetOlder(ask);
  latest.set(rec.id, ask);
  watch(ask);
  // This call's own card is up: its step is ok while the card waits
  // (steps.sys.mjs's endCall), unlike a call refused for another open card.
  ctx.step = { ...ctx.step, card: true };
  // Waits here for the answer, at most `timeout`. A stop of the call leaves
  // the card open for the user and ends this call's wait (waitFor).
  const wait = waitFor(ask, timeout);
  const outcome = await ctx.unlessStopped(wait.promise, wait.cancel);
  if (!outcome) {
    throw new ZenError(
      "ZEN_UPLOAD_PENDING",
      `the user hasn't answered the upload card yet (${Math.round(timeout / 1000)} s): it stays open. End the script, then call wait with upload: true for the user's answer; at their click zenius puts the files in itself`,
      { upload: ask.id, timeoutMs: timeout }
    );
  }
  return report(ask);
}

/**
 * Does the tab still show the document the ask is for? A navigation may
 * keep the old document in the back-forward cache, its BrowsingContext
 * intact and its document current there, so the tab's top must be the
 * ask's too: a file set there would wait in a page the user can't see.
 */
function shows({ browser, bc, innerWindowId }) {
  try {
    return !bc.isDiscarded && bc.top.id === browser.browsingContext?.id && bc.currentWindowGlobal?.innerWindowId === innerWindowId;
  } catch {
    return false;
  }
}

/** The call's answer for a settled ask: the upload, or its refusal. */
function report(ask) {
  ask.reported = true;
  ask.A.uploadHeard(ask.message);
  const { result } = ask;
  if (result.answer === "upload" && !result.why) {
    return { upload: ask.id, uploaded: [...ask.names], host: ask.host };
  }
  const reason = result.answer === "skip" ? "declined" : result.why || "failed";
  const detail = reason === "failed" && result.detail ? `: ${result.detail}` : "";
  throw new ZenError("ZEN_UPLOAD_REFUSED", `Not uploaded: ${MESSAGES[reason] ?? MESSAGES.failed}${detail}.`, { reason, upload: ask.id });
}

/**
 * A call's wait for the answer: `promise` resolves to the ask once it
 * settles, or to null after `ms`. `cancel()` is for a stop of the call
 * (ctx.unlessStopped's cleanup): it ends the wait at once and leaves the
 * promise pending, so the stop's error is the call's. Without it a stopped
 * call's waiter stays until its timer, and settled() counts the waiters as
 * the agent having heard: the user's Upload would then go in and wake
 * nobody.
 */
function waitFor(ask, ms) {
  if (ask.result) {
    return { promise: Promise.resolve(ask), cancel() {} };
  }
  let cancel = () => {};
  const promise = new Promise(resolve => {
    const waiter = () => {
      clearTimeout(timer);
      ask.waiters.delete(waiter);
      resolve(ask);
    };
    const timer = setTimeout(() => {
      ask.waiters.delete(waiter);
      resolve(null);
    }, ms);
    ask.waiters.add(waiter);
    cancel = () => {
      clearTimeout(timer);
      ask.waiters.delete(waiter);
    };
  });
  return { promise, cancel };
}

/**
 * The card settled (AgentService's onSettle): the calls that wait hear it.
 * Returns whether one did, so the sidebar knows the agent heard.
 */
function settled(ask, result) {
  ask.result = result;
  for (const off of ask.unwatch.splice(0)) {
    off();
  }
  const uploaded = result.answer === "upload" && !result.why;
  if (ask.token && !uploaded) {
    ask.service
      .content(ask.bc, "actions#forgetAskedFiles", { token: ask.token }, { timeout: SET_TIMEOUT_MS })
      .catch(() => {});
  }
  if (ask.chooser && !uploaded) {
    // Nothing goes in: the page hears cancel, as from the user's own
    // Cancel, rather than keep a chooser nobody will answer.
    cancelChooser(ask.chooser, "when its upload card settled with nothing uploaded");
  }
  const heard = ask.waiters.size > 0;
  for (const waiter of [...ask.waiters]) {
    waiter();
  }
  if (heard) {
    ask.reported = true;
  }
  return heard;
}

/** Each task keeps its latest ask, and open ones stay: older settled ones go. */
function forgetOlder(ask) {
  for (const [id, other] of byId) {
    if (other !== ask && other.space === ask.space && other.result) {
      byId.delete(id);
    }
  }
  if (byId.size > 200) {
    for (const [id, other] of byId) {
      if (other.result && latest.get(other.space) !== other) {
        byId.delete(id);
      }
    }
  }
}

/**
 * The page's own ends settle the card with nothing uploaded: its document
 * goes, its tab closes, its chooser goes.
 */
function watch(ask) {
  const settle = why => {
    if (!ask.result) {
      ask.A.settleUpload(ask.conv, ask.message, why);
    }
  };
  // The tab shows another document there: a navigation of the frame, or of
  // the tab's top, whose new document may come in a new BrowsingContext
  // while the old one waits in the back-forward cache; or the old
  // document's end. A closing tab's documents go after its close: "closed"
  // comes first.
  const browserId = ask.bc.browserId;
  const onDocument = {
    observe(subject, topic) {
      let changed = false;
      try {
        if (topic === "window-global-destroyed") {
          changed = subject.innerWindowId === ask.innerWindowId;
        } else {
          const bc = subject.browsingContext;
          changed = bc.browserId === browserId && (bc.id === ask.bc.id || !bc.parent) && subject.innerWindowId !== ask.innerWindowId;
        }
      } catch {}
      if (changed) {
        Services.tm.dispatchToMainThread(() => settle("page_changed"));
      }
    },
  };
  for (const topic of ["window-global-created", "window-global-destroyed"]) {
    Services.obs.addObserver(onDocument, topic);
    ask.unwatch.push(() => Services.obs.removeObserver(onDocument, topic));
  }
  const off = ask.service.addEventListener?.((event, params) => {
    if (event === "pageClosed" && params?.space === ask.space && params?.page === ask.page) {
      settle("closed");
    } else if (event === "pageMoved" && params?.space === ask.space) {
      // A page that left the task: the click checks it, and finds it gone.
      if (!ask.service.pages.forBrowser(ask.browser) || ask.service.pages.forBrowser(ask.browser).spaceId !== ask.space) {
        settle("page_changed");
      }
    }
  });
  if (off) {
    ask.unwatch.push(off);
  }
  if (ask.chooser) {
    ask.unwatch.push(watchChooser(ask.chooser, () => settle("chooser_gone")));
    // The card holds the chooser: the script that asked may end, as the
    // agent waits across calls, and the user's click still answers it.
    ask.unwatch.push(holdForCard(ask.chooser));
  }
}

/** A refusal of the click's, as the card says it: Error with `why`. */
function cannot(why, message = MESSAGES[why]) {
  return Object.assign(new Error(message), { why });
}

/**
 * The user's Upload: the files go into the input or the chooser the ask
 * resolved, if it's still there as it was. Its own step joins the task's
 * ring, ok or failed. Throws a reason for the card on any mismatch.
 */
async function perform(ask) {
  let outcome = "ok";
  try {
    await putIn(ask);
  } catch (e) {
    outcome = e?.why ?? "failed";
    throw e;
  } finally {
    noteUploadStep(ask.space, { count: ask.names.length, host: ask.host, outcome, page: ask.page });
  }
}

async function putIn(ask) {
  const { service, browser, bc } = ask;
  const page = service.pages.forBrowser(browser);
  if (!page || page.spaceId !== ask.space) {
    throw cannot("page_changed");
  }
  if (!shows(ask)) {
    throw cannot("page_changed");
  }
  if (agentCodeTop(browser)) {
    throw cannot("page_code");
  }
  if (ask.chooser) {
    try {
      checkChooserFiles(ask.chooser, ask.names.length);
    } catch {
      throw cannot("chooser_gone");
    }
  }
  for (const file of ask.files) {
    if (!ask.A.keptFileExists?.(file.kept)) {
      // In the card's own words, which it shows as they are (the sidebar is
      // there: its card made this click).
      throw cannot("failed", ChromeUtils.importESModule(SIDEBAR).UPLOAD_FAILED.gone);
    }
  }
  // Each under the user's own name: the task's name for a second
  // photo.jpg (photo (2).jpg) only tells the agent's files apart.
  const onDisk = await copyUploadFiles(
    browser,
    ask.files.map(file => ({ path: file.path, name: file.name, lastModified: file.lastModified }))
  );
  const domFiles = await Promise.all(
    onDisk.map((nsFile, i) => {
      const file = ask.files[i];
      const name = leafName(file.name);
      return File.createFromNsIFile(nsFile, { name, type: file.type || typeForName(name), lastModified: file.lastModified });
    })
  );
  // Checked again after the copy: the page may have gone meanwhile, or the
  // agent's code run there.
  if (!shows(ask)) {
    throw cannot("page_changed");
  }
  if (agentCodeTop(browser)) {
    throw cannot("page_code");
  }
  if (ask.chooser) {
    let chooser;
    try {
      chooser = chooserInfo(ask.chooser);
    } catch {
      throw cannot("chooser_gone");
    }
    // Armed first: the files reach the page after the parent prepares them.
    const delivered = service.content(chooser.bc, "actions#awaitFileInput", { expectFiles: true }, { timeout: SET_TIMEOUT_MS });
    delivered.catch(() => {});
    setChooserFiles(ask.chooser, domFiles, onDisk);
    await delivered.catch(() => {});
    return;
  }
  try {
    await service.content(bc, "actions#setAskedFiles", { token: ask.token, files: domFiles }, { timeout: SET_TIMEOUT_MS });
  } catch (e) {
    if (e?.data?.reason === "page_changed" || e?.data?.reason === "no_window_global") {
      throw cannot("page_changed");
    }
    throw cannot("failed", e?.message ?? String(e));
  }
}

/**
 * uploads.wait: the answer to the task's upload card. An open card is
 * waited on for at most `timeout`; a settled one not yet reported gives its
 * answer at once. `upload` names a card (ZEN_UPLOAD_PENDING's data.upload).
 *
 * @returns {Promise<{upload: string|null, state: "open"|"settled"|"none", outcome?: string, files?: string[], host?: string}>}
 */
export async function waitForUpload(ctx, rec, { upload = null, timeout }) {
  const ask = upload ? byId.get(upload) : latest.get(rec.id);
  if (!ask || ask.space !== rec.id || (!upload && ask.result && ask.reported)) {
    return { upload: null, state: "none" };
  }
  const wait = waitFor(ask, timeout);
  const outcome = await ctx.unlessStopped(wait.promise, wait.cancel);
  if (!outcome) {
    return { upload: ask.id, state: "open", files: [...ask.names], host: ask.host };
  }
  ask.reported = true;
  ask.A.uploadHeard(ask.message);
  const { result } = ask;
  const done = result.answer === "upload" && !result.why;
  return {
    upload: ask.id,
    state: "settled",
    outcome: done ? "uploaded" : result.answer === "skip" ? "declined" : result.why || "failed",
    files: [...ask.names],
    host: ask.host,
    ...(ask.frameOf ? { frameOf: ask.frameOf } : {}),
    ...(result.detail ? { detail: result.detail } : {}),
  };
}

/** For tests: the asks known now, and how many calls wait on each. */
export function uploadAsks() {
  return [...byId.values()].map(a => ({
    id: a.id,
    space: a.space,
    names: [...a.names],
    host: a.host,
    frameOf: a.frameOf,
    settled: !!a.result,
    reported: a.reported,
    waiting: a.waiters.size,
  }));
}
