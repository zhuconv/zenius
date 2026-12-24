// What zenius asks GitHub about its own releases, and how: the latest release
// once a day (updatecheck.sys.mjs), and once that's a new x.y, that release
// and its two files (updateready.sys.mjs). Every request of an update goes
// out from here, and no other module names an address.
//
// A request says nothing about the user. An answer can't send zenius
// anywhere: every address is made from the version's three numbers, except
// for GitHub's one redirect from a release's file to the host that keeps it,
// which is followed to that host only.

import { clearTimeout, setTimeout } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

const RELEASES = "https://api.github.com/repos/zhuconv/zenius/releases";
const DOWNLOADS = "https://github.com/zhuconv/zenius/releases/download";
/** The host that keeps the files, where a download's address redirects. */
const KEEPER = "https://release-assets.githubusercontent.com";
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** An answer's most bytes. GitHub's for v0.3.0 has about 10 KB. */
const MAX_ANSWER = 1024 * 1024;
/** A file's most bytes. v0.3.0's package has 1.5 MB. */
const MAX_FILE = 64 * 1024 * 1024;

/** x.y.z, each part 0 or 1 to 9999 without a leading zero. */
const VERSION_RE = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
export const isVersion = text => typeof text === "string" && VERSION_RE.test(text);

/** Compares x.y.z versions as numbers: negative, zero or positive. */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pa[i] - pb[i];
    }
  }
  return 0;
}

/**
 * Compares the series, x.y, of two versions or series as numbers: negative,
 * zero or positive.
 */
export function compareSeries(a, b) {
  const [ax, ay] = a.split(".").map(Number);
  const [bx, by] = b.split(".").map(Number);
  return ax - bx || ay - by;
}

/** A release's files by their exact names, as scripts/release.sh names them. */
export const INSTALLER = "install.sh";
export const packageOf = version => `zenius-${version}.tar.gz`;

/**
 * Where to ask. A dev profile never gets GitHub's addresses: it asks the
 * server its pref names, over http on this machine, or no one. That server
 * stands in for GitHub's three hosts, with "localhost" as the one that keeps
 * the files, so a test can redirect there and elsewhere.
 *
 * @typedef {{latest: string, tag: (version: string) => string, file: (version: string, name: string) => string, keeper: string}} Source
 * @param {boolean} dev  whether this is a dev profile
 * @param {string} devURL  the dev pref's value: the stand-in for the latest release's address
 * @returns {Source|null}
 */
export function updateSource(dev, devURL) {
  if (!dev) {
    return {
      latest: `${RELEASES}/latest`,
      tag: version => `${RELEASES}/tags/v${version}`,
      file: (version, name) => `${DOWNLOADS}/v${version}/${name}`,
      keeper: KEEPER,
    };
  }
  const url = URL.parse(devURL);
  if (url?.protocol !== "http:" || !LOOPBACK.has(url.hostname)) {
    return null;
  }
  const keeper = new URL(url);
  keeper.hostname = "localhost";
  return {
    latest: url.href,
    tag: version => new URL(`tags/v${version}`, url).href,
    file: (version, name) => new URL(`/zhuconv/zenius/releases/download/v${version}/${name}`, url).href,
    keeper: keeper.origin,
  };
}

/**
 * The latest release's version. Throws without a good answer.
 *
 * @typedef {{timeoutMs: number, stop?: AbortSignal}} Limits  how long a request may take, and what ends it sooner
 * @param {Source} source
 * @param {Limits} limits
 * @returns {Promise<string>}
 */
export async function latestVersion(source, limits) {
  const version = versionIn(await ask(source.latest, limits));
  if (!version) {
    throw new Error("it names no release of zenius's");
  }
  return version;
}

/**
 * What GitHub says of one release's two files: each one's name, size and
 * SHA-256. Throws unless the release is published under exactly that tag and
 * has both.
 *
 * @typedef {{name: string, size: number, sha256: string}} ReleaseFile
 * @param {Source} source
 * @param {string} version
 * @param {Limits} limits
 * @returns {Promise<{installer: ReleaseFile, package: ReleaseFile}>}
 */
