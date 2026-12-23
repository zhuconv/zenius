// The agent's look at its page, through Work's own zenius server as the
// sidebar runs it (work-server.mjs), called over its stdio as an agent's
// client calls it: look_at_page returns its text, then an image block whose
// bytes are the picture, for each area. The text's own words lead back to the
// page: a point of the image, put through them, is where a click hits the
// square seen there. Nothing writes a file. The runtime's call, its bounds and
// refusals are tests/observe/look.test.mjs's.
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { CARD, DECODE, SQUARES, startLookPages } from "../fixtures/look-page.mjs";
import { scratchHome } from "../lib/scratch-home.mjs";
import { chrome, h, run, startSidebar, stopSidebar, useMock } from "./sidebar-lib.mjs";
import { workServer } from "./work-server.mjs";

let pages;
let cliHome;
let uid;
let mcp;

before(async () => {
  await startSidebar();
  await useMock();
  pages = await startLookPages();
  cliHome = scratchHome("ux-look");
  uid = await chrome(`
    await S.openPanel();
    const g = win.ucAgentSidebar;
    g.setMode("work");
    return (await g.newTask()).uid;
  `);
  mcp = workServer({ home: cliHome.home, uid, name: "look-mcp.test.mjs" });
  await mcp.start();
  // The agent's first call starts its task, as in a new Work chat.
  const opened = await mcp.tool("open", { url: `${pages.base}/squares`, task: `Look ${run}` });
  assert.equal(opened.isError, false, opened.text);
});

after(async () => {
  await mcp?.tool("finish", {}).catch(() => {});
  mcp?.close();
  await chrome(
    `const A = win.ucAgentSidebar.AgentService;
    const conv = A.tasks.get(arg);
    if (conv) A.removeTask(conv);
    return true;`,
    uid
  ).catch(() => {});
  cliHome?.remove();
  await pages?.close();
  await stopSidebar();
});

/** Every file under a folder, with its size and time: what a write would change. */
const files = dir =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => {
      const { size, mtimeMs } = statSync(join(e.parentPath, e.name));
      return `${join(e.parentPath, e.name)} ${size} ${mtimeMs}`;
    })
    .sort();

/** A tool call that must succeed, as the text it returned. */
async function ok(name, args) {
  const { text, isError } = await mcp.tool(name, args);
  assert.equal(isError, false, text);
  return text;
}
/** The page's title, which says the square a click hit. */
const title = () => ok("evaluate", { code: "() => document.title" }).then(text => JSON.parse(text.split("\n").at(-1)));

/**
 * One look: its text and its image, decoded, which are all it returned.
 * Nothing is written, in the working folder or the server's temporary one.
 */
async function look(args) {
  const before = [files(mcp.work), files(mcp.box)];
  const { content, isError, text } = await mcp.tool("look_at_page", args);
  assert.equal(isError, false, text);
  assert.deepEqual([files(mcp.work), files(mcp.box)], before, "no file");
  assert.deepEqual(content.map(c => c.type), ["text", "image"]);
  const [, image] = content;
  assert.deepEqual(Object.keys(image).sort(), ["data", "mimeType", "type"]);
  const bytes = Buffer.from(image.data, "base64");
  assert.equal(bytes.subarray(1, 4).toString("latin1"), "PNG");
  const decoded = await chrome(DECODE, { base64: image.data, mimeType: image.mimeType });
  assert.match(text, new RegExp(`\\nIt's ${decoded.width} x ${decoded.height} px: 1 image px = [\\d.]+ CSS px\\.`));
  console.log(`[look] ${text.split("\n")[0]}: ${/shows .*?: (.*?) from/.exec(text)[1]}, ${decoded.width}x${decoded.height} px, k ${/= ([\d.]+) CSS/.exec(text)[1]}, ${image.mimeType}, ${bytes.length} bytes`);
  return { text, lines: text.split("\n"), ...decoded };
}

/** What the text makes of an image's point: its "k*x + 40" worked out. */
const worked = (words, at) =>
  words.split(", ").map((w, i) => {
    const [, k = "1", sign = "+", offset = "0"] = new RegExp(`^(?:([\\d.]+)\\*)?${"xy"[i]}(?: ([-+]) (\\d+))?$`).exec(w) ?? assert.fail(`not a formula: ${w}`);
    return Number(k) * at["xy"[i]] + Number(`${sign}${offset}`);
  });

test("what's in view: the text says the tab, the area, the scale and the points, and a script's mouse at the view's point hits the square seen there", async () => {
  await ok("evaluate", { code: "() => scrollTo(0, 1300)" });
  const seen = await look({});
  const { w, h: height } = await h.call("page.info", { space: await space(), page: "p1" });
  assert.equal(seen.lines[0], "Look at the page");
  assert.equal(seen.lines[1], `p1: Squares — ${pages.base}/squares`);
  assert.equal(seen.lines[2], `The image shows what's in view: ${w} x ${height} CSS px from (0, 1300) of the page, which is scrolled to (0, 1300).`);
  const [, onPage, inView] = /^The image's point \(x, y\) is \((.*?)\) of the page, and \((.*?)\) of the view, where a script's page\.mouse clicks\.$/.exec(seen.lines[4]);
  const point = seen.squares.blue;
  assert.deepEqual(worked(onPage, point).map(Math.round), [SQUARES.blue.x + 20, SQUARES.blue.y + 20]);
  const [x, y] = worked(inView, point);
  await ok("script", { purpose: "Click the square", code: `await page.mouse.click(${x}, ${y})` });
  assert.equal(await title(), "hit blue");
});

