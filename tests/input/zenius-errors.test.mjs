// zenius's own checks for page actions, beyond Ego's cases: how an action
// fails. One the page can't return from fails past its deadline; a refusal
// at an add-on's frame doesn't name its URL; a covered target's error names
// what covers it, and one the page cut off from the pointer says so, which
// the page's words can't change. The shared setup is in zenius-lib.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { afterZeniusTest, h, homePage, outcome, startZenius, stopZenius } from "./zenius-lib.mjs";

before(async () => {
  await startZenius();
});

after(async () => {
  await stopZenius();
});

afterEach(async () => {
  await afterZeniusTest();
});

test("an action the page can't return from fails past its deadline, instead of hanging", { timeout: 60_000 }, async () => {
  // The content side ends its call by the deadline, unless the page can't
  // return: a busy script, or a browser prompt's nested event loop that no
  // watcher reports (Firefox's warning before a secure page posts a form
  // over http: the snapshot layer's find, where page.click never returned).
  const BUSY_MS = 7500;
  const page = await homePage();
  try {
    await page.evaluate(busyMs => {
      document.body.innerHTML = "<button id=busy>busy</button>";
      document.getElementById("busy").addEventListener("click", () => {
        window.__clicked = true;
        const end = Date.now() + busyMs;
        while (Date.now() < end) {}
      });
    }, BUSY_MS);
    const start = Date.now();
    const e = await page.click("#busy", { timeout: 1000 }).then(() => null, err => err);
    const took = Date.now() - start;
    assert.equal(e?.code, "ZEN_PAGE_UNRESPONSIVE", `the call failed: ${e?.message}`);
    assert.match(e.message, /page\.click: the page hasn't returned from the input after \d+ms, past the call's deadline: its script may be busy/);
    assert.equal(e.data?.mayHaveLateEffects, true);
    assert.equal(e.data?.prompt, false);
    // The deadline (1000 ms) plus 5000 ms, while the page is still busy.
    assert.ok(took >= 5900 && took < BUSY_MS - 200, `it failed 5 s past the deadline, before the page came back: ${took} ms`);
    await h.sleep(Math.max(0, BUSY_MS - took + 300));
    assert.equal(await page.evaluate(() => window.__clicked), true, "the click had gone out");
  } finally {
    await page.close().catch(() => {});
  }
});

