// zenius's agent sidebar (docs/agent-sidebar.md), headless: its look beside
// the page: the drawer over the page under it, the sidebar's separation from
// the page, its edges and corner, the accent's text, and Send's arrow. The
// shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chrome, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// The drawer once let about:config's Delete button show through (a
// see-through look, since removed): Zen paints about:config in its own
// process, and the frost's blur never reached it, so the button and its row
// showed sharp through the drawer's 72 % background. The drawer is solid now.
// This checks it stays so over such a page: whether the button shows is
// whether the drawer's pixels over it change when it's hidden.
test("the drawer hides the page under it: over about:config's Delete button, a page Zen paints in its own process, the drawer is on top, solid and unblurred, and its pixels are the same with the button or without, in the light and dark themes", async () => {
  await useMock();
  const out = await chrome(`
    const doc = win.document;
    const g = win.ucAgentSidebar;
    const PROBE = "zenius.test.drawerOverPage";
    Services.prefs.setBoolPref("browser.aboutConfig.showWarning", false);
    // A pref with no default: its row has the trash can, Delete.
    Services.prefs.setBoolPref(PROBE, true);
    const tab = await S.openTab("about:config");
    const page = tab.linkedBrowser;
    const res = { inProcess: !page.isRemoteBrowser, themes: {} };
    let drawer = null;
    try {
      const search = await S.until(() => page.contentDocument?.getElementById("about-config-search"), 10000);
      search.value = PROBE;
      search.dispatchEvent(new page.contentWindow.Event("input", { bubbles: true }));
      const del = await S.until(() => page.contentDocument.querySelector("#prefs tr .button-delete"), 10000);
      await S.openPanel();
      g.setMode("work");
      g.toggleDirectory();
      drawer = await S.until(() => doc.querySelector("#zenius-sidebar-directory .asb-dir.open"), 5000);
      // The slide and the fade in.
      await S.sleep(400);
      drawer.querySelector(".asb-dir-search input").focus();
      const p = page.getBoundingClientRect(), b = del.getBoundingClientRect(), d = drawer.getBoundingClientRect();
      const spot = new win.DOMRect(p.left + b.left, p.top + b.top, b.width, b.height);
      res.under = spot.left >= d.left && spot.right <= d.right && spot.top >= d.top && spot.bottom <= d.bottom;
      const pixels = async () => {
        const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(spot, 2, "transparent");
        const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data.join(",");
      };
      const shows = async () => {
        const withButton = await pixels();
        del.style.visibility = "hidden";
        await S.sleep(150);
        const without = await pixels();
        del.style.removeProperty("visibility");
        await S.sleep(150);
        return withButton !== without;
      };
      for (const [theme, dark] of [["light", 0], ["dark", 1]]) {
        Services.prefs.setIntPref("ui.systemUsesDarkTheme", dark);
        await S.sleep(600);
        const style = win.getComputedStyle(drawer);
        const hit = doc.elementFromPoint(spot.left + spot.width / 2, spot.top + spot.height / 2);
        res.themes[theme] = {
          onTop: drawer.contains(hit),
          backdrop: style.backdropFilter,
          solid: /^rgb\\(/.test(style.backgroundColor) && style.opacity === "1",
          shows: await shows(),
        };
      }
      // The check sees through a drawer that lets the page through: frosted
      // as the removed look was, the button shows.
      drawer.style.background = "color-mix(in srgb, #fbfbfc 72%, transparent)";
      drawer.style.backdropFilter = "blur(24px) saturate(1.5)";
      await S.sleep(300);
      res.frostedShows = await shows();
    } finally {
      drawer?.style.removeProperty("background");
      drawer?.style.removeProperty("backdrop-filter");
      g.closeDirectory();
      win.gBrowser.removeTab(tab, { animate: false });
      for (const pref of ["ui.systemUsesDarkTheme", "browser.aboutConfig.showWarning", PROBE]) {
        Services.prefs.clearUserPref(pref);
      }
    }
    return res;
  `);
  assert.equal(out.inProcess, true, "about:config is painted in Zen's own process");
  assert.equal(out.under, true, "its Delete button lies under the open drawer");
  for (const theme of ["light", "dark"]) {
    assert.deepEqual(out.themes[theme], { onTop: true, backdrop: "none", solid: true, shows: false }, theme);
  }
  assert.equal(out.frostedShows, true, "the check sees the button through a frosted drawer");
});

