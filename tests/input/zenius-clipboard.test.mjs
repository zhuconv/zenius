// zenius's own checks for page actions, beyond Ego's cases: the Space's
// private clipboard (the user's system clipboard is never touched), and the
// agent's chords. Copy, cut and paste use the Space's clipboard; an
// agent's paste with html counts as the agent's code in the page, reaches
// it sanitized, and is refused in a page that shares a window group
// outside the task; ControlOrMeta+S on a pdf.js page saves the PDF as an
// agent download. The shared setup is in zenius-lib.mjs.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, afterEach, before, test } from "node:test";
import { afterZeniusTest, h, homePage, startZenius, stopZenius, task, track, value } from "./zenius-lib.mjs";

before(async () => {
  await startZenius();
});

after(async () => {
  await stopZenius();
});

afterEach(async () => {
  await afterZeniusTest();
});

test("the system-clipboard check catches a write, where a write is safe (headless Linux)", async t => {
  const caught = await h.clipboardSelfCheck();
  if (caught === null) {
    t.skip(`no write is allowed here (${h.clipboardStats().mode})`);
    return;
  }
  assert.equal(caught, true, "a deliberate write inside a step fails the step");
});

// The harness checks every copy and cut chord below against the system
// clipboard, one step at a time (system-clipboard.mjs).
test("copy, cut and paste use the Space's clipboard, never the system one", async () => {
  const page = await homePage();
  // Copy, paste into another field, then undo the paste (Ego's portable workflow).
  await page.fill("#text-input", "copy me");
  await page.press("#text-input", "ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  await page.fill("#append-input", "");
  await page.focus("#append-input");
  await page.keyboard.press("ControlOrMeta+V");
  assert.equal(await value(page, "#append-input"), "copy me");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await value(page, "#append-input"), "", "undo removes the paste");
  // Cut deletes through the editor and fills the Space's clipboard.
  await page.fill("#text-input", "cut me");
  await page.press("#text-input", "ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+X");
  assert.equal(await value(page, "#text-input"), "");
  await page.keyboard.press("ControlOrMeta+Z");
  assert.equal(await value(page, "#text-input"), "cut me", "undo restores what was cut");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+X");
  await page.focus("#append-input");
  await page.keyboard.press("ControlOrMeta+V");
  assert.equal(await value(page, "#append-input"), "cut me");
  // A page that writes its own data on copy: the paste uses it, and its copy event is trusted.
  await page.evaluate(() => {
    window.__copyTrusted = null;
    document.addEventListener(
      "copy",
      e => {
        window.__copyTrusted = e.isTrusted;
        e.clipboardData.setData("text/plain", "FROM-PAGE");
        e.preventDefault();
      },
      { once: true }
    );
  });
  await page.press("#text-input", "ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  await page.fill("#append-input", "");
  await page.focus("#append-input");
  await page.keyboard.paste("x");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+V");
  assert.equal(await value(page, "#append-input"), "FROM-PAGE");
  assert.equal(await page.evaluate(() => window.__copyTrusted), true);
});

test("paste into a contenteditable lands after the tab navigated", async () => {
  // The paste command event dropped every paste after a re-goto (the SDK's find).
  const page = track(await task.newPage());
  for (let i = 0; i < 3; i++) {
    await page.goto(`data:text/html,<div id=editor contenteditable style=min-height:40px></div>`);
    await page.click("#editor");
    await page.keyboard.paste({ text: "plain", html: `<b>bold ${i}</b>` });
    assert.equal(await page.evaluate(() => document.querySelector("#editor").innerHTML), `<b>bold ${i}</b>`, `paste ${i}`);
  }
});

test("an agent's paste with html counts as the agent's code in the page, as page.evaluate does (closed groups)", async () => {
  // A page's paste handler may insert the html with innerHTML, where it
  // runs as script, so the paste counts as the agent's code there. No
  // page.evaluate or data: page before the checks: either marks it too.
  const marked = page =>
    h.call("dev.evalChrome", {
      arg: { space: page.spaceId, page: page.label },
      code: `const { agentCodeTop } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/observe/agentcode.sys.mjs");
        return agentCodeTop(ctx.resolvePage(arg).browser);`,
    });
  const page = track(await h.newPageAt(task, `${h.baseUrl}/zoo/forms.html?paste=${Date.now()}`));
  await page.click("#editor");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await page.keyboard.paste("plain text");
  assert.equal(await marked(page), false, "a paste of text alone isn't code");
  await page.keyboard.paste({ text: "bold", html: "<b>bold</b>" });
  assert.equal(await marked(page), true, "a paste with html is");
  assert.match(await page.evaluate(() => document.querySelector("#editor").innerHTML), /plain text<b>bold<\/b>/);
});

test("an agent's paste with html is refused in a page that shares a window group outside the task; text alone still pastes (closed groups)", async () => {
  // The core's pages.codeRefusal decides which pages those are, and its own
  // tests build them. Here it answers for this page only, as for a popup
  // the user's tab opened.
  const page = track(await h.newPageAt(task, `${h.baseUrl}/zoo/forms.html?refused=${Date.now()}`));
  const refuse = on =>
    h.call("dev.evalChrome", {
      arg: { space: page.spaceId, page: page.label, on },
      code: `const pages = ctx.pages;
        if (arg.on) {
          const real = Object.getPrototypeOf(pages).codeRefusal;
          pages.codeRefusal = function (space, p) {
            return space.id === arg.space && p.label === arg.page ? { reason: "group", windows: 1 } : real.call(this, space, p);
          };
        } else {
          delete pages.codeRefusal;
        }
        return typeof pages.codeRefusal;`,
    });
  const marked = () =>
    h.call("dev.evalChrome", {
      arg: { space: page.spaceId, page: page.label },
      code: `const { agentCodeTop } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/observe/agentcode.sys.mjs");
        return agentCodeTop(ctx.resolvePage(arg).browser);`,
    });
  try {
    assert.equal(await refuse(true), "function");
    await page.click("#editor");
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Delete");
    const e = await page.keyboard.paste({ text: "bold", html: "<b>bold</b>" }).then(() => null, err => err);
    assert.equal(e?.code, "ZEN_AGENT_CODE_REFUSED");
    assert.deepEqual(e.data, { method: "page.keyboard.paste", page: page.label, reason: "group", windows: 1 });
    assert.match(e.message, /Paste the text without html instead\.$/);
    assert.equal(await marked(), false, "nothing was pasted, so the page isn't marked");
    await page.keyboard.paste("plain");
  } finally {
    await refuse(false);
  }
  assert.equal(await page.evaluate(() => document.querySelector("#editor").textContent), "plain");
});

// A site's own rich-text editor, whose paste handler inserts the pasted html
// as is (the snapshot layer's /sb editor), with Gecko's editor next to it and a
// copy handler that fills the clipboard with that html. Served here, so no
// data: URL or page.evaluate marks the page first. The page counts its image
// errors: an error is when a pasted onerror would run.
const PASTED = `<img src="data:,x" onerror="document.documentElement.dataset.ran = 1"><b>kept</b>`;
const PASTE_SITE = `<!doctype html><meta charset=utf-8><body>
  <div id=ed contenteditable style="min-height:30px"></div>
  <div id=native contenteditable style="min-height:30px"></div>
  <script>
    const root = document.documentElement;
    document.getElementById("ed").addEventListener("paste", e => {
      const html = e.clipboardData.getData("text/html");
      root.dataset.flavors = [...e.clipboardData.types].join(",");
      if (html) {
        e.preventDefault();
        root.dataset.handled = html;
        e.currentTarget.innerHTML += html;
      }
    });
    document.addEventListener("copy", e => {
      e.clipboardData.setData("text/plain", "kept");
      e.clipboardData.setData("text/html", ${JSON.stringify(PASTED)});
      e.preventDefault();
    });
    document.addEventListener("error", e => {
      if (e.target.localName === "img") root.dataset.imgErrors = Number(root.dataset.imgErrors || 0) + 1;
    }, true);
  </script>`;

async function withPasteSite(fn) {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(PASTE_SITE);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}/`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

/** What the paste site's own code saw, read without marking the page (no page.evaluate). */
const pasteSiteState = page =>
  h.asUser(
    page,
    `const root = document.documentElement;
    return { ran: root.getAttribute("data-ran"), handled: root.getAttribute("data-handled"), flavors: root.getAttribute("data-flavors"),
      imgErrors: Number(root.getAttribute("data-img-errors") || 0),
      ed: document.getElementById("ed").innerHTML, native: document.getElementById("native").innerHTML };`
  );
const agentCodeMarked = page =>
  h.call("dev.evalChrome", {
    arg: { space: page.spaceId, page: page.label },
    code: `const { agentCodeTop } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/observe/agentcode.sys.mjs");
      return agentCodeTop(ctx.resolvePage(arg).browser);`,
  });
const writtenFlag = page =>
  h.call("dev.evalChrome", {
    arg: { space: page.spaceId, page: page.label },
    code: `const { isWritten } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/observe/agentworld.sys.mjs");
      return isWritten(ctx.resolvePage(arg).browser);`,
  });
/** The observe layer's evidence against `page`, as its own process reads it (content/evidence.sys.mjs), at once after a paste there. */
const evidenceInPage = page =>
  h.call("dev.evalChrome", {
    arg: { space: page.spaceId, page: page.label },
    code: `return await ctx.content(ctx.resolvePage(arg).browser.browsingContext, "dev#evalContent", { privileged: true,
        code: "return ChromeUtils.importESModule('chrome://userscripts/content/zenius/content/evidence.sys.mjs').evidenceOf(actor.contentWindow);" });`,
  });
/** The same, as the parent holds it, which content's word reaches a moment later. */
const evidenceOf = page =>
  h.call("dev.evalChrome", {
    arg: { space: page.spaceId, page: page.label },
    code: `const EV = ChromeUtils.importESModule("chrome://userscripts/content/zenius/observe/evidence.sys.mjs");
      return EV.evidenceOf(ctx.resolvePage(arg).browser);`,
  });
const ONERROR = { hooked: "a paste with an inline handler (onerror)" };
/** The core's pages.codeRefusal, answering for `page` only, as in a page the user's tab opened. */
const refuseCodeIn = (page, on) =>
  h.call("dev.evalChrome", {
    arg: { space: page.spaceId, page: page.label, on },
    code: `const pages = ctx.pages;
      if (arg.on) {
        const real = Object.getPrototypeOf(pages).codeRefusal;
        pages.codeRefusal = function (space, p) {
          return space.id === arg.space && p.label === arg.page ? { reason: "group", windows: 1 } : real.call(this, space, p);
        };
      } else {
        delete pages.codeRefusal;
      }
      return typeof pages.codeRefusal;`,
  });

test("page.keyboard.paste's html reaches the page sanitized: neither a site's paste handler nor Gecko's editor runs a pasted onerror (sanitizer)", () =>
  withPasteSite(async url => {
    const page = track(await h.newPageAt(task, url));
    await page.click("#ed");
    await page.keyboard.paste({ text: "kept", html: PASTED });
    await page.click("#native");
    await page.keyboard.paste({ text: "kept", html: PASTED });
    await h.until(async () => (await pasteSiteState(page)).imgErrors >= 2, "both pasted images to fail to load");
    const s = await pasteSiteState(page);
    assert.equal(s.ran, null, "no pasted handler ran");
    assert.match(s.handled, /<b>kept<\/b>/, "the site's handler got the html");
    assert.doesNotMatch(s.handled, /onerror/, "without its onerror");
    for (const editor of [s.ed, s.native]) {
      assert.match(editor, /<img src="data:,x"><b>kept<\/b>/);
      assert.doesNotMatch(editor, /onerror/);
    }
    assert.equal(await agentCodeMarked(page), true, "the page holds the agent's code");
    assert.equal(await writtenFlag(page), true, "and is written");
    // The markup carried code, which never ran: evidence all the same.
    assert.deepEqual(await evidenceInPage(page), ONERROR);
    await h.until(async () => (await evidenceOf(page)).hooked !== undefined, "the parent to hold the paste's evidence");
    assert.deepEqual(await evidenceOf(page), ONERROR);
  }));

test("Ctrl/Cmd+V of the Space clipboard's html is sanitized too, and the page it went into holds the agent's code (sanitizer)", () =>
  withPasteSite(async url => {
    // The agent's copy on another site: that page's copy handler fills the
    // Space's clipboard with the html.
    const source = track(await h.newPageAt(task, url.replace("127.0.0.1", "localhost")));
    await source.keyboard.press("ControlOrMeta+C");
    const page = track(await h.newPageAt(task, url));
    await page.click("#ed");
    await page.keyboard.press("ControlOrMeta+V");
    await h.until(async () => (await pasteSiteState(page)).imgErrors >= 1, "the pasted image to fail to load");
    const s = await pasteSiteState(page);
    assert.equal(s.ran, null, "no pasted handler ran");
    assert.match(s.handled, /<b>kept<\/b>/, "the Space clipboard's html came in");
    assert.doesNotMatch(s.handled, /onerror/, "without its onerror");
    assert.equal(await agentCodeMarked(page), true, "the page holds the agent's code");
    assert.equal(await writtenFlag(page), true, "and is written");
    assert.deepEqual(await evidenceInPage(page), ONERROR, "the Space clipboard's markup is checked as page.keyboard's is");
  }));

// The agent's pasted markup, and the evidence it leaves: only what
// the observe layer's hookedMarkup counts, read from the markup as the agent sent
// it, the whole document, head included.
const PASTE_CASES = [
  ["<b>bold</b> and <i>italic</i>", {}],
  ["<meta charset='utf-8'><html><body><!--StartFragment--><p style='color:#c00'>red</p><!--EndFragment--></body></html>", {}],
  ["<a href='https://example.com/'>a link</a> <img src='data:,x' alt='x'> <button type=button>Go</button>", {}],
  ["<table><tr><td>cell</td></tr></table><ul><li>item</li></ul><template><script>1</script></template>", {}],
  ["<form action='/x'><input name=q></form>", { hooked: "a paste with a form" }],
  ["<p>x</p><div><input type=password name=p></div>", { hooked: "a paste with a password field" }],
  ["<label>Code <input name=code></label>", { hooked: "a paste with a field (input)" }],
  ["<div contenteditable>x</div>", { hooked: "a paste with an editable area" }],
  ["<p><img src=x onerror='document.title = 1'></p>", ONERROR],
  ["<a href=' javascript:alert(1)'>x</a>", { hooked: "a paste with a javascript: URL (href)" }],
  ["<script>document.title = 1</script><b>x</b>", { hooked: "a paste with a script element" }],
  ["<iframe src='/'></iframe>", { hooked: "a paste with a frame" }],
  ["<html><head><meta http-equiv='refresh' content='0;url=/x'></head><body>x</body></html>", { hooked: "a paste with a meta refresh" }],
  ["<style>p { color: red }</style><p>x</p>", { hooked: "a paste with a style sheet" }],
];

test("an agent's paste with html is evidence against the page only when its markup carries code, a frame, a form, a field, an editable area, a meta refresh or a style sheet", () =>
  withPasteSite(async url => {
    const page = track(await h.newPageAt(task, url));
    const got = [];
    for (const [i, [html]] of PASTE_CASES.entries()) {
      // Evidence is per document: each case in a new one.
      await page.goto(`${url}?a5=${i}`);
      await page.click("#native");
      await page.keyboard.paste({ text: "x", html });
      got.push([html, await evidenceInPage(page)]);
    }
    assert.deepEqual(got, PASTE_CASES);
    // A paste of text alone that reads as markup is text: nothing to check.
    await page.goto(`${url}?a5=text`);
    await page.click("#native");
    await page.keyboard.paste("<form><input type=password></form>");
    assert.deepEqual(await evidenceInPage(page), {}, "text that reads as markup");
  }));

test("Ctrl/Cmd+V in a page that shares a window group outside the task pastes the Space clipboard's text only (closed groups)", () =>
  withPasteSite(async url => {
    const source = track(await h.newPageAt(task, url.replace("127.0.0.1", "localhost")));
    await source.keyboard.press("ControlOrMeta+C");
    const page = track(await h.newPageAt(task, url));
    assert.equal(await refuseCodeIn(page, true), "function");
    try {
      await page.click("#ed");
      await page.keyboard.press("ControlOrMeta+V");
      await h.until(async () => (await pasteSiteState(page)).flavors !== null, "the paste to reach the page");
      const s = await pasteSiteState(page);
      assert.equal(s.flavors, "text/plain", "the page got no html");
      assert.equal(s.handled, null);
      assert.equal(s.ed, "kept", "the editor took the text");
      assert.equal(await agentCodeMarked(page), false, "nothing of the agent's code went in");
      assert.equal(await writtenFlag(page), false, "nor anything written");
    } finally {
      await refuseCodeIn(page, false);
    }
  }));

test("a page's own copy and cut stay in the Space; the agent's chords take precedence while they run", async () => {
  // Plays the UI's page guard: a lasting interceptCopyCut handler that
  // records what it gets in the page.
  const page = await homePage();
  await page.privileged(`
    const I = ChromeUtils.importESModule("chrome://userscripts/content/zenius/content/input.sys.mjs");
    const root = actor.document.documentElement;
    I.interceptCopyCut(actor.contentWindow, clip => {
      const list = JSON.parse(root.dataset.clips || "[]");
      list.push([clip.op, clip.prevented, clip.content]);
      root.dataset.clips = JSON.stringify(list);
    });
    return true;`);
  await page.fill("#text-input", "page cut");
  await page.evaluate(() => {
    document.querySelector("#click-button").addEventListener(
      "click",
      () => {
        const input = document.querySelector("#text-input");
        input.focus();
        input.select();
        window.__cutResult = document.execCommand("cut");
      },
      { once: true }
    );
  });
  await h.clipboardStep("the page's own cut", () => page.click("#click-button"));
  assert.equal(await value(page, "#text-input"), "", "the page's cut deleted its selection");
  await page.fill("#append-input", "agent copy");
  await page.press("#append-input", "ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(document.documentElement.dataset.clips || "[]")),
    [["cut", false, { "text/plain": "page cut" }]],
    "the guard got the page's cut, and not the agent's copy"
  );
  await page.focus("#text-input");
  await page.keyboard.press("ControlOrMeta+V");
  assert.equal(await value(page, "#text-input"), "agent copy", "the agent's copy went to the Space's clipboard");
  await page.privileged(`
    const I = ChromeUtils.importESModule("chrome://userscripts/content/zenius/content/input.sys.mjs");
    I.pasteInto(actor.contentWindow, { "text/html": "<b>x</b>", "text/plain": " via pasteInto" });
    return true;`);
  assert.equal(await value(page, "#text-input"), "agent copy via pasteInto", "pasteInto pastes the plain text into a text field");
});

test("ControlOrMeta+S on a pdf.js page saves the PDF as an agent download", async () => {
  // Firefox saves pdf.js documents from chrome; agent keys never reach chrome.
  const page = await h.newPageAt(task, `${h.baseUrl}/api/openai-gpt-4-system-card.pdf`);
  track(page);
  // pdf.js's state is the viewer's own JavaScript, which the agent's
  // isolated world doesn't see: wait for it in the page's (glue by the observe layer).
  for (const end = Date.now() + 10000; ; await new Promise(r => setTimeout(r, 100))) {
    const loaded = await h
      .call("dev.evalContent", { space: task.spaceId, page: page.label, code: "window.PDFViewerApplication?.pdfDocument != null" })
      .catch(() => false);
    if (loaded === true) {
      break;
    }
    assert.ok(Date.now() < end, "pdf.js loaded the document");
  }
  for (const press of [() => page.keyboard.press("ControlOrMeta+S"), () => page.press("#viewerContainer", "ControlOrMeta+S")]) {
    const download = h.call("page.waitForEvent", { space: task.spaceId, page: page.label, event: "download", options: { timeout: 10000 } });
    await press();
    const d = await download;
    assert.match(d.suggestedFilename, /\.pdf$/, "the save is a PDF download");
    await h.call("download.delete", { download: d.download }).catch(() => {});
  }
  // A page that cancels the key saves nothing.
  await page.evaluate(() => window.addEventListener("keydown", e => e.preventDefault(), { capture: true }));
  const none = h.call("page.waitForEvent", { space: task.spaceId, page: page.label, event: "download", options: { timeout: 1000 } });
  await page.keyboard.press("ControlOrMeta+S");
  await h.assertRejectsAny(() => none, "no download when the page cancelled the key");
});
