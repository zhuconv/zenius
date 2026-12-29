// Where an answer names a chat that its agent looked up, for the panel to make
// the name a link to that chat (panel.js, linkChats). The answer is the agent's
// own words, and many a chat's name is everyday speech too ("a three-day Kyoto
// trip"). So a name counts only where it stands whole in a place an agent marks
// for one: in quote marks, alone in bold or in inline code, or in a table's
// cell. In a code block or a web link it never does.

/** The quote marks a name may stand in, each with the one that ends it. */
const QUOTES = new Map([
  ['"', '"'],
  ["\u201c", "\u201d"],
  ["\u300c", "\u300d"],
  ["\u300a", "\u300b"],
]);

/** Punctuation that stands right after a word, and brackets right before one. */
const AFTER = /[,.;:!?)\]}\u2026\u3001\u3002\uff01\uff09\uff0c\uff1a\uff1b\uff1f]/;
const BEFORE = /[([{\uff08]/;

/** What a table's cell may have after the name: one part in brackets, as in `Kyoto trip (Work, archived)`. */
const IN_BRACKETS = /^\s*(?:\([^()]*\)|\uff08[^\uff08\uff09]*\uff09)$/;

/** The elements that begin a new line of text. */
const BLOCKS = new Set(
  (
    "address article aside blockquote br caption center dd details dir div dl dt fieldset figcaption figure footer " +
    "h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul"
  ).split(" ")
);

/** The text nodes in `root` by line: no list has a block's edge or a line break in it. A code block's aren't there. */
function linesOf(root) {
  const lines = [[]];
  const read = node => {
    for (const child of node.childNodes) {
      if (child.nodeType === child.TEXT_NODE) {
        lines.at(-1).push(child);
        continue;
      }
      const block = BLOCKS.has(child.localName);
      if (block) {
        lines.push([]);
      }
      if (child.localName !== "pre") {
        read(child);
      }
      if (block) {
        lines.push([]);
      }
    }
  };
  read(root);
  return lines;
}

const textOf = nodes => nodes.map(node => node.data).join("");

/** Character `at` of textOf(nodes): its node, and its place there. */
function pointIn(nodes, at) {
  for (const node of nodes) {
    if (at < node.length) {
      return { node, at };
    }
    at -= node.length;
  }
  return null;
}

/**
 * A range around characters `from` to `to` of textOf(nodes), its ends taken out
 * of the elements they stand at the edge of until both are in the same one.
 * Null where they can't be.
 */
function rangeIn(nodes, from, to) {
  const [first, last] = [pointIn(nodes, from), pointIn(nodes, to)];
  let [start, end] = [first.node, last.node];
  while (start.parentNode !== end.parentNode) {
    if (end.parentNode.contains(start)) {
      if (start.previousSibling || (start === first.node && first.at)) {
        return null;
      }
      start = start.parentNode;
    } else {
      if (end.nextSibling || (end === last.node && last.at + 1 < end.length)) {
        return null;
      }
      end = end.parentNode;
    }
  }
  const range = start.ownerDocument.createRange();
  range.setStartBefore(start);
  range.setEndAfter(end);
  if (start === first.node) {
    range.setStart(start, first.at);
  }
  if (end === last.node) {
    range.setEnd(end, last.at + 1);
  }
  return range;
}

/**
 * The places in a finished part of an answer where one of the chats in `uids`
 * is named, letter for letter: no letter case or width is folded, and only
 * white space around the whole name is left out.
 *
 * @param {Element} body  the part, as the panel drew it
 * @param {Map<string, string|null>} uids  each name's chat, null for a name that two chats have
 * @returns {{name: string, uid: string|null, node: Text, from: number, ring: Range|null}[]}
 *   the name's text node and its place there; `uid` null where it isn't sure
 *   which chat is meant; `ring`: the name with what touches it, quote marks and
 *   punctuation, which a ring around the name alone would cover; null for none
 */
export function chatPlaces(body, uids) {
  const all = body.textContent;
  const names = [...uids.keys()].filter(name => all.includes(name));
  const places = [];
  const lines = linesOf(body);
  const add = (nodes, at, name, uid) => {
    const { node, at: from } = pointIn(nodes, at);
    // A name with a word of its own in bold, say, is in more than one node.
    // What was found first holds what is found inside it.
    const over = places.some(place => place.node === node && place.from < from + name.length && from < place.from + place.name.length);
    if (from + name.length > node.length || node.parentElement.closest("a[href]") || over) {
      return;
    }
    const line = lines.find(texts => texts.includes(node));
    const text = textOf(line);
    let first = textOf(line.slice(0, line.indexOf(node))).length + from;
    let last = first + name.length - 1;
    let ring = null;
    const widen = (before, after) => {
      const range = rangeIn(line, first - before, last + after);
      if (range) {
        ring = range;
        first -= before;
        last += after;
      }
      return !!range;
    };
    if (QUOTES.has(text[first - 1]) && QUOTES.get(text[first - 1]) === text[last + 1]) {
      widen(1, 1);
    }
    while (BEFORE.test(text[first - 1] ?? "") && widen(1, 0));
    while (AFTER.test(text[last + 1] ?? "") && widen(0, 1));
    places.push({ name, uid, node, from, ring });
  };
  if (!names.length) {
    return places;
  }

  for (const cell of body.querySelectorAll("td, th")) {
    const nodes = linesOf(cell).flat();
    const text = textOf(nodes);
    const whole = text.trim();
    const fits = names.filter(name => whole.startsWith(name) && (whole === name || IN_BRACKETS.test(whole.slice(name.length))));
    if (fits.length) {
      // "Trip (Work)" may be the chat of that name, or the Work chat "Trip".
      const [uid, ...others] = new Set(fits.map(name => uids.get(name)));
      add(nodes, text.indexOf(whole), fits[0], others.length ? null : uid);
    }
  }
  for (const el of body.querySelectorAll("strong, b, code")) {
    const nodes = el.closest("pre") ? [] : linesOf(el).flat();
    const text = textOf(nodes);
    const name = text.trim();
    if (uids.has(name)) {
      add(nodes, text.indexOf(name), name, uids.get(name));
    }
  }
  for (const nodes of lines) {
    const text = textOf(nodes);
    let ended = -1; // the straight mark that ends the quote begun last
    for (let i = 0; i < text.length; i++) {
      const end = QUOTES.get(text[i]);
      if (!end || i === ended) {
        continue;
      }
      // A straight mark looks the same at both ends, so the words between two
      // quotes would stand in quote marks too.
      if (end === text[i]) {
        if (/\S/.test(text[i - 1] ?? " ") && (AFTER.test(text[i + 1] ?? "") || /\s/.test(text[i + 1] ?? " "))) {
          continue;
        }
        ended = text.indexOf(end, i + 1);
      }
      const from = i + 1 + text.slice(i + 1).search(/\S|$/);
      const name = names.find(n => text.startsWith(n, from) && text.slice(from + n.length).trimStart().startsWith(end));
      if (name) {
        add(nodes, from, name, uids.get(name));
        i = text.indexOf(end, from + name.length);
      }
    }
  }
  return places;
}