// The gap between the sidebar and the page beside it was too wide. Two
// panes of a Zen split sit --zen-split-row-gap apart, the user's
// --zen-element-separation.
test("the sidebar sits one --zen-element-separation from the page, as a Zen split's two panes do, with its top and bottom on the page's and its outer edge as far from the window's as the page's: at Zen's 8 px, at a separation of 12 px, on the left, beside a split's panes on either side, and with Zen's tabs on the right", async () => {
  await useMock();
  const out = await chrome(`
    const doc = win.document;
    const R = el => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    const round = v => Math.round(v * 10) / 10;
    const separation = () => win.getComputedStyle(doc.documentElement).getPropertyValue("--zen-element-separation").trim();
    const measure = () => {
      const panes = [...doc.querySelectorAll('.browserSidebarContainer[zen-split="true"]')].map(R).sort((x, y) => x.l - y.l);
      const pages = panes.length ? panes : [R(win.gBrowser.selectedBrowser.closest(".browserSidebarContainer"))];
      const box = R(doc.getElementById("sidebar-box"));
      const panel = R(doc.getElementById("sidebar"));
      const right = box.l >= pages.at(-1).r;
      const near = right ? pages.at(-1) : pages[0];
      return {
        separation: separation(),
        gap: round(right ? panel.l - near.r : near.l - panel.r),
        paneGap: panes.length > 1 ? round(panes[1].l - panes[0].r) : null,
        fills: round(panel.l - box.l) === 0 && round(panel.r - box.r) === 0,
        top: round(box.t - near.t),
        bottom: round(box.b - near.b),
        // On the right, from the box to the window's edge (Zen's split pulls
        // the tabbox past it).
        edge: right ? round(win.innerWidth - box.r) : null,
      };
    };
    // The sidebar on the left or the right (Firefox's pref; the glue puts it
    // on the right once).
    const POSITION = "sidebar.position_start";
    const hadPosition = Services.prefs.prefHasUserValue(POSITION);
    const position = Services.prefs.getBoolPref(POSITION, true);
    const place = async left => {
      Services.prefs.setBoolPref(POSITION, left);
      await S.until(() => doc.getElementById("sidebar-box").hasAttribute("sidebar-positionend") === !left, 3000);
      await S.sleep(500);
    };
    // Zen's tabs on the right: Zen 1.27 then moves its split's pull and the
    // panes' margin to the window's left (zen-split-view.css).
    const RIGHT_SIDE = "zen.tabs.vertical.right-side";
    const tabsRight = async right => {
      Services.prefs.setBoolPref(RIGHT_SIDE, right);
      await S.until(() => (doc.documentElement.getAttribute("zen-right-side") === "true") === right, 3000);
      await S.sleep(800);
    };
    const a = await S.openTab(${JSON.stringify(`${www()}/article.html`)});
    let b = null;
    const res = {};
    try {
      await S.openPanel();
      win.ucAgentSidebar.setMode("chat");
      await place(false);
      res.plain = measure();
      Services.prefs.setIntPref("zen.theme.content-element-separation", 12);
      await S.until(() => separation() === "12px", 3000);
      await S.sleep(300);
      res.wider = measure();
      Services.prefs.clearUserPref("zen.theme.content-element-separation");
      await S.until(() => separation() === "8px", 3000);
      await place(true);
      res.left = measure();
      await place(false);
      await tabsRight(true);
      res.tabsRight = measure();
      await tabsRight(false);
      b = await S.openTab(${JSON.stringify(`${www()}/flights.html`)});
      win.gZenViewSplitter.splitTabs([a, b]);
      await S.until(() => doc.querySelectorAll('.browserSidebarContainer[zen-split="true"]').length === 2, 5000);
      await S.sleep(800);
      res.split = measure();
      await place(true);
      res.splitLeft = measure();
      await place(false);
      await tabsRight(true);
      res.splitTabsRight = measure();
    } finally {
      Services.prefs.clearUserPref("zen.theme.content-element-separation");
      Services.prefs.clearUserPref(RIGHT_SIDE);
      if (hadPosition) {
        Services.prefs.setBoolPref(POSITION, position);
      } else {
        Services.prefs.clearUserPref(POSITION);
      }
      if (doc.querySelector('.browserSidebarContainer[zen-split="true"]')) {
        win.gZenViewSplitter.unsplitCurrentView();
        await S.sleep(300);
      }
      for (const tab of [a, b]) {
        if (tab && !tab.closing) {
          win.gBrowser.removeTab(tab, { animate: false });
        }
      }
    }
    return res;
  `);
  const pane = { separation: "8px", gap: 8, paneGap: null, fills: true, top: 0, bottom: 0, edge: 8 };
  assert.deepEqual(out.plain, pane, "beside the page");
  assert.deepEqual(out.wider, { ...pane, separation: "12px", gap: 12, edge: 12 }, "at a separation of 12 px");
  assert.deepEqual(out.left, { ...pane, edge: null }, "on the left of the page");
  assert.deepEqual(out.split, { ...pane, paneGap: 8 }, "beside a split's last pane, as far as the panes are apart, and as far from the window's edge as outside a split");
  assert.deepEqual(out.splitLeft, { ...pane, paneGap: 8, edge: null }, "on the left of a split's first pane");
  // With Zen's tabs on the right, the box's outer edge is beside them, not the
  // window's edge: there it stays where it is outside a split.
  assert.deepEqual({ ...out.tabsRight, edge: null }, { ...pane, edge: null }, "beside the page, with Zen's tabs on the right");
  assert.deepEqual(out.splitTabsRight, { ...pane, paneGap: 8, edge: out.tabsRight.edge }, "beside a split's last pane with Zen's tabs on the right, as far from them as outside a split");
});

