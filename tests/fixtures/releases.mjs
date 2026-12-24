// GitHub as a server of the test's own gives it, for zenius's updates
// (modules/updatesource.sys.mjs): the latest release, a release by its tag,
// and a release's two files, which it redirects to a second host as GitHub
// does. A dev profile asks only the server that its pref
// zenius.dev.updateCheckURL names, on this machine, so no test reaches
// GitHub. The server keeps each request it gets, with its method, path,
// headers and time.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { gzipSync } from "node:zlib";

/** The paths GitHub answers at: its API's two, and a file's. */
export const LATEST_PATH = "/repos/zhuconv/zenius/releases/latest";
export const tagPath = version => `/repos/zhuconv/zenius/releases/tags/v${version}`;
export const filePath = (version, name) => `/zhuconv/zenius/releases/download/v${version}/${name}`;
/** Where the second host keeps it. GitHub's address there is signed, and lasts an hour. */
export const keptPath = (version, name) => `/kept/v${version}/${name}?sig=mock`;

export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

/** GitHub's own answer for v0.3.0, with its body cut and its author made up. */
const ANSWER = JSON.parse(readFileSync(new URL("./releases-latest.json", import.meta.url), "utf8"));

/**
 * GitHub's answer once `version` is zenius's latest release.
 *
 * @param {string} version  x.y.z
 * @param {object} [changes]  fields to change in it; undefined leaves one out
 */
export function release(version, changes = {}) {
  return {
    ...ANSWER,
    tag_name: `v${version}`,
    name: `zen(ius) ${version}`,
    html_url: `https://github.com/zhuconv/zenius/releases/tag/v${version}`,
    ...changes,
  };
}

