/* Agent Sidebar, parent side. agent-sidebar.uc.js holds the panel's logic;
 * this module reads a tab's page through the content side
 * (AgentSidebarChild.sys.mjs), with the large frames on it (readPage). */

import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const ACTOR = "AgentSidebar";
// How long the frames on a page may take, all of them together, once the
// page itself is read, within the read's own bound: a frame that is slow
// (a player, a bot check) goes without its text rather than holding the
// question up.
const FRAMES_MS = 2000;
// How deep frames in frames are read, and how many frames a read takes in
// all: a page names at most four of its own (the child's MAX_FRAMES).
const FRAME_DEPTH = 3;
const MAX_FRAMES_READ = 8;
// The links a read returns, at most: the child's MAX_LINKS.
const MAX_LINKS = 200;

export class AgentSidebarParent extends JSWindowActorParent {}

/** What `promise` gives, or `late` once `ms` have passed. */
function within(promise, ms, late = null) {
  let timer;
  return Promise.race([promise, new Promise(resolve => (timer = setTimeout(() => resolve(late), Math.max(0, ms))))]).finally(() =>
    clearTimeout(timer)
  );
}

/** The content side's read of the document in `context` (GetPageText). */
function query(context, data) {
  return context.currentWindowGlobal.getActor(ACTOR).sendQuery("GetPageText", data);
}

/**
 * The page in a tab, as Chat sends it (AgentService.readPage): the content
 * side's read of it (GetPageText), with the text of each large frame the user
 * can see on it (the child's #frameToRead) in that frame's place, and the
 * frames' links after the page's. Frames in those frames are read the same
 * way. {timedOut: true} when the page's own read takes longer than `ms`; a
 * frame whose read doesn't end in time is left out.
 *
 * @param {BrowsingContext} top  the tab's
 * @param {{maxChars: number, kind: "html"|"pdf", file?: object|null, ms: number}} options
 *   as the child's GetPageText takes them, and the read's bound
 */
export async function readPage(top, { maxChars, kind, file = null, ms }) {
  const start = Date.now();
  const info = await within(query(top, { maxChars, kind, file }), ms, { timedOut: true });
  if (info?.kind !== "html" || !Array.isArray(info.frames)) {
    return info;
  }
  const end = Math.min(start + ms, Date.now() + FRAMES_MS);
  const read = await withFrames(top, info, { maxChars, end, left: { frames: MAX_FRAMES_READ }, depth: 1 });
  return {
    kind: "html",
    text: read.text.slice(0, maxChars),
    truncated: read.truncated || read.text.length > maxChars,
    links: read.links,
  };
}

/**
 * A document's read (`info`, from `context`) with its frames' text in their
 * places, and their links after its own. The content process names the
 * frames, and could name any browsing context: only the frames of this
 * document are read, so another tab's page can't pass for one of them.
 */
async function withFrames(context, info, options) {
  const text = typeof info.text === "string" ? info.text : "";
  const frames = [];
  let last = 0;
  for (const frame of Array.isArray(info.frames) ? info.frames : []) {
    if (options.left.frames <= 0) {
      break;
    }
    const at = frame?.at;
    const child = Number.isSafeInteger(frame?.id) ? BrowsingContext.get(frame.id) : null;
    if (!Number.isInteger(at) || at < last || at > text.length || !child || child.parent?.id !== context.id) {
      continue;
    }
    options.left.frames--;
    frames.push({ child, at });
    last = at;
  }
  const reads = await Promise.all(frames.map(({ child }) => readFrame(child, options)));
  // The text between the frames, and each frame's, each from a line of its own.
  const parts = [];
  let from = 0;
  frames.forEach(({ at }, i) => {
    parts.push(text.slice(from, at), reads[i]?.text ?? "");
    from = at;
  });
  parts.push(text.slice(from));
  const links = [];
  const known = new Set();
  for (const link of [info.links, ...reads.map(r => r?.links)].flatMap(list => (Array.isArray(list) ? list : []))) {
    if (links.length >= MAX_LINKS) {
      break;
    }
    if (typeof link?.url === "string" && !known.has(link.url)) {
      known.add(link.url);
      links.push(link);
    }
  }
  return {
    text: parts
      .map(part => String(part).trim())
      .filter(Boolean)
      .join("\n"),
    truncated: !!info.truncated || reads.some(r => r?.truncated),
    links,
  };
}

/**
 * A frame's read, with its own frames' text, or null when it fails or doesn't
 * end in time. A frame that shows a PDF in Firefox's viewer goes as a PDF tab
 * does, its pages' text: as HTML, the viewer's text layer is transparent over
 * the pages it draws, so the PDF's text would go as hidden. The parent can't
 * see a frame's type, so it asks each frame for a PDF, and the content side
 * reads one only from an application/pdf document. A scan has no text.
 */
async function readFrame(child, options) {
  try {
    const read = await within(query(child, { maxChars: options.maxChars, kind: "pdf" }), options.end - Date.now());
    if (read?.kind === "pdf") {
      return read.hasText ? { text: String(read.text ?? ""), truncated: !!read.truncated, links: [] } : null;
    }
    if (read?.kind !== "html") {
      return null;
    }
    if (options.depth >= FRAME_DEPTH || !Array.isArray(read.frames)) {
      return read;
    }
    return await withFrames(child, read, { ...options, depth: options.depth + 1 });
  } catch {
    return null;
  }
}
