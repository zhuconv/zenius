// A Work task's attachments in Zen's agent sidebar, as a script uploads them
// (issue #13): page.setInputFiles and fileChooser.setFiles with
// { attachment } send names, never bytes or paths, and wait for the user's
// click on the sidebar's card within the script's limit; task.waitForUpload()
// and the MCP wait with upload: true hear the answer later. The runtime's
// side is in tests/ux/uploads-flow.test.mjs.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { codeHelp, nextStep } from "../src/error-guide.ts";
import { ZEN_ERROR_CODES, ZeniusError } from "../src/errors.ts";
import { taskSpace } from "../src/globals.ts";
import { uploadAnswerText } from "../src/mcp.ts";
import { Round, UPLOAD_WAIT_MARGIN_MS, UPLOAD_WAIT_MS } from "../src/round.ts";
import { withMock } from "./helpers.ts";
import { MockError } from "./mock-runtime.ts";

describe("attachment uploads", () => {
  it("page.setInputFiles({ attachment }) sends the names and a wait for the user's click, reads no file, and returns what the runtime uploaded", () =>
    withMock(async ({ mock }) => {
      const page = (await taskSpace("attachments")).page("p1");
      mock.handle("page.setInputFiles", (params) => ({ upload: "u1", uploaded: params.attachments, host: "visa.example" }));
      const one = await page.setInputFiles("#photo", { attachment: "passport.jpg" });
      assert.deepEqual(mock.requests.at(-1)!.params, { space: page.spaceId, page: "p1", target: "#photo", attachments: ["passport.jpg"], timeout: UPLOAD_WAIT_MS });
      assert.deepEqual([(one as any).uploaded, (one as any).host], [["passport.jpg"], "visa.example"]);
      await page.setInputFiles("#docs", { attachment: ["cv.pdf", "letter.pdf"], timeout: 5000 });
      assert.deepEqual(mock.requests.at(-1)!.params.attachments, ["cv.pdf", "letter.pdf"]);
      assert.equal(mock.requests.at(-1)!.params.timeout, 5000);
      assert.equal(mock.requests.at(-1)!.params.files, undefined, "no bytes go with the names");
    }));

  it("refuses a malformed { attachment } before anything is sent", () =>
    withMock(async ({ mock }) => {
      const page = (await taskSpace("attachments")).page("p1");
      const sent = mock.requests.length;
      const cases: Array<[unknown, RegExp]> = [
        [{ attachment: "" }, /takes an attachment's name, or a list of 1 to 20 names/],
        [{ attachment: [] }, /takes an attachment's name, or a list of 1 to 20 names/],
        [{ attachment: Array.from({ length: 21 }, (_, i) => `f${i}.txt`) }, /a list of 1 to 20 names/],
        [{ attachment: ["a.txt", 7] }, /takes an attachment's name/],
        [{ attachment: ["a.txt", "a.txt"] }, /names an attachment twice/],
        [{ attachment: "a.txt", timeout: -1 }, /\{ timeout \} must be a number of ms/],
        [{ attachment: "a.txt", path: "/tmp/a.txt" }, /unknown field: path/],
      ];
      for (const [value, message] of cases) {
        await assert.rejects(() => page.setInputFiles("#f", value as any), (error: Error) => message.test(error.message), JSON.stringify(value));
      }
      assert.equal(mock.requests.length, sent);
    }));

  it("fileChooser.setFiles({ attachment }) answers the chooser by names, once: the user's click answers it whether or not the call still waits", () =>
    withMock(async ({ mock }) => {
      const page = (await taskSpace("attachments")).page("p1");
      mock.handle("page.waitForEvent", () => ({ chooser: "c7", multiple: false }));
      mock.handle("filechooser.setFiles", (params) => ({ upload: "u2", uploaded: params.attachments }));
      const chooser = await page.waitForFileChooser();
      await chooser.setFiles({ attachment: "cv.pdf" });
      assert.deepEqual(mock.requests.at(-1)!.method, "filechooser.setFiles");
      assert.deepEqual(mock.requests.at(-1)!.params, { chooser: "c7", attachments: ["cv.pdf"], timeout: UPLOAD_WAIT_MS });
      await assert.rejects(() => chooser.setFiles({ attachment: "cv.pdf" }), /already handled/);
    }));

  it("a refusal before any card leaves the chooser open for another call; one after a card doesn't", () =>
    withMock(async ({ mock }) => {
      const page = (await taskSpace("attachments")).page("p1");
      mock.handle("page.waitForEvent", () => ({ chooser: "c8", multiple: false }));
      const answers: Array<() => unknown> = [
        () => {
          throw new MockError("ZEN_ATTACHMENT_NOT_FOUND", "the task has no attachment named cv.pdf", { attachments: ["CV.pdf"] });
        },
        () => {
          throw new MockError("ZEN_UPLOAD_REFUSED", "Not uploaded: the user said Don't upload.", { reason: "declined", upload: "u3" });
        },
      ];
      mock.handle("filechooser.setFiles", () => answers.shift()!());
      const chooser = await page.waitForFileChooser();
      await assert.rejects(() => chooser.setFiles({ attachment: "cv.pdf" }), (error: ZeniusError) => error.code === "ZEN_ATTACHMENT_NOT_FOUND");
      await assert.rejects(() => chooser.setFiles({ attachment: "CV.pdf" }), (error: ZeniusError) => error.code === "ZEN_UPLOAD_REFUSED");
      assert.deepEqual(
        mock.requests.filter((r) => r.method === "filechooser.setFiles").map((r) => r.params.attachments),
        [["cv.pdf"], ["CV.pdf"]],
      );
      await assert.rejects(() => chooser.setFiles({ attachment: "CV.pdf" }), /already handled/);
    }));

  it("an upload's wait fits the script's limit: the timeout asked, else 30 s, and never past the limit less 5 s", () => {
    const outside = new Round({ client: {} as any });
    assert.equal(outside.uploadWaitMs(), UPLOAD_WAIT_MS);
    assert.equal(outside.uploadWaitMs(90_000), 90_000);
    const now = Date.now();
    const script = new Round({ client: {} as any, deadline: now + 20_000 });
    const clamped = script.uploadWaitMs(60_000);
    assert.ok(clamped <= 20_000 - UPLOAD_WAIT_MARGIN_MS && clamped > 20_000 - UPLOAD_WAIT_MARGIN_MS - 1000, String(clamped));
    assert.equal(script.uploadWaitMs(1000), 1000);
    assert.equal(new Round({ client: {} as any, deadline: now + 1000 }).uploadWaitMs(), 0, "a limit already within the margin waits no more");
  });

  it("task.waitForUpload() gives the user's answer, says none without a card, and throws ZEN_TIMEOUT with the card's id while it stays open", () =>
    withMock(async ({ mock }) => {
      const task = await taskSpace("attachments");
      let state: Record<string, unknown> = { upload: "u3", state: "settled", outcome: "uploaded", files: ["cv.pdf"], host: "jobs.example", frameOf: "careers.example" };
      mock.handle("uploads.wait", () => state);
      assert.deepEqual(await task.waitForUpload({ upload: "u3", timeout: 1000 }), {
        upload: "u3",
        outcome: "uploaded",
        files: ["cv.pdf"],
        host: "jobs.example",
        frameOf: "careers.example",
      });
      assert.deepEqual(mock.requests.at(-1)!.params, { space: task.id, upload: "u3", timeout: 1000 });
      await task.waitForUpload();
      assert.equal(mock.requests.at(-1)!.params.timeout, 50_000, "50 s by default");
      state = { upload: null, state: "none" };
      assert.deepEqual(await task.waitForUpload(), { upload: null, outcome: "none", files: [] });
      state = { upload: "u4", state: "open", files: ["cv.pdf"], host: "jobs.example" };
      await assert.rejects(
        () => task.waitForUpload({ timeout: 2000 }),
        (error: ZeniusError) =>
          error.code === "ZEN_TIMEOUT" &&
          error.data?.upload === "u4" &&
          error.message ===
            "task.waitForUpload: the user hasn't answered the upload card in 2 s\nThe card stays open: call task.waitForUpload() again, or end the script and call wait with upload: true.",
      );
    }));

  it("the error guide knows the three codes, and adds nothing to a message that already says what to do", () => {
    for (const code of ["ZEN_ATTACHMENT_NOT_FOUND", "ZEN_UPLOAD_PENDING", "ZEN_UPLOAD_REFUSED"]) {
      assert.ok(ZEN_ERROR_CODES.includes(code), code);
      assert.ok(codeHelp(code), code);
    }
    assert.equal(
      nextStep("ZEN_UPLOAD_PENDING", "page.setInputFiles: the user hasn't answered the upload card yet (30 s): it stays open. End the script, then call wait with upload: true for the user's answer"),
      undefined,
    );
    assert.equal(nextStep("ZEN_UPLOAD_REFUSED", "page.setInputFiles: Not uploaded: the user said Don't upload.", { reason: "declined" }), undefined);
    assert.match(nextStep("ZEN_ATTACHMENT_NOT_FOUND", 'page.setInputFiles: no attachment named "x.pdf"', { attachments: ["cv.pdf"] })!, /^Use a name from error\.attachments/);
  });

  it("the agent's words for each answer: what went where, or why nothing did", () => {
    const answer = (outcome: string, more = {}) => uploadAnswerText({ upload: "u1", outcome: outcome as any, files: ["cv.pdf", "photo.jpg"], host: "jobs.example", ...more });
    assert.equal(answer("uploaded"), 'The user clicked Upload: zenius put "cv.pdf", "photo.jpg" in the file input on jobs.example. Read the page again and go on.');
    assert.equal(answer("declined"), "The user said Don't upload, so nothing was uploaded. Go on without it, or ask them; don't ask to upload it again unless they say so.");
    assert.equal(answer("page_code"), "Nothing was uploaded: your own code ran in that page; reload it, then upload before you run code there.");
    assert.equal(answer("failed", { detail: "the file input is disabled now" }), "Nothing was uploaded: the upload failed (the file input is disabled now).");
    assert.equal(uploadAnswerText({ upload: null, outcome: "none", files: [] }), "No upload card is open in this task.");
    for (const outcome of ["stopped", "ended", "quit", "page_changed", "closed", "chooser_gone"]) {
      assert.match(answer(outcome), /^Nothing was uploaded: \S.*\.$/, outcome);
      assert.doesNotMatch(answer(outcome), /the upload failed/, outcome);
    }
  });
});
