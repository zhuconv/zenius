// The files a Work task's questions attached, kept as attached for the
// task's uploads (docs/agent-sidebar.md, "Attachments a Work script
// uploads"; issue #13, the user's pick C). The agent reads an attachment as
// content: an image scaled down, a PDF's or a text file's text
// (attachments.mjs). A script of its task may name one to upload it, and
// the runtime puts these bytes into the page after the user's click on the
// card (AgentService.askUpload, zenius's input/attachupload.sys.mjs).
//
// They go in <profile>/zenius-attachments, never in the working folder or
// any folder a sandboxed CLI is granted: the launcher grants the working
// folder and its own run folder, and the profile is under the home folder,
// which neither bwrap's binds nor sandbox-exec's profile open. One file per
// attachment, named by a random id and never by the user's name for it,
// mode 0600 in a 0700 folder, created exclusively. No zenius method gives
// out their bytes or their path.
//
// They go when their task ends, when its chat is archived, removed or
// started over, when the user takes a file off a draft, and at quit; a
// start removes what an earlier run left (sweepKept). AgentService decides
// when; this module only keeps and removes. Removal never follows a link,
// and acts only in a folder of zenius's own, as the upload folder's does
// (zenius's input/filechooser.sys.mjs).

/** An attachment's most bytes: the panel's own limit (attachments.mjs's MAX_FILE_BYTES). */
export const KEEP_MAX_BYTES = 50 * 1024 * 1024;
const ROOT_NAME = "zenius-attachments";
// A file's bytes go to disk this many at a time: an attachment of 50 MB is
// never held whole.
const CHUNK_BYTES = 4 * 1024 * 1024;

/** id → {id, owner, path, name, type, size, lastModified}: the files kept now. */
const kept = new Map();
/** Settles once an earlier run's files are gone; a keep waits for it. */
let swept = null;
let quitObserver = null;

/** Where the kept files go: in the profile, which no sandboxed CLI reads. */
export function keptRoot() {
  return PathUtils.join(PathUtils.profileDir, ROOT_NAME);
}

function localFile(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file;
}

/**
 * "own" while the root is a folder of zenius's own, "absent" when nothing is
 * there, and "foreign" for anything else in its place, a link included.
 * Removal acts only on "own".
 */
function rootState(root = keptRoot()) {
  try {
    const f = localFile(root);
    return f.isSymlink() ? "foreign" : f.isDirectory() ? "own" : "foreign";
  } catch (e) {
    return e.result === Cr.NS_ERROR_FILE_NOT_FOUND ? "absent" : "foreign";
  }
}

async function readyRoot() {
  const root = keptRoot();
  await IOUtils.makeDirectory(root, { createAncestors: false, ignoreExisting: true, permissions: 0o700 });
  if (rootState(root) !== "own") {
    throw new Error(`${root} isn't a folder of zenius's own`);
  }
  await IOUtils.setPermissions(root, 0o700);
  return root;
}

/** Remove a kept file: only one directly in the root, while the root is zenius's own. */
function removeFile(path) {
  const root = keptRoot();
  if (PathUtils.parent(path) !== root || rootState(root) !== "own") {
    return Promise.resolve();
  }
  return IOUtils.remove(path, { ignoreAbsent: true }).catch(e => console.warn("[agent-sidebar] couldn't remove a kept attachment", e));
}

/**
 * Remove what an earlier run left in the root: a crash's files, or a quit's
 * that didn't finish. Once a run, at the sidebar's start; every keep waits
 * for it, so it never meets this run's own.
 *
 * @returns {Promise<void>}
 */
export function sweepKept() {
  swept ??= sweep();
  return swept;
}

/** The sweep itself: what's in the root and isn't one of this run's files goes. */
async function sweep() {
  const root = keptRoot();
  const state = rootState(root);
  if (state !== "own") {
    if (state === "foreign") {
      console.warn(`[agent-sidebar] left ${root} alone: it isn't a folder of zenius's own`);
    }
    return;
  }
  let children = [];
  try {
    children = await IOUtils.getChildren(root, { ignoreAbsent: true });
  } catch (e) {
    console.warn(`[agent-sidebar] couldn't list ${root} for leftovers`, e);
  }
  const ours = new Set([...kept.values()].map(entry => entry.path));
  for (const path of children) {
    if (!ours.has(path)) {
      await IOUtils.remove(path, { recursive: true, ignoreAbsent: true }).catch(e => console.warn("[agent-sidebar] couldn't remove a leftover attachment", e));
    }
  }
}

/** For tests: the start's sweep again, as the next start would run it, sparing this run's files. */
export const keptTestHooks = { sweep };

function watchQuit() {
  if (quitObserver) {
    return;
  }
  quitObserver = {
    observe() {
      for (const entry of [...kept.values()]) {
        kept.delete(entry.id);
        removeFile(entry.path);
      }
    },
  };
  Services.obs.addObserver(quitObserver, "quit-application");
}

/**
 * Keep `source`'s bytes, as attached, for `owner`, a Work chat's uid.
 *
 * @param {string} owner
 * @param {Blob|Uint8Array} source  the panel's File, or the phone's image's bytes
 * @param {{name: string, type?: string, lastModified?: number}} meta
 * @returns {Promise<{id: string, size: number}>}
 */
export async function keepFile(owner, source, { name, type = "", lastModified = Date.now() } = {}) {
  const bytes = ArrayBuffer.isView(source) ? source : null;
  const size = bytes ? bytes.byteLength : Number(source?.size);
  if (!Number.isFinite(size) || size > KEEP_MAX_BYTES) {
    throw new Error(`an attachment keeps at most ${KEEP_MAX_BYTES} bytes`);
  }
  await sweepKept();
  watchQuit();
  const root = await readyRoot();
  const id = Services.uuid.generateUUID().toString().slice(1, -1).replaceAll("-", "");
  const path = PathUtils.join(root, id);
  try {
    if (bytes) {
      // "create" fails on anything already there, a link included.
      await IOUtils.write(path, bytes, { mode: "create" });
    } else {
      let at = 0;
      do {
        const chunk = new Uint8Array(await source.slice(at, at + CHUNK_BYTES).arrayBuffer());
        await IOUtils.write(path, chunk, { mode: at ? "append" : "create" });
        at += CHUNK_BYTES;
      } while (at < size);
    }
    await IOUtils.setPermissions(path, 0o600);
  } catch (e) {
    await removeFile(path);
    throw e;
  }
  kept.set(id, { id, owner: String(owner), path, name: String(name || "file"), type: String(type || ""), size, lastModified: Number(lastModified) || Date.now() });
  return { id, size };
}

/** A kept file's record, or null once it's gone. */
export function keptFile(id) {
  return kept.get(id) ?? null;
}

/** Remove these kept files. */
export function dropKept(ids) {
  for (const id of ids ?? []) {
    const entry = kept.get(id);
    if (entry) {
      kept.delete(id);
      removeFile(entry.path);
    }
  }
}

/** Remove every file kept for `owner`, a Work chat's uid, but those in `except`. */
export function dropOwner(owner, except = new Set()) {
  dropKept([...kept.values()].filter(entry => entry.owner === owner && !except.has(entry.id)).map(entry => entry.id));
}

/** For tests: the files kept now, as {id, owner, path, name, size}. */
export function keptFiles() {
  return [...kept.values()].map(({ id, owner, path, name, size }) => ({ id, owner, path, name, size }));
}