// The sidebar looked like two layers, a box inside a box: however it's
// built, it should look like one area.
test("the sidebar reads as one area, like the page's box beside it: no padding, the panel's background in the box, and the page's corner (radius and shape) and shadow, in the light and dark themes", async () => {
  await useMock();
  const out = await chrome(`
    const doc = win.document;
    const tab = await S.openTab(${JSON.stringify(`${www()}/article.html`)});
    const res = {};
    try {
      await S.openPanel();
      win.ucAgentSidebar.setMode("chat");
      for (const [theme, dark] of [["light", 0], ["dark", 1]]) {
        Services.prefs.setIntPref("ui.systemUsesDarkTheme", dark);
        await S.sleep(600);
        const p = win.getComputedStyle(win.gBrowser.selectedBrowser.closest(".browserSidebarContainer"));
        const s = win.getComputedStyle(doc.getElementById("sidebar-box"));
        const body = S.panelDoc().body;
        res[theme] = {
          padding: s.padding,
          background: s.backgroundColor === body.ownerDocument.defaultView.getComputedStyle(body).backgroundColor,
          radius: s.borderTopLeftRadius === p.borderTopLeftRadius && s.borderBottomRightRadius === p.borderBottomRightRadius,
          shape: s.getPropertyValue("corner-shape") === p.getPropertyValue("corner-shape"),
          shadow: s.boxShadow === p.boxShadow,
        };
      }
    } finally {
      Services.prefs.clearUserPref("ui.systemUsesDarkTheme");
      win.gBrowser.removeTab(tab, { animate: false });
    }
    return res;
  `);
  const one = { padding: "0px", background: true, radius: true, shape: true, shadow: true };
  assert.deepEqual(out, { light: one, dark: one });
});

