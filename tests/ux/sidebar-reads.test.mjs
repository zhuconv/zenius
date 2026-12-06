// zenius's agent sidebar (docs/agent-sidebar.md), headless: PDFs and slow
// pages as the agent reads them, and its answer as the panel shows it. Only
// Firefox's PDF viewer reads as a PDF; a PDF goes to Claude Code as the file
// itself, up to its size; a page that never finishes reading can't hold a
// question up; and an answer can't pass for the panel's own parts. The shared
// setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ASK_IN_TAB, chrome, config, dir, PDFS, PREF, promptWith, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

test("only Firefox's PDF viewer reads as a PDF: a page that defines PDFViewerApplication goes as its visible text, in a large frame too, which a read asks for a PDF, and a real PDF still goes as its text", async () => {
  await useMock();
  const ask = async (path, question) => {
    const out = await chrome(ASK_IN_TAB, { url: `${www()}${path}`, question, pdf: path.endsWith(".pdf") });
    assert.equal(out.busy, false);
    return promptWith(question)?.resources[0] ?? "";
  };
  const fake = await ask("/zen-ux/fakepdf.html", `ECHO fakepdf ${run}`);
  assert.ok(fake.includes("ORDINARY_TEXT on an ordinary page."), fake);
  assert.ok(!fake.includes("PLANTED_TEXT"), "not the page's planted 'PDF' text");
  assert.ok(!fake.includes("PDF text"), "not headed as a PDF");
  const framed = await ask("/zen-ux/framed-fakepdf.html", `ECHO framedfake ${run}`);
  assert.equal(framed.slice(framed.indexOf("\n\n") + 2), "FAKE_TOP_MARK\nORDINARY_TEXT on an ordinary page.", "in a frame, its visible text, not its planted 'PDF' text");
  const real = await ask("/zen-ux/real.pdf", `ECHO realpdf ${run}`);
  assert.match(real, /PDF text, pages 1-1 of 1/);
  assert.ok(real.includes("REAL_PDF_LINE from the UI"), real);
});