export async function releaseFiles(source, version, limits) {
  const release = await ask(source.tag(version), limits);
  if (versionIn(release) !== version) {
    throw new Error(`it's no published release with the tag v${version}`);
  }
  const file = name => {
    const found = Array.isArray(release.assets) ? release.assets.filter(asset => asset?.name === name) : [];
    const [{ state, size, digest, browser_download_url: url } = {}] = found;
    const sha256 = typeof digest === "string" ? digest.match(/^sha256:([0-9a-f]{64})$/)?.[1] : null;
    if (found.length !== 1 || state !== "uploaded" || url !== source.file(version, name) || !sha256) {
      throw new Error(`v${version} has no ${name} with a SHA-256`);
    }
    if (!Number.isInteger(size) || size <= 0 || size > MAX_FILE) {
      throw new Error(`v${version}'s ${name} can't have ${size} bytes`);
    }
    return { name, size, sha256 };
  };
  return { installer: file(INSTALLER), package: file(packageOf(version)) };
}

/**
 * One file of a release: exactly as many bytes as the release says, or it
 * throws. Its SHA-256 is the caller's to check.
 *
 * @param {Source} source
 * @param {string} version
 * @param {ReleaseFile} file
 * @param {Limits} limits
 * @returns {Promise<Uint8Array>}
 */
export function download(source, version, { name, size }, limits) {
  return limited(limits, async signal => {
    const address = source.file(version, name);
    let response = await get(address, "*/*", signal, "manual");
    if (response.type === "opaqueredirect") {
      const to = URL.parse(response.cloneUnfiltered().headers.get("location") ?? "", address);
      if (to?.origin !== source.keeper) {
        throw new Error(`${name}: a redirect to ${to?.origin ?? "no address"}, which isn't where GitHub keeps files`);
      }
      response = await get(to.href, "*/*", signal, "error");
    }
    if (response.status !== 200) {
      throw new Error(`${name}: HTTP ${response.status}`);
    }
    const bytes = await bytesOf(response, size);
    if (bytes.length !== size) {
      throw new Error(`${name} has ${bytes.length} bytes, not the ${size} its release says`);
    }
    return bytes;
  });
}

/** The JSON at `address`. Throws unless it comes whole, in time, with status 200. */
function ask(address, limits) {
  return limited(limits, async signal => {
    const response = await get(address, "application/vnd.github+json", signal, "error");
    if (response.status !== 200) {
      throw new Error(`HTTP ${response.status}`);
    }
    return JSON.parse(new TextDecoder().decode(await bytesOf(response, MAX_ANSWER)));
  });
}

/** The version a release's answer names, or null: only a published one whose tag is v<x>.<y>.<z>. */
function versionIn(release) {
  const tag = release?.tag_name;
  if (typeof tag !== "string" || !tag.startsWith("v") || release.draft !== false || release.prerelease !== false) {
    return null;
  }
  return isVersion(tag.slice(1)) ? tag.slice(1) : null;
}

/** One GET, with no cookie, referrer or cache, and zenius's own words where Gecko would send the user's. */
function get(address, accept, signal, redirect) {
  return fetch(address, {
    headers: {
      Accept: accept,
      "User-Agent": "zenius",
      // Gecko would send the user's own languages.
      "Accept-Language": "*",
    },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect,
    cache: "no-store",
    signal,
  });
}

/** Runs `work` with a signal that ends its requests: in time, when `stop` does, and once it's over. */
async function limited({ timeoutMs, stop }, work) {
  const requests = new AbortController();
  const end = () => requests.abort();
  if (stop?.aborted) {
    end();
  }
  stop?.addEventListener("abort", end);
  const timer = setTimeout(end, timeoutMs);
  try {
    return await work(requests.signal);
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener("abort", end);
    // Closes the connection of an answer that wasn't read to its end.
    end();
  }
}

/** A response's body. Throws once it's longer than `max` bytes, without reading on. */
async function bytesOf(response, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > max) {
      throw new Error(`the answer is over ${max} bytes`);
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}