// The accent as text read 2.6:1 on the hand-off card in Dark (AccentColor's
// #0060df on #33281e), and a Mac's own accent reads 3.8:1 there in Light
// (#007aff), as does the white Send on it: each place the accent colors
// text, and the filled Send, on the backgrounds painted under them, hovered
// too, in both themes. A queued row, the report card, the names and a
// ticked option show only with their state: probes in the same containers,
// taken out after.
test("the accent's text (its buttons' labels, their names in the sidebar's words, Open, a ticked option's mark) and the report card's filled Send read at 4.5:1 or more on the backgrounds under them, hovered too, in the light and dark themes", async () => {
  await useMock();
  const out = await chrome(`
    const tab = await S.openTab(${JSON.stringify(`${www()}/article.html`)});
    const res = {};
    const dark = {};
    const probes = [];
    // Each theme is Zen's own Light or Dark, as tests/mac's inTheme sets it.
    const THEME_PREFS = ["zen.view.window.scheme", "ui.systemUsesDarkTheme"];
    const was = Object.fromEntries(THEME_PREFS.map(p => [p, Services.prefs.prefHasUserValue(p) ? Services.prefs.getIntPref(p) : null]));
    try {
      await S.openPanel();
      const doc = S.panelDoc();
      const view = doc.defaultView;
      const id = x => doc.getElementById(x);
      const canvas = doc.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      // Each color over the last, as the panel paints its layers.
      const paint = colors => {
        ctx.clearRect(0, 0, 1, 1);
        for (const c of colors) {
          ctx.fillStyle = "rgba(1, 2, 3, 0.5)";
          const unset = ctx.fillStyle;
          ctx.fillStyle = c;
          if (ctx.fillStyle === unset) {
            throw new Error("a color the canvas can't read: " + c);
          }
          ctx.fillRect(0, 0, 1, 1);
        }
        return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const lin = c => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      const ratio = (a, b) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
      };
      // The text's contrast with what's painted under it: the backgrounds
      // from the root down, its own included.
      const measure = (el, pseudo = null) => {
        if (!el?.isConnected) {
          return null;
        }
        const layers = ["white"];
        for (let e = el; e; e = e.parentElement) {
          layers.splice(1, 0, view.getComputedStyle(e).backgroundColor);
        }
        return ratio(paint([...layers, view.getComputedStyle(el, pseudo).color]), paint(layers));
      };
      const hovered = el => {
        win.InspectorUtils.addPseudoClassLock(el, ":hover");
        try {
          return measure(el);
        } finally {
          win.InspectorUtils.removePseudoClassLock(el, ":hover");
        }
      };
      const probe = (parent, tag, className, text = "") => {
        const e = Object.assign(doc.createElement(tag), { className, textContent: text });
        parent.append(e);
        probes.push(e);
        return e;
      };
      for (const theme of ["light", "dark"]) {
        Services.prefs.setIntPref("zen.view.window.scheme", theme === "dark" ? 0 : 1);
        Services.prefs.setIntPref("ui.systemUsesDarkTheme", theme === "dark" ? 1 : 0);
        await S.sleep(600);
        dark[theme] = view.matchMedia("(prefers-color-scheme: dark)").matches;
        try {
          const lead = probe(id("feedback"), "div", "fb-lead");
          const send = probe(probe(id("feedback"), "div", "fb-actions"), "button", "primary", "Send");
          const option = probe(doc.body, "button", "ask-opt multi");
          option.setAttribute("aria-pressed", "true");
          const buttons = {
            "the hand-off card's Resume agent": id("handoff-resume"),
            "Keep control": id("handback-keep"),
            "Steer by the box": id("steer"),
            "Steer on a queued row": probe(probe(id("queue-list"), "li", ""), "button", "pill", "Steer"),
            Open: id("earlier-open"),
            "the report card's Send": send,
          };
          const words = {
            "a name on the hand-off card": probe(id("handoff-after"), "span", "label-accent", "Resume agent"),
            "a name in the line over the box": probe(id("handback-text"), "span", "label-accent", "Steer"),
            "a name on the report card": probe(lead, "span", "label-accent", "Send"),
          };
          res[theme] = {};
          for (const [name, el] of Object.entries(buttons)) {
            res[theme][name] = { text: measure(el), hovered: hovered(el) };
          }
          for (const [name, el] of Object.entries(words)) {
            res[theme][name] = { text: measure(el) };
          }
          res[theme]["a ticked option's mark"] = { text: measure(probe(option, "span", "label", "Option"), "::after") };
        } finally {
          for (const e of probes.splice(0)) {
            e.remove();
          }
        }
      }
    } finally {
      for (const [p, v] of Object.entries(was)) {
        if (v === null) {
          Services.prefs.clearUserPref(p);
        } else {
          Services.prefs.setIntPref(p, v);
        }
      }
      win.gBrowser.removeTab(tab, { animate: false });
    }
    return { res, dark };
  `);
  assert.deepEqual(out.dark, { light: false, dark: true }, "the sidebar took each theme");
  assert.deepEqual(Object.keys(out.res), ["light", "dark"]);
  const low = [];
  for (const [theme, places] of Object.entries(out.res)) {
    assert.equal(Object.keys(places).length, 10, `${theme}: every place measured`);
    for (const [name, states] of Object.entries(places)) {
      for (const [state, value] of Object.entries(states)) {
        if (!(value >= 4.5)) {
          low.push(`${theme}, ${name}${state === "hovered" ? ", hovered" : ""}: ${value}`);
        }
      }
    }
  }
  assert.deepEqual(low, [], JSON.stringify(out.res));
});

