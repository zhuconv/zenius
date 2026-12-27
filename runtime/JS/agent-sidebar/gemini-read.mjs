// agy's PreToolUse hook for a file read (read_file) in the sidebar's Gemini
// sessions. zenius's Gemini home names it in its hooks.json, inside a
// command that allows the read for one answer alone (workspace.sys.mjs,
// geminiHooks). It runs under node, outside Zen. It stays in zenius's
// installed code, out of every agent's folder:
//   node gemini-read.mjs <zenius's Gemini folders>, with agy's call on stdin
//
// It prints "inside" when the file lies in the session's own folder, and
// nothing otherwise: the command refuses on anything else, a crash, a missing
// node or a late word included. So whatever it can't place is refused:
//  - input it can't read, or in a shape agy 1.6 doesn't send;
//  - a session's folder that isn't one zenius gives a Gemini session, which
//    are <its argument>/work and <its argument>/chat/<chat>;
//  - a relative path or a URL, a missing file, a folder, and a path whose
//    `..` or link leads out of the folder.
//
// Files are told apart by what is on the disk, not by the letters of their
// paths: a Mac's disk doesn't tell Paper.pdf from paper.pdf.
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize } from "node:path";

// A disk that hangs: end by itself, even where the command that would end it
// at 7 s is gone, or knows only a wrapper that started this node. By a signal,
// as an exit waits for the file system calls that hang.
setTimeout(() => process.kill(process.pid, "SIGKILL"), 5000).unref();

/** What a path leads to on the disk, links followed. */
async function entry(path) {
  const { dev, ino } = await stat(path, { bigint: true });
  return `${dev}:${ino}`;
}

async function same(a, b) {
  try {
    return (await entry(a)) === (await entry(b));
  } catch {
    return false;
  }
}

/** Whether what a path leads to lies in `folder`, at any depth. */
async function lies(path, folder) {
  for (let at = await realpath(path); at !== dirname(at); ) {
    at = dirname(at);
    if (await same(at, folder)) {
      return true;
    }
  }
  return false;
}

try {
  const folders = process.argv[2];
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    text += chunk;
  }
  const { toolCall, workspacePaths } = JSON.parse(text);
  // agy names the file in Path alone, and the session's folder first, before
  // its process's (workspace.sys.mjs, processFolder).
  const { Path: file, ...others } = toolCall.args;
  const own = workspacePaths[0];
  if ([folders, file, own].some(path => typeof path !== "string" || !isAbsolute(path)) || Object.keys(others).some(key => /path|file|uri|url|dir/i.test(key))) {
    throw new Error("not a read zenius knows");
  }
  const ours = (await same(own, join(folders, "work"))) || (await same(dirname(await realpath(own)), join(folders, "chat")));
  // agy may take `..` out of a path before it opens it, or leave it to the
  // disk, which follows a link first: the file must lie inside either way.
  const inside = (await lies(file, own)) && (await lies(normalize(file), own));
  if (ours && inside && (await stat(file)).isFile()) {
    process.stdout.write("inside\n");
  }
} catch {
  // Refused.
}