/** A gzipped ustar of these files, their text by path, as scripts/release.sh packs one; at `level` 0, its size goes by theirs alone. */
export function pack(files, { level } = {}) {
  const blocks = [];
  for (const [path, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    const put = (at, field) => header.write(field, at, "latin1");
    put(0, path);
    put(100, "0000644\0");
    put(108, "0000000\0");
    put(116, "0000000\0");
    put(124, `${body.length.toString(8).padStart(11, "0")}\0`);
    put(136, "00000000000\0");
    put(148, " ".repeat(8));
    put(156, "0");
    put(257, "ustar\0" + "00");
    put(148, `${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]), { level });
}

/**
 * A mock release's update script, which Zen's quit starts with its job's path.
 * It notes in the file "helpers" of the job's home how it was started, and once
 * that Zen has ended it notes that too: tests/core/update-lib.mjs reads both.
 * Its job stays there too, as <run>.job. It installs nothing, and ends by
 * itself after a minute.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.waits]  false where Zen doesn't end: it's over with its first note
 */
export const updateHelper = ({ waits = true } = {}) =>
  [
    "#!/bin/bash",
    "JOB_FORMAT=1",
    "job=$1",
    'of() { sed -n "s/^$1=//p" "$job"; }',
    "run=$(of run) zen=${3:-$(of pid)} group=$(ps -o pgid= -p $$)",
    `note() { printf '%s\\n' "$*" >>"$(of home)/helpers"; }`,
    'cat "$job" >"$(of home)/$run.job"',
    'note "$run started: $# $$ $PPID ${group// /} $(umask) ${2:-install} $zen"',
    ...(waits
      ? [
          "for ((i = 0; i < 600; i++)); do",
          `  case $(ps -o stat= -p "$zen") in ''|*Z*) note "$run saw Zen end"; break ;; esac`,
          "  sleep 0.1",
          "done",
        ]
      : []),
    "",
  ].join("\n");

/**
 * A mock release's two files, by their names. They hold the lines zenius reads
 * in them, and install nothing: a script of theirs that's run leaves a file
 * beside itself, its own name with ".ran" after it, or, for the update's
 * script, the notes above.
 *
 * @param {string} version
 * @param {object} [changes]
 * @param {Record<string, string|null>} [changes.inside]  the package's files to change, by their path in it; null leaves one out
 * @param {(script: string) => string} [changes.installer]  changes install.sh
 * @param {number} [changes.level]  pack()'s
 * @param {Buffer} [changes.pkg]  the package itself, in place of a packed one
 * @returns {Record<string, Buffer>}
 */
export function releaseFiles(version, { inside = {}, installer = script => script, level, pkg = null } = {}) {
  const files = {
    RELEASE: `version=${version}\ncommit=0123456\n`,
    "scripts/install-cli.sh": '#!/usr/bin/env bash\nSANDBOX_NODE_MAJOR=24\n: >"$0.ran"\n',
    "scripts/update-helper.sh": updateHelper(),
    ...inside,
  };
  pkg ??= pack(Object.fromEntries(Object.entries(files).flatMap(([path, text]) => (text === null ? [] : [[`zenius-${version}/${path}`, text]]))), { level });
  const script = `#!/usr/bin/env bash\nmain() {\n\nVERSION='${version}'\nURL=\${ZENIUS_RELEASE_URL:-'none'}\nSHA256='${sha256(pkg)}'\n: >"$0.ran"\n}\nmain\n`;
  return { "install.sh": Buffer.from(installer(script)), [`zenius-${version}.tar.gz`]: pkg };
}

/** Sends `body`, as JSON unless it's text. */
export function send(res, status, body) {
  // The API's own answers set no cookie. This one does, as GitHub's pages do, so a test sees that zenius keeps none.
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "set-cookie": "api=1; Path=/" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

/**
 * Starts the server, on 127.0.0.1 alone. What it answers can be changed, for
 * each with an object, or with a function (req, res) that answers itself, or
 * returns false for the usual answer:
 * - `answer`: at LATEST_PATH, the latest release;
 * - `tag`: a release by its tag, by default with its two files;
 * - `file`, `kept`: a file's address, by default a redirect to the second
 *   host, and there the file's bytes.
 * `files` holds each version's files, mock ones unless a test puts its own.
 * The second host is "localhost", and only this server's own port.
 * /page is a page that sets the cookie who=me. Any other path answers as a
 * new release would, and counts as a request too.
 */
export async function startReleases() {
  const mock = {
    /** @type {{method: string, path: string, headers: Record<string, string>, at: number}[]} */
    requests: [],
    /** The Cookie header of each load of /page. */
    pageCookies: [],
    /** @type {Map<string, Record<string, Buffer>>} */
    files: new Map(),
    base: "",
    /** The second host's. */
    keeper: "",
    /** What a dev profile's zenius.dev.updateCheckURL is set to. */
    url: "",
    /** Everything as GitHub has it, with 0.3.0 the latest. */
    reset() {
      Object.assign(mock, { answer: release("0.3.0"), tag: null, file: null, kept: null });
      mock.files.clear();
      mock.requests.length = 0;
    },
    filesOf(version) {
      if (!mock.files.has(version)) {
        mock.files.set(version, releaseFiles(version));
      }
      return mock.files.get(version);
    },
    /** GitHub's answer for a release's tag. */
    released(version, changes = {}) {
      const assets = Object.entries(mock.filesOf(version)).map(([name, bytes]) => ({
        ...ANSWER.assets[0],
        name,
        size: bytes.length,
        digest: `sha256:${sha256(bytes)}`,
        browser_download_url: `${mock.base}${filePath(version, name)}`,
      }));
      return release(version, { assets, ...changes });
    },
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
  const VERSIONED = /^\/(?:repos\/zhuconv\/zenius\/releases\/tags|zhuconv\/zenius\/releases\/download|kept)\/v(\d+\.\d+\.\d+)(?:\/([^/?]+))?(?:\?sig=mock)?$/;
  const server = http.createServer((req, res) => {
    if (req.url === "/page") {
      mock.pageCookies.push(req.headers.cookie ?? null);
      res.writeHead(200, { "content-type": "text/html", "set-cookie": "who=me; Path=/" });
      res.end("<!doctype html><title>who</title>");
      return;
    }
    if (req.url === "/favicon.ico") {
      res.writeHead(404).end();
      return;
    }
    const headers = {};
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      headers[req.rawHeaders[i].toLowerCase()] = req.rawHeaders[i + 1];
    }
    mock.requests.push({ method: req.method, path: req.url, headers, at: Date.now() });
    const respond = (own, usual) => {
      if (own === null || (typeof own === "function" && own(req, res) === false)) {
        usual();
      } else if (typeof own !== "function") {
        send(res, 200, own);
      }
    };
    const [, version, name] = VERSIONED.exec(req.url) ?? [];
    if (req.url === LATEST_PATH) {
      respond(mock.answer, () => send(res, 200, release("0.3.0")));
    } else if (version && req.url === tagPath(version)) {
      respond(mock.tag, () => send(res, 200, mock.released(version)));
    } else if (version && name && req.url === filePath(version, name)) {
      respond(mock.file, () => res.writeHead(302, { location: `${mock.keeper}${keptPath(version, name)}`, "set-cookie": "file=1; Path=/" }).end());
    } else if (version && name && req.url === keptPath(version, name)) {
      respond(mock.kept, () => res.writeHead(200, { "content-type": "application/octet-stream", "set-cookie": "kept=1; Path=/" }).end(mock.filesOf(version)[name]));
    } else {
      send(res, 200, release("0.9.0"));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  mock.base = `http://127.0.0.1:${server.address().port}`;
  mock.keeper = `http://localhost:${server.address().port}`;
  mock.url = `${mock.base}${LATEST_PATH}`;
  mock.reset();
  return mock;
}
