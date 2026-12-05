// A node:test reporter that sums each test file's time: the durations of its
// top-level tests, so not its file-level hooks. It writes one JSON object, a
// line, per file: {"file": "<path from the checkout's root>", "ms": <time>}.
//
// test-all adds it beside the spec reporter for the suites it splits into
// shards (tests/lib/node-test.sh, node_test_reporters), and
// scripts/lib/test-times.mjs folds its lines into tests/lib/test-times.json,
// the times tests/lib/shard.mjs balances the shards by.
import { realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export default async function* fileTimes(source) {
  /** @type {Map<string, number>} */
  const ms = new Map();
  for await (const { type, data } of source) {
    if ((type === "test:pass" || type === "test:fail") && data?.nesting === 0 && typeof data.file === "string") {
      const d = Number(data.details?.duration_ms);
      ms.set(data.file, (ms.get(data.file) ?? 0) + (Number.isFinite(d) && d > 0 ? d : 0));
    }
  }
  for (const [file, total] of ms) {
    let path = resolve(file.startsWith("file:") ? fileURLToPath(file) : file);
    try {
      // As ROOT is: the real path, through a link such as the Mac's /tmp.
      path = realpathSync(path);
    } catch {}
    yield `${JSON.stringify({ file: relative(ROOT, path).split(sep).join("/"), ms: Math.round(total) })}\n`;
  }
}
