// update.* (the installer's): the waiter that installs a published release at
// the user's next quit of Zen offers it here while Zen runs, and zenius puts
// its update prompt up in Zen's app menu (ui/updateprompt.sys.mjs). Only the
// release the waiter names in <home>/update/pending.json can be offered, so
// a call from anyone else shows nothing. Agents have no use for these: the
// CLI's `zenius update` is the waiter's, left out of its usage.

import { ZenError } from "chrome://userscripts/content/zenius/modules/errors.sys.mjs";
import { OfferError, updatePrompt } from "chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs";

export const access = {
  "update.offer": "none",
  "update.withdraw": "none",
};

export const i5 = {
  "update.offer": "none",
  "update.withdraw": "none",
};

export const methods = {
  // `version`: the release the waiter installs at the next quit, x.y.z.
  // `shown`: "prompt" when the doorhanger is up, or opens when the user next
  // comes to Zen; "badge" when only the badge and the app menu's row are.
  "update.offer": async (ctx, params) => {
    try {
      return { shown: await updatePrompt.offer(params?.version) };
    } catch (e) {
      if (e instanceof OfferError) {
        throw new ZenError("ZEN_INVALID_ARGUMENT", e.message);
      }
      throw e;
    }
  },
  // `removed`: whether the waiter's release was on offer. One that zenius's
  // own check offers stays.
  "update.withdraw": async () => ({ removed: updatePrompt.withdraw() }),
};