// The send button is a small up arrow.
test("Send is zenius's own small up arrow (send.svg) in the question box and in the edit box: a round button named Send, the arrow a mask in its text color; Stop stays a square", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const tab = await S.openTab(${JSON.stringify(`${www()}/article.html`)});
    try {
      await S.openPanel();
      g.setMode("chat");
      const conv = g.conversationFor(tab);
      const sent = g.submit(conv, { question: "ECHO the arrow", selection: "", attachments: [] });
      sent.catch(() => {});
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant"), 30000);
      const doc = S.panelDoc();
      const view = doc.defaultView;
      const arrow = el => {
        const before = view.getComputedStyle(el, "::before");
        return { mask: /send\\.svg/.test(before.maskImage), color: before.backgroundColor === view.getComputedStyle(el).color, size: [before.width, before.height] };
      };
      const send = doc.getElementById("send");
      const question = [...doc.querySelectorAll(".msg.user")].at(-1);
      question.querySelector(".actions .edit").click();
      const edit = await S.until(() => question.querySelector(".editor .send"), 3000);
      const res = {
        send: { ...arrow(send), label: send.getAttribute("aria-label") },
        edit: { ...arrow(edit), label: edit.getAttribute("aria-label"), text: edit.textContent, round: edit.classList.contains("round") },
        stop: view.getComputedStyle(doc.getElementById("stop"), "::before").maskImage,
      };
      question.querySelector(".editor .cancel").click();
      return res;
    } finally {
      win.gBrowser.removeTab(tab, { animate: false });
    }
  `);
  const arrow = { mask: true, color: true, size: ["14px", "14px"] };
  assert.deepEqual(out.send, { ...arrow, label: "Send" });
  assert.deepEqual(out.edit, { ...arrow, label: "Send", text: "", round: true });
  assert.equal(out.stop, "none", "Stop stays a square");
});
