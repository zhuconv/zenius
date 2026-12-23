// Pages of colored squares at known CSS positions, for the tests of the
// agent's look at a page (page.look, and zenius mcp's look_at_page): a test
// finds a square in the image, and checks the look says where it is.
//
// One loopback server under two names, 127.0.0.1 and localhost: two sites, so
// a frame from the other one runs in a process of its own.
import http from "node:http";
import * as L from "../../sdk/src/limits.ts";

/** page.look's limits, as zenius mcp sends them. */
export const LIMITS = {
  edge: L.LOOK_MAX_EDGE,
  tokens: L.LOOK_MAX_TOKENS,
  square: L.LOOK_TOKEN_PX,
  bytes: L.LOOK_MAX_BYTES,
  qualities: L.LOOK_JPEG_QUALITIES,
  shrink: L.LOOK_SHRINK,
};

/** A square's side, in CSS px. */
export const SIDE = 40;
/** The squares of /squares by color: the page's CSS px of their top left. */
export const SQUARES = {
  red: { x: 100, y: 120 },
  lime: { x: 700, y: 500 },
  blue: { x: 300, y: 1500 },
  magenta: { x: 900, y: 2600 },
};
/** The page's size, larger than any test's view one way, and the elements a test looks at, with a colored square `at` that offset in each. */
export const PAGE = { width: 1000, height: 3000 };
export const CARD = { x: 200, y: 600, w: 300, h: 160, color: "cyan", at: { x: 220, y: 100 } };
/** Two frames, of this site and of the other: their borders' top left, the border and padding around their view, and its size. */
export const FRAMES = { near: { x: 560, y: 900 }, far: { x: 560, y: 1900 } };
export const FRAME = { edge: 8, w: 300, h: 200 };
/** What /inner, the frames' page, holds, in its own CSS px; it's 800 px tall. */
export const TILE = { x: 40, y: 50, w: 160, h: 90, color: "yellow", at: { x: 110, y: 30 } };
export const HALF = { x: 220, y: 150, w: 60, h: 100, color: "orange", at: { x: 10, y: 5 } };
export const LOW = { x: 40, y: 500, w: 100, h: 50 };
/** A list that scrolls, scrolled by a row: its box, a row's height, and how many. */
export const LIST = { x: 60, y: 1000, w: 200, h: 120, row: 50, rows: 12, scrolled: 50 };

/**
 * /clipped: a list that holds a frame taller than itself, scrolled over it,
 * and what /parts, the frame's page, has in its own CSS px: PART, whose top
 * half the list shows, and AWAY, which it has scrolled out. Where the rest of
 * them would be, the page is red.
 */
export const PANE = { x: 50, y: 400, w: 300, h: 150, inside: 400, scrolled: 200 };
export const PART = { x: 0, y: 300, w: 300, h: 100 };
export const AWAY = { x: 0, y: 10, w: 300, h: 100 };

const RGB = {
  red: [255, 0, 0],
  lime: [0, 255, 0],
  blue: [0, 0, 255],
  magenta: [255, 0, 255],
  cyan: [0, 255, 255],
  yellow: [255, 255, 0],
  orange: [255, 128, 0],
};

const box = ({ x, y, w = SIDE, h = SIDE }) => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
/** A click on a square says which in the page's title: "hit red". */
const square = (color, at, id = "") => `<div ${id && `id="${id}"`} onclick="document.title='hit ${color}'" style="${box(at)};background:rgb(${RGB[color]})"></div>`;
/** An element with its square in it, 30 px wide. */
const holder = (id, e) => `<div id="${id}" title="${id}" style="${box(e)};background:#eee">${square(e.color, { ...e.at, w: 30, h: 30 })}</div>`;
/** A frame that fills what holds it, across. */
const FILL = "display:block;width:100%;border:0";
const html = (title, body, style = "") =>
  `<!doctype html><html style="scrollbar-width:none"><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font:16px sans-serif}${style}</style>${body}`;