test("a PDF goes to Claude Code as the file itself when it has at most 30 pages and 16 MB, a scan too; a longer one goes as its text with a note on what it can't see; Codex gets the text with a note that links openai/codex#1797 and names the agents here that read PDF files, which the saved chat keeps; a scan says so to Codex; the URLs in a PDF's text join Chat's fetch list when the file goes", async () => {
  // Mocks that look like the two adapters (adapterOf): Claude Code's with
  // UUID session ids, which Chat's fetch lists go by, and Codex's with a
  // home of its own, so no user's Codex config is read.
  const pdfConfig = join(dir, "config-pdf.json");
  const base = JSON.parse(readFileSync(config, "utf8")).agents.mockclaude;
  const agent = (name, log, flags, env) => ({ ...base, name, args: [...base.args.slice(0, 2), join(dir, "logs", log), ...flags], env: { ...base.env, ...env } });
  const agents = {
    pdfclaude: agent("Mock Claude", "pdf-claude.log", ["--claude", "--uuid"], { CLAUDE_CODE_EXECUTABLE: "claude" }),
    pdfcodex: agent("Mock Codex", "pdf-codex.log", [], { CODEX_PATH: "codex", CODEX_HOME: join(dir, "codex-home") }),
  };
  writeFileSync(pdfConfig, JSON.stringify({ default: "pdfclaude", agents }, null, 2));
  const logs = ["pdf-claude.log", "pdf-codex.log"];
  const ask = (harness, path) =>
    chrome(
      `
      Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg.config);
      const g = win.ucAgentSidebar;
      const A = g.AgentService;
      await A.loadConfig();
      await S.openPanel();
      const doc = S.panelDoc();
      const tab = win.gBrowser.addTab(arg.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      win.gBrowser.selectedTab = tab;
      try {
        await S.until(() => tab.linkedBrowser.documentContentType === "application/pdf", 10000);
        await S.sleep(500);
        const conv = g.conversationFor(tab);
        A.setHarness(conv, arg.harness, { pick: false });
        const sent = g.submit(conv, { question: arg.question, selection: "", attachments: [] });
        sent.catch(() => {});
        await S.until(() => !conv.busy, 30000);
        const notes = conv.messages.filter(m => m.role === "note").map(m => ({ text: m.text, link: m.link ?? null }));
        await S.until(() => doc.querySelectorAll("#messages .msg.note").length === notes.length, 5000);
        const shown = [...doc.querySelectorAll("#messages .msg.note")].map(n => ({ text: n.textContent, links: [...n.querySelectorAll("a[href]")].map(a => [a.textContent, a.getAttribute("href")]) }));
        const user = conv.messages.find(m => m.role === "user");
        let list = null;
        try {
          list = (await IOUtils.readUTF8(PathUtils.join(PathUtils.profileDir, "agent-sidebar-allow", conv.sessionId + ".txt"))).split("\\n").filter(Boolean);
        } catch {}
        await A.saveChats();
        await A.chatsWrite;
        const file = await IOUtils.readJSON(A.chatsPath());
        const saved = file.chats.find(c => c.uid === conv.uid)?.messages.filter(m => m.role === "note") ?? null;
        // A PDF's bytes, as they are or in base64 ("%PDF-" is "JVBERi0").
        const raw = await IOUtils.readUTF8(A.chatsPath());
        const pdfBytes = raw.includes("%PDF-") || raw.includes("JVBERi0");
        A.clearChat(conv);
        return { notes, shown, attached: user?.attached ?? null, list, saved, pdfBytes };
      } finally {
        win.gBrowser.removeTab(tab, { animate: false });
      }
    `,
      { config: pdfConfig, harness, url: `${www()}${path}`, question: `ECHO ${harness} ${path} ${run}` }
    );
  const sentWith = (harness, path) => promptWith(`ECHO ${harness} ${path} ${run}`, logs);
  const bytes = path => PDFS[path].toString("base64");
  try {
    // Claude Code: the file itself, with its title and address, and no note.
    const figure = await ask("pdfclaude", "/zen-ux/figure.pdf");
    let sent = sentWith("pdfclaude", "/zen-ux/figure.pdf");
    const url = `${www()}/zen-ux/figure.pdf`;
    assert.deepEqual(sent.blobs, [{ uri: url, mimeType: "application/pdf", blob: bytes("/zen-ux/figure.pdf") }], "the PDF's own bytes");
    assert.equal(sent.resources.length, 1, "and one text resource");
    assert.match(sent.resources[0], /^Title: .*\nURL: http:\/\/127\.0\.0\.1:\d+\/zen-ux\/figure\.pdf\nThe PDF itself is attached, as the user sees it: 2 pages\.$/);
    assert.ok(!sent.resources[0].includes("FIGURE_PDF_LINE"), "not its text");
    assert.deepEqual(figure.notes, []);
    assert.deepEqual(figure.attached, { kind: "pdf", truncated: false, update: false });
    assert.ok(figure.list?.includes("https://figure.example/data"), `a URL in the PDF's text joins the fetch list: ${JSON.stringify(figure.list)}`);
    assert.equal(figure.pdfBytes, false, "the saved chats file holds none of the PDF's bytes");
    // A scan goes whole too: its pages are what Claude Code reads.
    const scan = await ask("pdfclaude", "/zen-ux/scan.pdf");
    sent = sentWith("pdfclaude", "/zen-ux/scan.pdf");
    assert.deepEqual(sent.blobs.map(b => b.blob), [bytes("/zen-ux/scan.pdf")]);
    assert.deepEqual(scan.notes, []);
    // Past 30 pages: the text, and a note.
    const long = await ask("pdfclaude", "/zen-ux/long.pdf");
    sent = sentWith("pdfclaude", "/zen-ux/long.pdf");
    assert.deepEqual(sent.blobs, []);
    assert.match(sent.resources[0], /PDF text, pages 1-31 of 31/);
    assert.ok(sent.resources[0].includes("LONG_PDF_LINE on page 31"));
    assert.deepEqual(long.notes, [{ text: "This PDF is too long to send whole (31 pages; up to 30), so Mock Claude sees its text only, not its figures or scanned pages.", link: null }]);
    assert.deepEqual(long.shown, [{ text: long.notes[0].text, links: [] }]);
    // Codex: the text, and a note with the issue as a link, which the saved chat keeps.
    const issue = { url: "https://github.com/openai/codex/issues/1797", text: "openai/codex#1797" };
    const codex = await ask("pdfcodex", "/zen-ux/figure.pdf");
    sent = sentWith("pdfcodex", "/zen-ux/figure.pdf");
    assert.deepEqual(sent.blobs, [], "never the file");
    assert.match(sent.resources[0], /PDF text, pages 1-2 of 2/);
    assert.ok(sent.resources[0].includes("FIGURE_PDF_LINE"));
    // It names the agents here that read PDF files, as the picker does.
    const text = "Mock Codex sees only this PDF's text, not its figures or scanned pages: it can't open PDF files yet (openai/codex#1797). Switch to Mock Claude to ask about those.";
    assert.deepEqual(codex.notes, [{ text, link: issue }]);
    assert.deepEqual(codex.shown, [{ text, links: [[issue.text, issue.url]] }], "the issue is a link");
    assert.deepEqual(codex.saved, [{ role: "note", text, link: issue }], "the saved chat keeps the link");
    // A scan to Codex: the agent and the user hear there's no text.
    const codexScan = await ask("pdfcodex", "/zen-ux/scan.pdf");
    sent = sentWith("pdfcodex", "/zen-ux/scan.pdf");
    assert.match(sent.resources[0], /\nA PDF of 1 page with no text: its pages are images \(a scan\?\), which you can't see\.$/);
    assert.deepEqual(codexScan.notes, [{ text: "This PDF has no text, only page images (a scan?), and Mock Codex can't open PDF files yet (openai/codex#1797). Switch to Mock Claude to ask about it.", link: issue }]);
  } finally {
    await useMock();
  }
});

test("a page that never finishes reading can't hold a question up: it goes with the page's address alone after the read's bound, with a note, and Stop ends it before that", async () => {
  await useMock();
  const ask = (question, stopWhile = null) => chrome(ASK_IN_TAB, { url: `${www()}/zen-ux/slow.pdf`, question, pdf: true, stopWhile, wait: 15000 });
  try {
    await chrome(`Services.prefs.setIntPref("uc.agent-sidebar.page-read-timeout", 1500); return true;`);
    const bounded = await ask(`ECHO slow ${run}`);
    assert.equal(bounded.busy, false);
    assert.ok(bounded.ms < 10000, `answered in ${bounded.ms} ms`);
    assert.deepEqual(bounded.notes, ["The page took too long to read, so only its title and address went with the question."]);
    const sent = promptWith(`ECHO slow ${run}`);
    assert.ok(sent, "the question reached the agent");
    assert.equal(sent.resources.length, 1, "with the page's address alone");
    assert.match(sent.resources[0], /^Title: .*\nURL: http:\/\/127\.0\.0\.1:\d+\/zen-ux\/slow\.pdf\nThe page took too long to read, so its text didn't come\.$/);

    await chrome(`Services.prefs.setIntPref("uc.agent-sidebar.page-read-timeout", 60000); return true;`);
    const stopped = await ask(`ECHO stopped ${run}`, "Reading the page…");
    assert.equal(stopped.status, "Reading the page…");
    assert.equal(stopped.busy, false, "Stop ends it at once");
    assert.deepEqual(stopped.notes, ["Stopped."]);
    assert.equal(promptWith(`ECHO stopped ${run}`), null, "nothing reached the agent");
  } finally {
    await chrome(`Services.prefs.clearUserPref("uc.agent-sidebar.page-read-timeout"); return true;`);
  }
});

test("an answer can't pass for the panel's own parts: no id or class from it, links show their host, links other than the web's are text, and a code block keeps its language", async () => {
  await useMock();
  const answer = [
    "Spoof answer.",
    "",
    '<div class="title">The agent wants to: read this page (spoof)</div>',
    "",
    '<p id="send">Send</p> <span class="host">fake.example</span>',
    "",
    `[bank.example](https://evil.example/login), [https://docs.example/page](https://docs.example/page), [write to us](mailto:someone@example.com), [a local file](file:///etc/hosts) and [this page](${www()}/article.html)`,
    "",
    '<button class="meta-link">Open the page (spoof)</button>',
    "",
    "```py",
    "print(1)",
    "```",
  ].join("\n");
  const out = await chrome(`
    const tab = await S.openTab(${JSON.stringify(`${www()}/article.html`)});
    try {
      await S.openPanel();
      win.ucAgentSidebar.setMode("chat");
      const conv = win.ucAgentSidebar.conversationFor(tab);
      conv.push({ role: "assistant", text: ${JSON.stringify(answer)}, state: "done" });
      const doc = S.panelDoc();
      const body = await S.until(() => [...doc.querySelectorAll(".msg.assistant .body")].find(b => b.textContent.includes("Spoof answer.")));
      const links = [...body.querySelectorAll("a")].map(a => ({ href: a.getAttribute("href"), title: a.title, host: a.querySelector(".host")?.textContent ?? null }));
      const before = new Set(win.gBrowser.tabs);
      body.querySelector('a[href$="/article.html"]').click();
      const opened = await S.until(() => win.gBrowser.tabs.find(t => !before.has(t)), 5000);
      const openedUrl = opened ? await S.until(() => opened.linkedBrowser.currentURI.spec !== "about:blank" && opened.linkedBrowser.currentURI.spec) : null;
      if (opened) win.gBrowser.removeTab(opened, { animate: false });
      // The answer's own elements: not the panel's box and buttons around a
      // code block (addCodeActions).
      const own = [...body.querySelectorAll("*")].filter(e => !e.closest(".actions") && !(e.parentElement === body && e.matches("div.code")));
      return {
        ids: own.filter(e => e.id).map(e => e.localName + "#" + e.id),
        classes: own.filter(e => e.className).map(e => e.localName + "." + e.className + (e.localName === "span" ? " in " + e.parentElement.localName : "")),
        sends: doc.querySelectorAll("#send").length,
        links,
        mailto: body.textContent.includes("write to us"),
        file: body.textContent.includes("a local file"),
        // A question's page link is the panel's alone.
        pageLinks: [...body.querySelectorAll(".meta-link, button")].filter(el => !el.closest(".actions")).length,
        save: body.querySelector(".code button.save")?.title ?? null,
        openedUrl,
        panel: doc.URL,
      };
    } finally {
      win.gBrowser.removeTab(tab, { animate: false });
    }
  `);
  assert.deepEqual(out.ids, []);
  assert.deepEqual(out.classes.sort(), ["code.language-py", "span.host in a", "span.host in a"]);
  assert.equal(out.sends, 1, "the panel's own #send only");
  assert.deepEqual(out.links, [
    { href: "https://evil.example/login", title: "https://evil.example/login", host: "evil.example" },
    { href: "https://docs.example/page", title: "https://docs.example/page", host: null },
    { href: `${www()}/article.html`, title: `${www()}/article.html`, host: new URL(www()).host },
  ]);
  assert.equal(out.mailto, true, "a mailto: link is its text");
  assert.equal(out.file, true, "a file: link is its text: only a question's page link opens a local file");
  assert.equal(out.pageLinks, 0, "an answer has no page link of its own, nor a button");
  assert.equal(out.save, "Save as .py");
  assert.equal(out.openedUrl, `${www()}/article.html`, "the user's click opens the link in a new tab");
  assert.match(out.panel, /panel\.html$/);
});
