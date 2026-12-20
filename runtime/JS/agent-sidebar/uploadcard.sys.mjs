// The upload card's words (docs/agent-sidebar.md, "Attachments a Work
// script uploads"): every string the card shows, and the header's, the
// directory's and the phone's line for it, in one place, so that a word the
// user vetoes changes here alone. AgentService keeps the card (askUpload),
// the panel draws it (panel.js's fillUpload) and zenius's hub sends it to the
// phone as a permission (hub.sys.mjs's hubMessage).
//
// A template's {name}, {count}, {host}, {tabHost} and {why} are filled in by
// textParts, which keeps each value apart, so the panel can put a file's
// name or a site in an isolate of its own: a name with bidi marks or a long
// one can't move the card's own words around.

export const UPLOAD_TEXT = Object.freeze({
  // The card's question, its title.
  titleOne: "Upload {name} to {host}?",
  titleMany: "Upload {count} files to {host}?",
  // The task's Needs you line (the directory's row and its tooltip, the
  // header's tooltip) and the phone's permission title (uploadLine). The
  // host comes first: the directory's row shows only the line's first 30 or
  // so characters, and the app cuts its title too, so a cut at the end takes
  // the name, never the site the files go to.
  lineOne: "Upload to {host}: {name}",
  lineMany: "Upload to {host}: {count} files",
  // Under the title, when the page that gets the files is a frame of
  // another site than the tab's.
  frame: "In a frame on {tabHost}",
  // The buttons. The phone's permission has the same two options.
  upload: "Upload",
  skip: "Don't upload",
  // After Upload, while zenius puts the files in.
  uploading: "Uploading…",
  // Once it's settled, in place of the buttons.
  uploaded: "Uploaded to {host}.",
  declined: "Not uploaded: you said Don't upload.",
  stopped: "Not uploaded: the task was stopped.",
  ended: "Not uploaded: the task ended.",
  quit: "Not uploaded: Zen quit before you answered.",
  page_changed: "Not uploaded: the page changed before you answered.",
  closed: "Not uploaded: the tab closed before you answered.",
  chooser_gone: "Not uploaded: the page's file chooser closed before you answered.",
  page_code: "Not uploaded: the agent ran its own code in the page before you answered.",
  failed: "Couldn't upload: {why}.",
});

/**
 * Why an upload failed, in the card's own words: the card and the phone say
 * these as they are, and any other failure as `other`. The runtime's own
 * error text goes to the agent (uploadedNote, the call's error), not into
 * the user's card.
 */
export const UPLOAD_FAILED = Object.freeze({
  gone: "zenius no longer has the attached file",
  quit: "Zen quit while it uploaded",
  other: "zenius couldn't put the files in",
});

/** The button names the card's own words name, each as its button is set (labels.mjs's setLabelled). */
export const UPLOAD_NAMES = Object.freeze({ [UPLOAD_TEXT.upload]: "label-accent", [UPLOAD_TEXT.skip]: "label-ink" });

/**
 * The card as the phone's permission row offers it (zenius's hub: hubMessage,
 * answered by hub.permission): Upload and Don't upload, by these ids.
 */
export const UPLOAD_OPTIONS = Object.freeze([
  Object.freeze({ id: "upload", name: UPLOAD_TEXT.upload, kind: "allow_once" }),
  Object.freeze({ id: "skip", name: UPLOAD_TEXT.skip, kind: "reject_once" }),
]);

/** Why a card settled with nothing uploaded, as the core and the card name it: each has its line above. */
export const UPLOAD_REASONS = Object.freeze(["declined", "stopped", "ended", "quit", "page_changed", "closed", "chooser_gone", "page_code", "failed"]);

/**
 * A template's parts: its own words as strings, and each {key} as
 * {key, value}, from `values`.
 *
 * @param {string} template
 * @param {Record<string, string|number>} [values]
 * @returns {Array<string|{key: string, value: string}>}
 */
