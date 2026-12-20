// uploads.* methods (the input layer): the answer to a Work task's upload
// card, across calls (input/attachupload.sys.mjs; PROTOCOL "Uploads"). A
// script's page.setInputFiles or filechooser.setFiles with `attachments`
// shows the card in the agent sidebar and waits for the user's click for a
// while; past that, ZEN_UPLOAD_PENDING, and this waits on. It only waits:
// no method answers a card, which only the user's click on it does.

import { ZenError } from "chrome://userscripts/content/zenius/modules/errors.sys.mjs";
import { waitForUpload, waitOf } from "chrome://userscripts/content/zenius/input/attachupload.sys.mjs";

/** How long uploads.wait waits for an open card, unless it says. */
const WAIT_DEFAULT_MS = 50000;

export const access = {
  "uploads.wait": "none",
};

export const i5 = {
  "uploads.wait": "none",
};

export const methods = {
  // {space, upload?, timeout?} → {upload, state: "open"|"settled"|"none",
  // outcome?, files?, host?, frameOf?, detail?}. An open card is waited on
  // for at most `timeout` ms, and still "open" after; a settled one that no
  // call reported gives its answer at once; "none" when the task has
  // neither.
  "uploads.wait": async (ctx, params) => {
    const rec = ctx.resolveSpace(params);
    if (params.upload !== undefined && params.upload !== null && (typeof params.upload !== "string" || !/^u\d{1,9}$/.test(params.upload))) {
      throw new ZenError("ZEN_INVALID_ARGUMENT", "uploads.wait: upload must be the id ZEN_UPLOAD_PENDING gave (data.upload)");
    }
    const timeout = waitOf(params.timeout, "uploads.wait", WAIT_DEFAULT_MS);
    return waitForUpload(ctx, rec, { upload: params.upload ?? null, timeout });
  },
};