const pages = {
  "/squares": () =>
    html(
      "Squares",
      `<div style="position:relative;width:${PAGE.width}px;height:${PAGE.height}px">` +
        Object.entries(SQUARES)
          .map(([color, at]) => square(color, at, color))
          .join("") +
        holder("card", CARD) +
        Object.entries(FRAMES)
          .map(([id, at]) => `<iframe id="${id}" src="${id === "far" ? "FAR" : ""}/inner" style="${box({ ...at, w: FRAME.w, h: FRAME.h })};border:5px solid #888;padding:3px;box-sizing:content-box"></iframe>`)
          .join("") +
        // Placed by a box around it, so the list clips what it holds but isn't what an absolute element in it goes by.
        `<div style="${box(LIST)}"><div id="list" title="list" style="height:${LIST.h}px;overflow:auto;scrollbar-width:none"><div id="rows" title="rows">` +
        Array.from({ length: LIST.rows }, (_, i) => `<div id="row${i}" title="row ${i}" style="height:${LIST.row}px;background:rgb(${20 * i},90,${255 - 20 * i})"></div>`).join("") +
        `</div></div></div>` +
        `<div id="gone" title="gone" style="display:none">gone</div><div id="flat" title="flat" style="height:0"></div><div id="unseen" title="unseen" style="visibility:hidden">unseen</div>` +
        `<a id="skip" title="skip" href="#x" style="position:absolute;left:-9999px;top:0">Skip</a></div>` +
        `<script>document.getElementById("list").scrollTop = ${LIST.scrolled};</script>`
    ),
  // `frame`: /parts is of this site, of the other one, or in a frame of the
  // list's frame. Beside the list, a carousel whose second slide, a frame, is
  // out of its view (overflow: hidden, so nothing scrolls it).
  "/clipped": q => {
    const parts = { near: "/parts", far: "FAR/parts", deep: "/deep" }[q.get("frame")];
    const red = at => `<div style="${box(at)};background:rgb(${RGB.red})"></div>`;
    const slides = { x: 400, y: PANE.y, w: 200, h: 100 };
    return html(
      "Clipped",
      `<div style="position:relative;width:1000px;height:3000px">` +
        red({ x: 0, y: 0, w: 1000, h: PANE.y }) +
        red({ x: 0, y: PANE.y + PANE.h, w: 1000, h: 400 }) +
        `<div id="pane" style="${box(PANE)};overflow:auto;scrollbar-width:none"><iframe src="${parts}" style="${FILL};height:${PANE.inside}px"></iframe></div>` +
        `<div style="${box(slides)};overflow:hidden"><div style="display:flex;width:400px"><div style="width:200px">Slide 1</div><iframe src="/slide" style="width:200px;height:100px;border:0"></iframe></div></div>` +
        red({ ...slides, x: slides.x + slides.w }) +
        `</div><script>document.getElementById("pane").scrollTop = ${PANE.scrolled};</script>`
    );
  },
  "/parts": () => {
    const part = (id, at, color) => `<div id="${id}" title="${id}" style="${box(at)};background:rgb(${RGB[color]})"></div>`;
    return html("Parts", `<div style="position:relative;height:${PANE.inside}px">${part("part", PART, "lime")}${part("away", AWAY, "blue")}</div>`);
  },
  "/deep": () => html("Deep", `<iframe src="FAR/parts" style="${FILL};height:${PANE.inside}px"></iframe>`),
  "/slide": () => html("Slide", `<div id="slid" title="slid" style="width:150px;height:50px;background:rgb(${RGB.blue})"></div>`),
  "/inner": () => html("Inner", `<div style="position:relative;height:800px">${holder("tile", TILE)}${holder("half", HALF)}<div id="low" title="low" style="${box(LOW)}">low</div></div>`),
  // Noise fills the view, or `h` px down, the same each time: PNG can't make it small.
  "/noise": q =>
    html(
      "Noise",
      `<canvas id="noise" style="display:block"></canvas><script>
        const c = document.getElementById("noise"); c.width = innerWidth; c.height = ${Number(q.get("h")) || "innerHeight"};
        const g = c.getContext("2d"), d = g.createImageData(c.width, c.height);
        for (let i = 0, s = 1; i < d.data.length; i++) { s = (s * 48271) % 2147483647; d.data[i] = i % 4 === 3 ? 255 : (s >> 8) & 255; }
        g.putImageData(d, 0, 0); document.title = "Noise drawn";
      </script>`
    ),
  // As tall as asked, for a whole page that comes out small, with a large square near its end.
  "/tall": q => {
    const h = Number(q.get("h")) || 9000;
    return html("Tall", `<div style="position:relative;height:${h}px;background:#eee"><div style="${box({ x: 100, y: h - 2000, w: 1000, h: 1000 })};background:rgb(${RGB.lime})"></div></div>`);
  },
  // Where a sign-in lands: with a code in its address, a sign-in result.
  "/cb": () => html("Signed in", `<p id="done">Signed in</p>`),
  "/cbframe": () => html("Host", `<p id="host">Host</p><iframe src="/cb?code=0a1b2c3d4e5f60718293&state=s"></iframe>`),
};

/** What tells an image's base64 in a text: how a PNG or a JPEG starts, or any long run of it. */
export const IMAGE_BYTES = /iVBORw0KGgo|\/9j\/4AA|[A-Za-z0-9+/]{400}/;

/** Start the pages' server: `base` and `far` are its two sites. */
export async function startLookPages() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const page = pages[url.pathname];
    res.writeHead(page ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(page ? page(url.searchParams).replaceAll('src="FAR/', `src="http://localhost:${server.address().port}/`) : "");
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    far: `http://localhost:${port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise(r => server.close(r));
    },
  };
}

/**
 * Chrome code (dev.evalChrome, with `{base64, mimeType}` as its arg) that
 * decodes an image with Gecko's own decoder: `{type, width, height, squares}`,
 * each square the middle of the image's pixels of its color, how many there
 * are, and its box. A JPEG's colors are near ones, so the match is too.
 */
export const DECODE = `
  const img = new win.Image();
  img.src = "data:" + arg.mimeType + ";base64," + arg.base64;
  await img.decode();
  const c = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const colors = Object.entries(${JSON.stringify(RGB)});
  const squares = {};
  for (let i = 0; i < d.length; i += 4) {
    for (const [name, [r, gr, b]] of colors) {
      if (Math.abs(d[i] - r) < 40 && Math.abs(d[i + 1] - gr) < 40 && Math.abs(d[i + 2] - b) < 40) {
        const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
        const s = (squares[name] ??= { n: 0, x: 0, y: 0, left: x, top: y, right: x, bottom: y });
        s.n++; s.x += x + 0.5; s.y += y + 0.5;
        s.left = Math.min(s.left, x); s.top = Math.min(s.top, y); s.right = Math.max(s.right, x); s.bottom = Math.max(s.bottom, y);
      }
    }
  }
  for (const s of Object.values(squares)) { s.x /= s.n; s.y /= s.n; }
  return { type: arg.mimeType, width: c.width, height: c.height, squares };`;