export function textParts(template, values = {}) {
  const parts = [];
  let at = 0;
  for (const match of template.matchAll(/\{(\w+)\}/g)) {
    if (match.index > at) {
      parts.push(template.slice(at, match.index));
    }
    parts.push({ key: match[1], value: String(values[match[1]] ?? "") });
    at = match.index + match[0].length;
  }
  if (at < template.length) {
    parts.push(template.slice(at));
  }
  return parts;
}

/** A template as one string. */
export function textOf(template, values = {}) {
  return textParts(template, values)
    .map(part => (typeof part === "string" ? part : part.value))
    .join("");
}

/** The title's template and values for a card: one file by its name, several by their count. */
export function titleOf(card) {
  const files = card?.files ?? [];
  return files.length === 1
    ? { template: UPLOAD_TEXT.titleOne, values: { name: files[0].name, host: card.host } }
    : { template: UPLOAD_TEXT.titleMany, values: { count: files.length, host: card.host } };
}

/** A value in an isolate of its own (FSI, PDI), so its own script can't move the words around it. */
const isolate = value => `\u2068${value}\u2069`;

/**
 * The card as one line, host first: "Upload to visa.example: passport.jpg",
 * "Upload to upload.example: 2 files". It's the task's Needs you line and
 * the phone's title. The host and the name are each in an isolate, as the
 * card's values are in its title; `clean` takes a value's own bidi controls
 * away first (AgentService's oneLine, with no cut of its own), so none can
 * end its isolate early. With `max`, a line over it cuts the name to fit,
 * ending in "…", never the host.
 *
 * @param {object} card
 * @param {{max?: number, clean?: (value: string) => string}} [options]
 * @returns {string}
 */
export function uploadLine(card, { max = Infinity, clean = value => value } = {}) {
  const files = card?.files ?? [];
  const host = isolate(clean(String(card?.host ?? "")));
  if (files.length !== 1) {
    return textOf(UPLOAD_TEXT.lineMany, { host, count: files.length });
  }
  const name = Array.from(clean(String(files[0].name ?? "")));
  const line = textOf(UPLOAD_TEXT.lineOne, { host, name: isolate(name.join("")) });
  const over = Array.from(line).length - max;
  if (over <= 0) {
    return line;
  }
  // The name gives up what the line is over, and one more for the "…".
  return textOf(UPLOAD_TEXT.lineOne, { host, name: isolate(`${name.slice(0, Math.max(0, name.length - over - 1)).join("")}…`) });
}

/**
 * What the card says in place of its buttons, as a template and its values:
 * none while it's open, "Uploading…" after Upload, else how it settled. A
 * failure says why in the card's own words (UPLOAD_FAILED); with `agent`,
 * in the runtime's own text, for the agent's note.
 *
 * @param {{answer: string|null, state?: string, why?: string|null, detail?: string, host: string}} card
 * @param {{agent?: boolean}} [options]
 * @returns {{template: string, values: object}|null}
 */
export function resultOf(card, { agent = false } = {}) {
  if (card?.state === "uploading") {
    return { template: UPLOAD_TEXT.uploading, values: {} };
  }
  if (!card || card.answer === null || card.answer === undefined) {
    return null;
  }
  if (card.answer === "upload" && !card.why) {
    return { template: UPLOAD_TEXT.uploaded, values: { host: card.host } };
  }
  if (card.answer === "skip") {
    return { template: UPLOAD_TEXT.declined, values: {} };
  }
  if (card.why === "failed") {
    const own = Object.values(UPLOAD_FAILED).includes(card.detail);
    return { template: UPLOAD_TEXT.failed, values: { why: (agent || own) && card.detail ? card.detail : UPLOAD_FAILED.other } };
  }
  return { template: UPLOAD_TEXT[card.why] ?? UPLOAD_TEXT.ended, values: {} };
}

/** The card's settled line as one string, or "" while it's open; `agent` as resultOf's. */
export function uploadResult(card, { agent = false } = {}) {
  const result = resultOf(card, { agent });
  return result ? textOf(result.template, result.values) : "";
}

/** A size as the attachment chips write it (attachments.mjs's size()): "34 KB", "1.2 MB". */
export function sizeText(bytes) {
  const n = Number(bytes) || 0;
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