test("a refusal at an add-on's frame doesn't name the add-on's URL, whose host is its id in this profile", { timeout: 60_000 }, async () => {
  // The observe layer's add-on checks: a page that frames an add-on's page, as a
  // password manager's inline menu.
  const dir = mkdtempSync(join(tmpdir(), "zenius-input-addon-"));
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      manifest_version: 2,
      name: "zenius input frame probe",
      version: "1.0",
      browser_specific_settings: { gecko: { id: "input-frame-probe@zenius.test" } },
      web_accessible_resources: ["frame.html"],
    })
  );
  writeFileSync(join(dir, "frame.html"), `<!doctype html><body style="margin:0;background:#0f0"><input id="inner"></body>`);
  let addon = null;
  try {
    addon = await h.call("dev.evalChrome", {
      arg: dir,
      code: `const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
        const d = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
        d.initWithPath(arg);
        const a = await AddonManager.installTemporaryAddon(d);
        return { id: a.id, host: WebExtensionPolicy.getByID(a.id).mozExtensionHostname };`,
    });
    const page = await homePage();
    await page.evaluate(
      src => {
        document.body.innerHTML = `<input id="outer" style="position:absolute;left:10px;top:10px"><iframe id="menu" src="${src}" style="position:absolute;left:10px;top:60px;width:300px;height:100px;border:0"></iframe>`;
      },
      `moz-extension://${addon.host}/frame.html`
    );
    for (let i = 0; ; i++) {
      const shown = await h.call("dev.evalChrome", {
        arg: { space: page.spaceId, page: page.label },
        code: `return ctx.resolvePage(arg).browser.browsingContext.children.some(c => c.currentWindowGlobal?.documentURI?.spec.startsWith("moz-extension:"))`,
      });
      if (shown) {
        break;
      }
      assert.ok(i < 100, "the add-on's frame loaded");
      await h.sleep(100);
    }
    const noUrl = (e, what) => {
      assert.equal(e.code, "ZEN_PAGE_NOT_WEB_CONTENT", `${what}: ${e.message ?? e}`);
      assert.match(e.message, /an add-on's/, what);
      assert.ok(!e.message.includes(addon.host) && !e.message.includes("moz-extension"), `${what}: ${e.message}`);
      assert.ok(!JSON.stringify(e.data ?? {}).includes(addon.host), `${what}: ${JSON.stringify(e.data)}`);
    };
    // A point in the frame.
    noUrl(await outcome(page.mouse.click(60, 100)), "page.mouse.click at the frame");
    // Keys once a Tab took focus into the frame.
    await page.click("#outer");
    await outcome(page.keyboard.press("Tab"));
    noUrl(await outcome(page.keyboard.type("x")), "keys in the frame");
  } finally {
    if (addon) {
      await h.call("dev.evalChrome", {
        arg: addon.id,
        code: `const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
          await (await AddonManager.getAddonByID(arg))?.uninstall();
          return true;`,
      });
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a covered target's error names what covers it and the point, as position gives one: position picks a point it doesn't cover, and force acts there anyway, where the cover takes the event", async () => {
  const page = await homePage();
  await page.evaluate(() => {
    const add = (id, css, tag = "div") => {
      const d = Object.assign(document.createElement(tag), { id, textContent: id });
      d.style.cssText = css;
      document.body.append(d);
      return d;
    };
    // The target is 200 x 80; the cover takes its middle, not its left end.
    add("ctarget", "position:fixed;left:100px;top:100px;width:200px;height:80px;z-index:5;border:0;padding:0", "button");
    add("ccover", "position:fixed;left:150px;top:100px;width:100px;height:80px;z-index:10");
    // A drag whose source's middle is covered.
    add("dsource", "position:fixed;left:100px;top:240px;width:80px;height:80px;z-index:5");
    add("dtarget", "position:fixed;left:300px;top:240px;width:80px;height:80px;z-index:5");
    add("dcover", "position:fixed;left:120px;top:260px;width:40px;height:40px;z-index:10");
    window.__events = [];
    for (const type of ["click", "mouseover", "mousedown"]) {
      document.addEventListener(type, e => window.__events.push(`${type}:${e.target.id}`));
    }
  });
  const events = () => page.evaluate(() => window.__events.splice(0));
  const failed = promise => promise.then(() => null, e => e);

  const click = await failed(page.click("#ctarget", { timeout: 500 }));
  assert.equal(click?.code, "ZEN_NOT_ACTIONABLE", click?.message);
  assert.deepEqual(click.data && { reason: click.data.reason, cover: click.data.cover, position: click.data.position, end: click.data.end }, {
    reason: "covered",
    cover: '<div id="ccover">',
    position: { x: 100, y: 40 },
    end: undefined,
  });
  assert.match(click.message, /<div id="ccover"> intercepts pointer events at the element's point \(100, 40\) from its top left; the element is 200 x 80/);
  assert.ok(!(await events()).includes("click:ctarget"), "the covered click reached nothing");

  await page.click("#ctarget", { position: { x: 20, y: 40 } });
  assert.ok((await events()).includes("click:ctarget"), "a point the cover doesn't reach takes the click");
  await page.click("#ctarget", { force: true });
  const forced = await events();
  assert.ok(forced.includes("click:ccover") && !forced.includes("click:ctarget"), `forced, the cover takes it, as a user's click: ${forced}`);

  const hover = await failed(page.hover("#ctarget", { timeout: 500 }));
  assert.equal(hover?.data?.reason, "covered", hover?.message);
  assert.deepEqual(hover.data.position, { x: 100, y: 40 });

  const drag = await failed(page.dragAndDrop("#dsource", "#dtarget", { timeout: 500 }));
  assert.equal(drag?.code, "ZEN_NOT_ACTIONABLE", drag?.message);
  assert.deepEqual([drag.data?.cover, drag.data?.end, drag.data?.position], ['<div id="dcover">', "source", { x: 40, y: 40 }]);
  assert.match(drag.message, /at the source's point \(40, 40\) from its top left; the source is 80 x 80/);
  await events();
  await page.dragAndDrop("#dsource", "#dtarget", { sourcePosition: { x: 5, y: 5 } });
  assert.ok((await events()).includes("mousedown:dsource"), "a source point the cover doesn't reach takes the press");
});

test("a target the page cut off from the pointer says so: pointer-events none on it or an ancestor, never the dialog it's in as a cover", async () => {
  const page = await homePage();
  await page.evaluate(() => {
    // As a sharing dialog may leave its people list after a send: the list's
    // scroll container takes pointer-events: none, and its rows and buttons
    // inherit it, so the hit test finds the dialog behind them.
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="pdialog" role="dialog" aria-modal="true" aria-label="Share this page"
            style="position:fixed;left:50px;top:50px;width:400px;height:300px;z-index:20;background:#fff">
         <div id="plist" role="list" style="pointer-events:none;height:200px;overflow:auto">
           <div role="listitem"><button id="pcopy" style="width:200px;height:40px;border:0;padding:0">Copy link</button></div>
         </div>
       </div>`
    );
    window.__clicks = [];
    document.addEventListener("click", e => window.__clicks.push(e.target.id || e.target.localName));
  });
  const clicks = () => page.evaluate(() => window.__clicks.splice(0));
  const failed = promise => promise.then(() => null, e => e);

  const click = await failed(page.click("#pcopy", { timeout: 500 }));
  assert.equal(click?.code, "ZEN_NOT_ACTIONABLE", click?.message);
  assert.deepEqual(
    click.data && { reason: click.data.reason, noPointerEvents: click.data.noPointerEvents, cover: click.data.cover, position: click.data.position },
    { reason: "no_pointer_events", noPointerEvents: '<div id="plist" role="list">', cover: 'dialog "Share this page"', position: { x: 100, y: 20 } }
  );
  assert.match(
    click.message,
    /the element takes no pointer events: the page set pointer-events: none on its ancestor <div id="plist" role="list">, so input at its point \(100, 20\) from its top left reaches dialog "Share this page"; the element is 200 x 40/
  );
  assert.doesNotMatch(click.message, /intercepts pointer events/);
  // Forced, the click lands behind it, as a user's would.
  await page.click("#pcopy", { force: true });
  assert.ok(!(await clicks()).includes("pcopy"), "a forced click reaches what's behind");

  // Set on the target itself.
  await page.evaluate(() => {
    document.getElementById("plist").style.pointerEvents = "";
    document.getElementById("pcopy").style.pointerEvents = "none";
  });
  const own = await failed(page.hover("#pcopy", { timeout: 500 }));
  assert.equal(own?.data?.reason, "no_pointer_events", own?.message);
  assert.equal(own.data.noPointerEvents, '<button id="pcopy">');
  assert.match(own.message, /the page set pointer-events: none on it, so input/);

  // Once the page turns it back on, the click goes through.
  await page.evaluate(() => {
    document.getElementById("pcopy").style.pointerEvents = "";
  });
  await page.click("#pcopy");
  assert.ok((await clicks()).includes("pcopy"), "the click reaches the button");
});

test("a page's words in a cover's name never change the reason: a covered target stays covered", async () => {
  const page = await homePage();
  await page.evaluate(() => {
    // A name that holds another reason's words: a match over the message
    // would read "disabled" here.
    document.body.insertAdjacentHTML(
      "beforeend",
      `<button id="rtarget" style="position:fixed;left:100px;top:100px;width:200px;height:80px;z-index:5;border:0;padding:0">Pay</button>
       <div role="dialog" aria-label="Your card is disabled" style="position:fixed;left:80px;top:80px;width:260px;height:140px;z-index:10;background:#fff"></div>`
    );
  });
  const covered = await page.click("#rtarget", { timeout: 500 }).then(() => null, e => e);
  assert.equal(covered?.code, "ZEN_NOT_ACTIONABLE", covered?.message);
  assert.match(covered.message, /dialog "Your card is disabled" intercepts pointer events/);
  assert.equal(covered.data.reason, "covered");
  assert.equal(covered.data.focusHint, undefined, "no disabled control's hint");
});

test("a page's words in the name of the ancestor that set pointer-events: none never change the reason", async () => {
  const page = await homePage();
  await page.evaluate(() => {
    // A role is a token list, quoted as written: a match over the message
    // would read "detached" here.
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="roff" role="row is not connected" style="pointer-events:none;position:fixed;left:100px;top:300px">
         <button id="rinner" style="width:120px;height:40px;border:0;padding:0">Copy</button>
       </div>`
    );
  });
  const off = await page.click("#rinner", { timeout: 500 }).then(() => null, e => e);
  assert.equal(off?.code, "ZEN_NOT_ACTIONABLE", off?.message);
  assert.match(off.message, /pointer-events: none on its ancestor <div id="roff" role="row is not connected">/);
  assert.equal(off.data.reason, "no_pointer_events");
});