/** The task's space, by the server's own first call. */
const space = () => h.call("spaces.list").then(({ taskSpaces }) => taskSpaces.find(s => s.name === `Look ${run}`).id);

test("an element: click takes the square's point in its image as position, by the text's words", async () => {
  const seen = await look({ element: "Card", target: "#card" });
  assert.equal(seen.lines[0], 'Look at "Card"');
  assert.match(seen.lines[2], new RegExp(`^The image shows the element: ${CARD.w} x ${CARD.h} CSS px from \\(${CARD.x}, ${CARD.y}\\) of the page`));
  const [, x, y] = /^For click, hover and drag on this element, the image's point \(x, y\) is position: \{ x: (.*?), y: (.*?) \}\.$/.exec(seen.lines[4]);
  const [px, py] = worked(`${x}, ${y}`, seen.squares.cyan);
  await ok("click", { element: "Card", target: "#card", position: { x: px, y: py } });
  assert.equal(await title(), "hit cyan");
});

test("a part of the page and the whole page: their squares are where the text says", async () => {
  const rect = { x: 850, y: 2560, width: 140, height: 120 };
  const part = await look({ rect });
  assert.equal(part.lines[0], "Look at part of the page");
  assert.match(part.lines[2], /^The image shows that part: 140 x 120 CSS px from \(850, 2560\) of the page/);
  const whole = await look({ full: true });
  assert.equal(whole.lines[0], "Look at the whole page");
  assert.match(whole.lines[2], /^The image shows the whole page: \d+ x 3000 CSS px from \(0, 0\) of the page/);
  for (const [seen, colors] of [[part, ["magenta"]], [whole, Object.keys(SQUARES)]]) {
    const [, onPage] = /is \((.*?)\) of the page/.exec(seen.lines[4]);
    for (const color of colors) {
      const [x, y] = worked(onPage, seen.squares[color]);
      assert.ok(Math.abs(x - SQUARES[color].x - 20) <= 2 && Math.abs(y - SQUARES[color].y - 20) <= 2, `${color} at ${x}, ${y}`);
    }
  }
});

test("a long page says to look at its parts, and a noisy one comes as a JPEG within the bytes a client passes on", async () => {
  await ok("goto", { url: `${pages.base}/tall?h=9000` });
  const { content } = await mcp.tool("look_at_page", { full: true });
  assert.equal(content[0].text.split("\n").at(-1), "This small, text is hard to read: look at parts of the page with rect.");
  await ok("goto", { url: `${pages.base}/noise` });
  const noisy = await mcp.tool("look_at_page", {});
  const bytes = Buffer.from(noisy.content[1].data, "base64");
  assert.equal(noisy.content[1].mimeType, "image/jpeg");
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  assert.ok(bytes.length > 300_000 && bytes.length <= 500_000, `${bytes.length} bytes`);
  await ok("goto", { url: `${pages.base}/squares` });
});

test("what it refuses, with no image: a tab outside the task, an element that isn't there, two areas, and the page while the user has the task", async () => {
  const refused = async args => {
    const { content, text, isError } = await mcp.tool("look_at_page", args);
    assert.equal(isError, true, text);
    assert.deepEqual(content.map(c => c.type), ["text"]);
    return text;
  };
  assert.match(await refused({ page: "p9" }), /^Look at the page failed\.\nZEN_PAGE_NOT_FOUND: /);
  // The tab a call names is the one later calls go on with, for every tool.
  assert.match(await refused({ element: "Receipt", target: "#receipt", page: "p1" }), /^Look at "Receipt" failed\.\nZEN_SELECTOR_NOT_FOUND: /);
  assert.match(await refused({ full: true, rect: { x: 0, y: 0, width: 10, height: 10 } }), /^Look at part of the page failed\.\nlook at one thing at a time: /);
  await h.call("spaces.handOff", { space: await space() });
  try {
    assert.match(await refused({}), /^Look at the page failed\.\nZEN_TASK_SPACE_USER_IN_CONTROL: /);
  } finally {
    await h.call("spaces.takeOver", { space: await space() });
  }
  await look({});
});

test("Work's agent is offered it after read_page, as a tool that only reads", async () => {
  const { result } = await mcp.request("tools/list", {});
  const names = result.tools.map(t => t.name);
  assert.equal(names[names.indexOf("read_page") + 1], "look_at_page");
  const tool = result.tools.find(t => t.name === "look_at_page");
  assert.equal(tool.title, "Look at page");
  assert.equal(tool.annotations.readOnlyHint, true);
});
