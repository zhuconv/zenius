# Zenius wire protocol (v1)

This is the contract between the Node SDK (`sdk/`) and the browser runtime
(`runtime/`). The SDK stays thin: it validates arguments, prints help and
output, and maps each public API call to one request below. Parameter names
and semantics follow Ego's public API. Where this file says "options", it
means the options documented for that method in
`refs/ego-lite/package/ego-browser/src/public-api-schema.ts`, passed through
unchanged.

When a method's shape changes, update this file in the same commit.

## Frames

Each frame is one JSON object followed by `\n`, over the Unix socket
`~/.zenius/run/<instance>.sock`.

```jsonc
// server → client, first frame after connect
{"event": "hello", "params": {"protocol": 1, "instance": "default", "runtimeVersion": "0.3.4", "zenVersion": "1.25b"}}
// request
{"id": 7, "method": "page.click", "params": {"space": 3, "page": "p1", "target": "@21", "options": {"label": "submit form"}}}
// success
{"id": 7, "result": {"popups": [{"label": "p2"}]}}
// failure
{"id": 7, "error": {"code": "ZEN_SELECTOR_AMBIGUOUS", "message": "…", "data": {"matches": 3}}}
// event (only after events.subscribe, but for a script's scriptStopped: "Scripts")
{"event": "download", "params": {"space": 3, "page": "p1", "download": "d1", "url": "…"}}
// a result JSON can't carry
{"id": 8, "result": null, "unserializable": "NaN"}
// page code that left a page loading afresh, beside a result or an error
{"id": 10, "result": 3, "hooked": "a style sheet"}
// progress, only for a request that set "progress": true
{"id": 9, "held": true, "reason": "paused"}
{"id": 9, "held": false}
```

- Requests on one connection may run concurrently; responses carry the `id`.
  A call ends only with a frame that has `result` or `error`, except one
  its client canceled, which gets none.
- Handlers start in frame order: a request's handler has started, and
  registered any waiter, before the next frame on the connection is
  handled. So `page.waitForEvent` sent before the action that triggers the
  event catches it.
- `unserializable`: a result JSON can't carry, as text: `NaN`, `Infinity`,
  `-Infinity`, `-0`, `123n` (a BigInt) or `undefined`. `result` is then
  `null`. Inside objects such values follow JSON (`null`, `0`, `"123n"`).
- `hooked`: the agent's code in `page.evaluate` or `page.waitForFunction`
  left something in the page that zenius counts as hooked, in a document
  that wasn't before: code in the page's own realm, or a change that
  redirects what the user types next, such as a style sheet, a form or a
  field. Its value says what, in a few words. zenius then loads that page
  afresh when it's handed to the user, before the user clicks or types
  there, and at the task's end, so what the page keeps only in its memory
  is lost (SPI "The evidence flag"). It comes beside `result` or `error`, once
  per document: a later call that adds more says nothing. zenius mcp and
  the SDK say it as a notice.
- Held calls. While the user decides on a takeover prompt, a call that
  would change the page is held: it hasn't started, and its timeouts start
  at release. A request with top-level `"progress": true` gets `{id, held:
  true, reason: "paused"}`, then `{id, held: false}` at release (or just its
  final frame); a client stops its own timer while held. Other requests are
  held silently. A held call that its client cancels, or whose connection
  closes, ends without running. Ignore progress frames you don't know.
- Page budget. A request may carry top-level `"pageBudget": n`, a positive
  integer: the page budget for that request, as Ego's
  `EGO_BROWSER_PAGE_BUDGET` (the SDK sends it with every request of a
  process that set the variable). Without it, pref `zenius.pageBudget`,
  else 8. Any other value fails the request with `ZEN_INVALID_ARGUMENT`.
- A frame that isn't valid JSON, or has no `method`, gets an error response
  with `id: null` (or its own `id`) and `ZEN_INVALID_ARGUMENT`. An unknown
  method fails with `ZEN_UNSUPPORTED`.
- A result of `undefined` is sent as `null`.
- An absent option takes Ego's default for that method, applied in the
  runtime; the SDK passes options through and never fills defaults. Ego's
  defaults (from `refs/ego-lite/package/ego-browser/src`): `goto` and
  `reload` 15000 ms; `waitForURL`, `waitForFunction` and the other waits
  10000 ms; `setInputFiles` 10000 ms; other page actions 3000 ms; `evaluate`
  15000 ms (the runtime response timeout). Check Ego's source for any method
  not listed.
- Stopping a request. A client gives up on a request of its own with
  `calls.cancel {id}` (below), as zenius mcp does when its client cancels a
  tool call; a client that disconnects stops all of its running requests.
  A stopped request's waits end at once (`page.waitFor*`,
  `page.waitForEvent`, `spaces.waitForControl`, `feedback.propose`), its
  page code stops as when the user takes the task in mid-call, and a held
  one ends without running. An action still looking for its target ends
  without acting; one already under way finishes. A
  canceled request gets no answer, and its step in the task's steps reads
  "stopped" (SPI "Each task's steps"). Other operations are bounded by
  their own `timeout`.

## Addressing

- `space`: the numeric id of a task, or of one of the user's workspaces
  (`ownership: "user"`).
- `page`: a label (`"p1"`), for managed pages.
- `tab`: an internal tab id from `tabs.list`, for unmanaged tabs (adopt,
  release, read-only info).
- `target`: a selector string, exactly as the agent wrote it: `@21`, `ref=21`,
  `text=…`, `loc=css:…`, `loc=role:…`, `loc=href:…`, `xpath=…`, raw CSS, or the
  Playwright subset. It is parsed in the runtime.

## Methods

### Browser and profiles

| Method | Params | Result |
|---|---|---|
| `browser.version` | none | `{zenVersion, runtimeVersion, updateAvailable: false, install}`; `install` is `{commit, installedAt}` from the `chrome/JS/zenius/install.json` this runtime was loaded with (read at startup), or null on a profile `scripts/install.sh` didn't fill (SPI "Install layout") |
| `browser.health` | none | `{ok, windows, spaces, pid, webdriver, strayAgentsSpaces, dnsDisableIPv6, links}`; `webdriver` is a browser window's `navigator.webdriver` (true while Marionette or the Remote Agent runs; I4 wants false); `strayAgentsSpaces` is `[{uuid, name, tabs, position}]`: Spaces zenius made as its Agents Space, other than the current one, that a start left since they hold tabs or a window shows them (SPI "The Agents Space's mark"), for `zenius doctor` to list; `position` is the Space's place in Zen's Space switcher, 1 first, since two of them can share a name; `dnsDisableIPv6` is Zen's `network.dns.disableIPv6` now, the one pref `install.sh` sets (true: no IPv6 lookups, the user's choice); `links` is the link guards' report (SPI "Links with modifiers"), `{guarded, zenHandler, clickHandler}`: the actors they guard, Zen's link handler among them (null when this Zen's isn't one zenius knows) and whether Firefox's `ClickHandler` is, for `zenius doctor` to warn; null if the input layer didn't load |
| `browser.methods` | none | `{methods: [names]}`: every method this runtime registered |
| `profiles.list` | none | `{profiles: [{id, name, isDefault}]}`: `default`, plus `container-<n>` for each Zen container |

### Task spaces

| Method | Params | Result |
|---|---|---|
| `spaces.list` | none | `{taskSpaces: [{id, name, createdBy, ownership, profileId, profileName, recentTabTitles, pages?, source?, agentWaiting?, accountsToRestore?}]}`; only spaces with ownership `agent` carry `pages` (below), and only those created or claimed with a source carry `source`. A task with accounts noted and not switched back carries `accountsToRestore` (`spaces.noteAccount`). `agentWaiting: true` while a `spaces.waitForControl` waits on the space (`spaceChanged` below). `recentTabTitles` is empty for a workspace of the user's that no agent claimed: its tabs' titles are the user's (I2). A sign-in result's title there is `""` (Errors, `ZEN_SIGN_IN_PAGE`). `name`, here and in every other result, error and event of this section's methods, is the task's own, which its client gave it: a client finds its task by it, or by `id`. The user may see the task by another name, its sidebar chat's (SPI, "Ownership"), which none of these methods returns or takes. |
| `spaces.create` | `{name, profileId?, source?}` | `{id, name, ownership, profileId, pages}`, where `pages` is the live Pages as `[{label, tab, openedBy}]` (here `[{label: "p1", tab: "t…", openedBy: "agent"}]`), so the SDK has each `targetId` without a call; creates the task in the Agents Space (and the Space itself if needed) without switching any window and, as in Ego, starts it with managed page `p1` (`about:blank`). A name any task or user workspace already has fails with `ZEN_TASK_SPACE_NAME_IN_USE` (`data.spaceId`). `source` says who drives the task, for the sidebar's directory: `{terminal?, agent?, folder?, sidebar?}`, for example `{terminal: "t5x", agent: "Claude Code", folder: "zenius-eval"}`. Each of the first three is kept only when, trimmed, it's 1 to 80 characters of ASCII letters, digits, spaces and `- _ . / : @ #`. `sidebar`, the agent sidebar's conversation id, is kept only exactly as given: 1 to 64 ASCII letters, digits and `-`. Anything else is left out, and the task starts anyway. |
| `spaces.open` | `{space}` | `{id, name, ownership}`; fails unless the agent controls the space |
| `spaces.claim` | `{space, name?, client?, timeout?, source?}` | `{id, name, ownership: "agent", userPage, pages}` (`pages` as in `spaces.create`). A user Space or an ended task needs the user's Allow in the browser first: the call waits for it, up to `timeout` ms (Ego's 600000), and fails with `ZEN_TASK_SPACE_CLAIM_DENIED` on Deny or no answer. `client` is the name the client gives itself, which the prompt quotes after zenius's own words. A task handed to the user follows `spaces.takeOver`'s rules: the 10 s one and the secret step's. Tabs that aren't pages stay unmanaged until adopted; `finish()` ended the old labels, a Stop by the user didn't. `name` renames the space. |
| `spaces.takeOver` | `{space}` | `{id, name, ownership: "agent", userPage, pages, openerCut?, reloaded?, blanked?, focusEmulationOff?}` (`pages` as in `spaces.create`; the notes below). For a task handed to the user; an ended task or a user Space fails with `ZEN_TASK_SPACE_INACTIVE` (claim it instead). Fails with `ZEN_TASK_SPACE_USER_IN_CONTROL` (`data.retryAfterMs`) until 10 s after the user's last real input in the task's tabs, and so does `spaces.claim` of such a task: an agent can't take a task back while the user types. A step marked secret, by the hand-off's `secret: true` or by the user in Zen, fails both with `ZEN_TASK_SPACE_USER_IN_CONTROL` (`data.secret: true`, no `retryAfterMs`) until the user's Resume agent, which blanks it: only the user gives such a step back. A mark the user makes while the call runs fails it too, right before control would change, and the page stays theirs. |
| `spaces.handOff` | `{space, reason?, secret?}` | `{id, ownership: "agentDelegatedToUser", reloaded?}`; `reason` defaults to `manual_takeover`. The SDK's `task.handOff({reason})` and the MCP tool `hand_off` send `sign_in`, `irreversible`, `human_check` or `other`, which Zen names where the task waits for the user. Before the user gets the task, the page they see is made safe for their typing (below, "The hand-off"): `reloaded` lists the pages that loaded afresh. `secret: true` says the user's step will show a secret (an API key, a token, recovery codes): at the hand back, before the agent has control, the tab shows `about:blank` with its history gone (`blanked`, below). Fails with `ZEN_HANDOFF_REFUSED` when it can't be, and the task stays the agent's. |
| `spaces.waitForControl` | `{space, interval?, timeout?, keepNotes?}` | `{ownership: "agent", openerCut?, reloaded?, blanked?, focusEmulationOff?}` once the agent controls the space without taking control; `timeout` defaults to Ego's 600000 ms (`ZEN_TIMEOUT`); an ended task fails at once with `ZEN_TASK_SPACE_INACTIVE`. With `keepNotes: true` (`zenius wait`'s), `{space, ownership: "agent"}` alone: the hand back's notes stay for the task's next `spaces.takeOver`. Any client may wait, and while one waits the space is `agentWaiting` |
| `spaces.setState` | `{space, text}` | `{ok}`: the agent's progress text on the space (Ego's `setAgentTaskState`) |
| `spaces.noteAccount` | `{space, site, account}` or `{space, site, restored: true}` | `{site, accountsToRestore: [{site, account}]}`: the site as kept, and the task's notes now. Before the agent signs in on a site as another of the user's own accounts, it notes the account the user's tabs use there, and `restored: true` takes the note off once it has switched back. The first account noted for a site stays until then. `site` is a bare host, kept as the URL parser gives it (in lower case, punycode for a name in another script); one with a user, a port, a path, a query, a fragment, a space or an invisible character fails. `account` is one line of up to 254 characters, with something visible, no control, line break or bidi characters and no space at either end. A task holds at most 10. Each fails with `ZEN_INVALID_ARGUMENT`: the call takes no more than the UI's line at the task's end shows (agent-sidebar's `keptAccounts`). A task the agent drives, even one handed to the user. The notes stay with the task across a restart, and in the feed's entry for it (SPI.md, "The task feed"); zenius checks nothing about them. A change emits `spaceChanged {space, accountsToRestore}`. The SDK's `task.noteAccount()` and the MCP tool `note_account` send it. |
| `spaces.emulateFocus` | `{space, enabled}` | `{space, enabled}`: focus emulation for the task's pages while the agent drives them (below). Only this call turns it on. A hold and the task's end turn it off, and the hand back says so (`focusEmulationOff`). The SDK's `task.emulateFocus()` and the MCP tool `emulate_focus` send it. |
| `spaces.finish` | `{space, keep: "all" \| "none" \| [labels]}` | Ego's receipt `{spaceId, closedSpace, keptManagedLabels, closedManagedLabels, preservedUnmanagedCount}` plus `protectedTabCount` and `pendingCloseCount`, and `accountsToRestore` while notes are left (`spaces.noteAccount`). Closes the agent's pages not kept and ends the task; `"none"` keeps none, as `[]` does. A tab a window shows closes once the user leaves it: it counts in `closedManagedLabels` and `pendingCloseCount`. `closedSpace` is true when none of the task's tabs stays, as with `keep: []` and no tab of user or unknown origin. Otherwise those tabs go to the user. A claimed workspace of the user's is never removed (SPEC 3.4): there `closedSpace` is false even then, and the workspace stays listed as the user's. |

`userPage` is `{label?, tab, openedBy}` or `null`: the tab the user sees in
the space, captured in the same step as the ownership change. Calls on a
space the agent doesn't control fail with `ZEN_TASK_SPACE_USER_IN_CONTROL`
(`data.reason`) while the user has it (a handOff, a takeover, a permission
prompt, or a user Space never claimed), and with `ZEN_TASK_SPACE_INACTIVE`
after its task ended. This holds for reads too, as in Ego. The inactive
error's `data.reason` says how the task ended, when zenius knows: `stopped`
(the user stopped it in Zen), `finished` (the agent's `spaces.finish`) or
`closed` (its tabs were closed). `spaces.claim` takes a `source` as
`spaces.create` does.

The first `spaces.takeOver` or `spaces.waitForControl` (without
`keepNotes`) after a hold also reports, once, and only when there's
something to say:
- `reloaded`: the labels of the task's pages zenius loaded afresh since the
  agent last had control: at the hand-off, at the user's Take over, or at
  Resume after the user typed a secret into the page.
- `openerCut: true`: during the hold, the page the user held moved to a
  browsing context group of its own, so its `window.opener` is null and
  its opener's handle to it reads closed. A sign-in popup's message to its
  opener never arrived; start the sign-in again without a hand-off.
- `blanked`: the labels of the pages a secret step showed (the hand-off's
  `secret: true`, or the user's own mark in Zen): the tab handed off, and
  the tabs it opened while the user held it. Each now shows `about:blank`,
  with no history to go back to, also when Zen quit, crashed or restarted
  for an update meanwhile. What the browser's caches kept of the step's
  sites goes as the step is marked, nothing its tabs request after that
  goes into the HTTP cache while the user holds it, and what's left is
  gone at the hand back, or as a marked tab closes or the task ends before
  it, so a cached fetch, in this task or another, can't bring it back.
  After a restart, a step's tab a window showed at the quit is loaded by
  Zen before the runtime starts, so that load is cached: every site's
  caches clear once the runtime is up and the load is done, and again at
  the hand back.
  One that wouldn't blank isn't listed: it left the task for good, so
  it has ended for you (`pageClosed`), and it closed or is the user's. What
  the step showed is the user's: ask them for anything you need from it.
- `focusEmulationOff: true`: focus emulation was on, and the hold turned it
  off, as every hold does. Turn it on again if a page still needs it.

Focus emulation (the core): a task's tab is never the selected tab of the
user's active window, so its pages read `document.hasFocus()` as false, and
some keep a control disabled until they have focus. While a task has
`spaces.emulateFocus` on and the agent drives it:
- `document.hasFocus()` answers as in a focused tab: true in a page's top
  document, and in a frame only while the tab's focus is in it or below
  (Playwright's rule), for the page's own scripts and the agent's alike.
- Each top document gets one trusted `focus` event, at the document and
  then the window, once it's parsed (after the page's own
  `DOMContentLoaded` listeners) and at each restore from the cache, and the
  task's pages get one as emulation turns on. A listener added after that,
  as by an `evaluate()` after the load, doesn't hear it; `hasFocus()`
  answers all along.
- When the user looks at the tab and leaves it, the page hears no blur and
  no `visibilitychange` to hidden, and its `visibilityState` stays
  `visible`.

When emulation ends for a tab (`spaces.emulateFocus` off, a hold, the
task's end, or the page leaving the task), its top document hears one
trusted `blur`, at the document and then the window, as when a focused
tab loses focus, unless the tab has the real focus (the user is looking at
it). `spaces.emulateFocus` off returns once it has. A page that keeps the
real answer (below) hears none.

Some pages keep the real answer:
- an authorization request's: a top document whose URL holds a
  `client_id`, and one on an origin that a top-level load in the tab
  reached with a `client_id`, its own URL's or a redirect's, until a top
  document on another origin loads in the tab, as when the provider sends
  the user back to the site;
- the sign-in rules' device sign-in and consent pages (Errors,
  `ZEN_SIGN_IN_PAGE`), every page of Microsoft's work and school sign-in
  host, and any page whose path ends in `/device`, `/devicelogin`,
  `/deviceauth` or `/activate`, or whose host starts with `device.`;
- a frame of a challenge provider: hCaptcha, reCAPTCHA, Cloudflare's
  challenges.

Known limits: a frame in another process than its top document keeps the
real answer, and so do the browser's own focus checks: WebAuthn's,
fullscreen and pointer lock, and a service worker's `WindowClient.focused`.
A passkey request still puts the Space under user control ("Notifications
and passkeys in agent tabs", below), and the user's hold has the real
answer. CSS `:focus` doesn't match in such a tab. It's for compatibility,
not stealth: a page that looks can tell.

The hand-off (the core): the page the
user will hold is held first (the observe layer's guards keep everything else
away from it while they type), then made safe:
- The agent's page code goes first, in every process, with its listeners,
  timers and the workers it started (the observe layer's isolated world). So does
  the user's Take over, and so does the task's end. After a hand back, what
  the agent's page code kept between calls is gone.
- When the agent's code left something in its documents that outlives
  that discard (the observe layer's evidence, reason `hooked`: a script, an
  inline handler, a frame, a form or field, a style sheet and the like), it
  loads afresh, as a new GET entry in place of the current one: a POST
  result is loaded again by GET, never resubmitted. If the agent's code
  changed the page's URL in
  place (pushState, replaceState), it loads the URL from before that
  change instead, unless the site's own code has moved the page on since. The visible, ordinary fields come back filled
  as they were, and the focus goes back to its field. Passwords, card
  fields, one-time codes and hidden inputs don't come back, and a form a
  script builds may not.
- When another window of its group with such evidence shares a site with
  it, that window loads afresh in place too, first, and the page keeps its
  opener. A window the agent's code left nothing in isn't loaded afresh
  for being beside one it did.
- Filling, clicking, reading and plain text the agent's code wrote are no
  evidence: such a page is handed off as it is, the agent's values in it.
  Nor is a Safe Browsing list or the agent's own `page.flag`: the UI warns
  the user on such a page instead.
- A page the agent made (a `data:` or `blob:` URL it opened) isn't handed
  off: `ZEN_HANDOFF_REFUSED`, `data.reason:
  "agentPage"`, and the agent keeps its code. `"discardFailed"`: the
  agent's code didn't stop in every process within 10 s. `"reloadFailed"`:
  a page zenius meant to load afresh brought no new document in 15 s, or
  the page's load would have left its site, through a redirect or the
  page's own script as it loaded, both from the URL it shows and from the
  URL that brought its document, which zenius loads next (a site's router
  may show its open redirect) (the message names the page, or the URL;
  `data.offSite` is then the other site's URL, and Try again fails the same
  way); the user never holds the page while
  the old document is there, nor one that the load took to another site.
  Fields come back only into a page of the same origin. `"reachable"`: another of the task's pages could still reach
  it. `data.page` is the page's label, and `data.reloaded` names the pages
  that had already loaded afresh: what the agent's code kept there is gone.
- A leave prompt can't stop these loads: zenius clears the page's user
  activation first, and Gecko asks the user only on an activated page.

After Zen restarts or crashes, each task comes back with the tabs Zen
restored. Calls wait until the runtime has put them back. A task none of
whose tabs came back is gone: a call naming it fails at once with
`ZEN_TASK_SPACE_NOT_FOUND`, `data.reason: "not_restored"`.

### Pages and tabs

| Method | Params | Result |
|---|---|---|
| `pages.list` | `{space}` | `[{label, tab, openedBy, url, title, active, createdAt, opener}]`: managed pages; `createdAt` is epoch ms, `opener` the label of the page a popup came from (or `null`), `active` marks the page the user sees in the space. A sign-in result's `title` is `""` (Errors, `ZEN_SIGN_IN_PAGE`). |
| `tabs.list` | `{space}` | `[{label?, tab, title, url, active, openedBy}]`: every tab of the task, managed or not. That's its pages, plus released pages and tabs the user opened from its pages; for a claimed user workspace, every tab there. A sign-in result's `title` is `""`, in the user's tabs too (Errors, `ZEN_SIGN_IN_PAGE`). |
| `pages.new` | `{space, url?, options?}` | `{label, tab}`; with `url`, also runs `page.goto` with `options` before returning. Fails with `ZEN_PAGE_BUDGET_REACHED` at Ego's 8 managed pages (pref `zenius.pageBudget`). |
| `pages.adopt` | `{space, tab, as?}` | `{label, tab}`: manages a tab from `tabs.list`, keeping its origin; `as` picks the label |
| `pages.release` | `{space, page, group?}` | `{tab, openedBy}`: stops managing a page without closing it; pages the agent opened must be closed instead. A page that shares a browsing context group with other pages of the task (an opener and its popups) fails with `ZEN_PAGE_GROUP_SHARED`: once the user's, it would share a group with pages where the agent's code runs (closed groups, SPI.md's "Closed groups"). With `group: true` it releases the page and every page in its group, agent-opened ones included: `{tab, openedBy, released: [{page, tab, openedBy}]}`, the named page first. |
| `pages.close` | `{space, page}` | `{ok, deferred}`: the page ends at once. `deferred` is true when a window shows its tab, which then closes once the user leaves it. Closing the task's last tab leaves a blank one, which is the agent's and never keeps `finish()` from closing the task. |
| `pages.userPage` | `{space}` | `{label?, tab, openedBy}` or `null`: the task's tab a window shows; else the task's current Page, as in Ego: whichever came last of the page the agent made current (a new page, an acting call) and the task tab the user selected, else its first page. For a claimed workspace: its tab a window shows, else the one Zen shows when the user returns to it. |
| `page.flag` | `{space, page, reason}` | `{ok: true}`: the agent flags the page as looking like phishing or wanting what the task doesn't need. Its current top document gets the evidence reason `flagged`, with `reason` as the detail, and the UI warns the user on it. `reason` is required: one line of 1 to 200 characters once trimmed, with no control or bidi formatting character, else `ZEN_INVALID_ARGUMENT`. A page with no document yet fails with `ZEN_PAGE_NOT_FOUND`. Under the control gate, as other page methods. Per document, as all evidence: a reload or a new load starts clean. |

`tab` is a tab id such as `"t12"`, stable while the browser runs. `openedBy`
is `agent` (opened by the agent: new pages, popups, the blank tab) or
`unknown`. Labels are never reused within a task; a closed or released
label fails with `ZEN_PAGE_NOT_FOUND` saying so. After a restart, a page
Zen loaded before the runtime started (a window showed it at the quit),
which the user navigated, clicked or typed in since, or whose fields the
session refilled, leaves its task at the agent's first call on it: that
call fails with `ZEN_PAGE_NOT_FOUND`, `data.reason: "theirs"`, `data.why`
(`navigated`, `clicked` or `typed`) and `data.url`, the page's address at
the start, and later calls hear the label was released. An untouched one
loads again first; if agents can't load the URL it shows, the call fails
with `ZEN_URL_NOT_ALLOWED`, `data.reason: "before_start"`.

A tab's back-forward cache is emptied when it becomes a task's page
(`pages.adopt`, including a tab of a claimed workspace or one the user
opened from a task's page) and when it stops being one (`spaces.finish`'s
kept pages, `pages.release`, the user's Stop). Back and Forward then load
those pages afresh. The page on screen stays as it is. Within a task, Back
and Forward restore pages from the bfcache as usual.

Zen restores tabs unloaded, and the user can unload one. A `page.*` method
on such a page loads it first, as the agent's `page.goto` of the URL it
shows; `page.goto` doesn't, and `pages.close` closes it unloaded. If agents can't load that URL,
the call fails with `ZEN_URL_NOT_ALLOWED` (`data.reason: "unloaded"`,
`data.url`, `data.scheme`, `data.page`), and the page stays unloaded.

### Navigation and observation

Semantics and messages are Ego's (`page-model.ts`, `driver/page-waits.ts`).
Every `page.*` request may carry `responseTimeout` (ms; the SDK sends Ego's
`EGO_BROWSER_RESPONSE_TIMEOUT_MS`, default 15000): how long a call waits for
a pending navigation, and `page.evaluate`'s budget.

| Method | Params | Result |
|---|---|---|
| `page.goto` | `{space, page, url, options: {timeout?, waitUntil?, referer?}}` | receipt: `{}`, `{popups: [{label, targetId}]}` or `{dialog}`, plus `refused` when zenius refused something on the way (below) |
| `page.reload` | `{space, page, options: {timeout?, waitUntil?}}` | receipt |
| `page.info` | `{space, page}` | `{url, title, w, h, sx, sy, pw, ph}`, or exactly `{dialog}` while one is open; waits for a pending navigation as `page.url` does. Exactly `{url}` when the page's document isn't web content (I5): its title and metrics are the document's. A sign-in result's `title` is `""` (Errors, `ZEN_SIGN_IN_PAGE`). |
| `page.url`, `page.title` | `{space, page, poll?}` | string: the document the tab shows. As in Ego, whose renderer answers nothing until the commit, a pending navigation (after a link click, or a fresh popup's first) holds them one bounded period (`responseTimeout`), then is stopped with `ZEN_PAGE_UNRESPONSIVE`. An open dialog doesn't fail them. `page.url` with `poll: true` answers at once and never stops a navigation: the SDK's `waitForURL(predicate)` polls with it. `pages.list` and `tabs.list` show where a pending popup is going. `page.title` fails with `ZEN_SIGN_IN_PAGE` on a sign-in result. |
| `page.waitForURL` | `{space, page, matcher, options}` | `null`; matcher `{type: "glob", value, regex}` (the SDK compiles the glob, anchored) or `{type: "regex", value, flags}`. The matcher sees a URL as every frame shows it: one that carries a sign-in's code is cut at its `?` first (Errors, `ZEN_SIGN_IN_PAGE`) |
| `page.waitForLoadState` | `{space, page, state, options: {timeout?, idleMs?}}` | `null`; `domcontentloaded`, `load` or `networkidle` |
| `page.waitForSelector` | `{space, page, target, options: {timeout?, state?}}` | `true`; Ego's selector forms and refs. Looks in every frame, as Ego's resolver does: a match in the main frame wins, else the first frame (tree order) with one; a locator (`loc=`, `text=`, `css=`, or a selector using `:has-text()`: the input layer's resolver treats all of them as Ego's strict locators, so waits and actions agree) must match once in the main frame or, failing that, once across the others, else `ZEN_SELECTOR_AMBIGUOUS` with Ego's text and `data.matches`; a raw CSS or XPath selector takes the first match. A stale ref (its document is gone) fails at once with `ZEN_REF_STALE`, Ego's "Stale ref: @N; take a new snapshot", whatever the state, before the wait or when its document goes during it |
| `page.waitForFunction` | `{space, page, fn, isFunction, arg?, options: {timeout?, polling?}}` | `true`. As in Ego, a predicate that throws ends the wait with `ZEN_EVALUATION_FAILED`, except while the page is still loading (no body yet) or a navigation is under way: then the throw counts as not yet. After a navigation the next document's first poll comes `polling` ms later, as Ego's does |
| `page.waitForEvent` | `{space, page, event, options}` | popup → `{label, openedBy, targetId}`; download → `{download, url, suggestedFilename}` (a pdf.js viewer's own save gives one too, with the PDF's URL and file name; a download that starts while the tab shows a sign-in result is the user's, and resolves no wait); filechooser → `{chooser, multiple}` (the input layer's, see Actions) |
| `page.evaluate` | `{space, page, fn, isFunction, arg?}` | the value, as Chrome's returnByValue; `undefined`, functions and symbols → `null`; NaN, ±Infinity, -0 and BigInt → `unserializable`. The code runs in the agent's isolated world for the document, never in the page's own JavaScript (see below) |
| `page.fetch` | `{space, page, url, options: {timeout?, binary?, ...RequestInit}}` | `{ok, status, statusText, url, headers, body}`; with `binary: true`, `bodyBase64` in place of `body` (the SDK's `saveAs` sends it and writes the file). `options.saveAs` → `ZEN_INVALID_ARGUMENT`. A body over 50 MiB fails as Ego's fetch errors do (plain). In `headers`, the values of `cookie`, `set-cookie`, `authorization` and `proxy-authorization` read `<redacted>`, as in `page.events` |
| `page.screenshot` | `{space, page, options: {fullPage?, clip?, scale?, raw?}}` | `{mimeType: "image/png", base64}`: PNG in CSS px; `clip` in document coordinates. A shot shows what's on screen, as Ego's: the viewport and any clip wholly inside it have the page's scrollbars, and a clip that leaves the viewport is drawn from the document, without them. `options.path` → `ZEN_INVALID_ARGUMENT`: the SDK writes the file it names. `ZEN_PAGE_NOT_WEB_CONTENT` with `data.frame: true` while a frame of the page is the browser's own or an add-on's (a password manager's menu), even hidden (I5). `covered`, the count of add-on frames painted over in gray, comes with the first update, which paints over them instead of refusing. Fails with `ZEN_SIGN_IN_PAGE` while the page or any of its frames is a sign-in result. |
| `page.look` | `{space, page, target?, rect?, full?, limits: {edge, tokens, square, bytes, qualities, shrink}}` | An image for the agent itself (zenius mcp's `look_at_page`; no script call makes it), taken as `page.screenshot` is, by the same code and under the same refusals, and never by scrolling: `{mimeType, base64, width, height, k, x, y, w, h, sx, sy, element?, covered?}`. At most one of `target` (a ref or selector, resolved as an action's, but once), `rect` (`{x, y, width, height}`, document coordinates, cut to the page) and `full: true`; none is the viewport. `limits`, all required: the longer side at most `edge` px, at most `tokens` squares of `square` px, at most `bytes` bytes. The page is painted at the largest scale up to 1 px per CSS px that fits, as a PNG, else as a JPEG at each of `qualities` in turn, else again at `shrink` times the scale. Gecko paints no smaller than 0.05, so a smaller image (a page over 31,360 px tall) is that paint, shrunk, and an area over 1,310,700 px a side, more than it paints at all, is `ZEN_INVALID_ARGUMENT`. `width` and `height` are the image's, and `k` is the CSS px per image px. `x`, `y`, `w` and `h` are the area it shows, and `sx` and `sy` the page's scroll. `element` is the whole element's size (`w`, `h`) and where in it the image starts (`x`, `y`), absent when a scaled or turned frame holds it. A frame or a scrolled part of the page that hides some of the element, or of a frame that holds it, leaves only what it shows. `ZEN_NOT_ACTIONABLE` when the element is hidden, has no size or is scrolled out of what holds it. |
| `page.acceptDialog` | `{space, page, promptText?}` | `true`, or `false` when no dialog is open. A dialog of a document that isn't web content (an add-on's frame) is never the agent's (I5): no event, no answer. While the user can't see the tab it's dismissed unseen (`confirm` false, `prompt` null); when they can, Firefox shows it to them |
| `page.dismissDialog` | `{space, page}` | `true` or `false` |
| `page.events` | `{space, page}` | `[{method, params}]`, CDP-shaped, drained; the newest 10000 kept, and at most 1 MiB of them. Nothing from a document that isn't web content (I5): not its console, and not the requests it or an add-on makes in the tab. Nothing from a sign-in result or its frames either: not its console, dialogs, downloads or requests (Errors, `ZEN_SIGN_IN_PAGE`). Header values of `cookie`, `set-cookie`, `authorization` and `proxy-authorization` read `<redacted>`, both ways; their names stay. A tab the user holds (your hand-off, their Take over) gives no `Network.*` events: what it requests then is theirs. |
| `download.path` | `{download}` | `{path}`: the finished file in the working folder (below), readable only by the user. It waits for the download to finish and move there, and fails as Ego's `path()` does for a failed one. The SDK's `path()` returns it, and its `saveAs()` copies it to the path given |
| `download.saveAs` | `{download, ...}` | `ZEN_INVALID_ARGUMENT`, naming `download.path`: the runtime writes no path an agent names |
| `download.read` | `{download, ...}` | `ZEN_INVALID_ARGUMENT`, naming `download.path`: gone since finished downloads move into the working folder |
| `download.failure` | `{download}` | string or null |
| `download.cancel` | `{download}` | `{ok}`; like a mutation in the download's own task (I3): waits at a takeover prompt, and fails with `ZEN_TASK_SPACE_USER_IN_CONTROL` while the user holds the task |
| `download.delete` | `{download}` | `{ok}`; under the same control check as `download.cancel` |

- **A task's downloads are capped.** A task holds at most 50 downloads
  and 1 GiB of them at once (prefs `zenius.observe.downloads.maxCount`
  and `zenius.observe.downloads.maxMiB`). A download beyond either is
  canceled, its partial file is deleted, and `page.events` gets
  `Zenius.refused` with kind `download`. A download the agent never heard
  of starts no `Page.downloadWillBegin`, and a `page.waitForEvent`
  download wait fails with `ZEN_DOWNLOAD_FAILED` (`data.refused`). One it
  already has fails with the refusal as its `download.failure()`.
  `download.delete` makes room, and deletes the file in the working
  folder. When the task finishes, its downloads are forgotten, whoever
  received them, and their finished files stay in the working folder. If
  the user turns on Firefox's
  block of repeated downloads without a click (Zen ships it off), a
  blocked one is refused the same way, and nothing shows in the user's
  window.
- **A finished download moves into the working folder.** zenius stages
  each download in a folder of its own under the profile, out of the
  agent's reach, then moves the finished file into the working folder: the
  one `config.json` names (the installers' `--working-dir`,
  `~/zenius-files` by default), or on a dev profile
  `zenius.dev.workingFolder`. Its name is Gecko's unique one for that
  folder (`report(1).pdf` when `report.pdf` is there), made exclusively,
  so nothing there is replaced, and only the user can read it. On another
  volume it's copied, with macOS's quarantine and where-from marks. It
  stays until `download.delete` or the user deletes it: a download
  forgotten when its script's connection closes, or its task finishes,
  keeps its file. With no working folder to use (one its rules refuse;
  none when `ZENIUS_HOME` isn't `~/.zenius` and holds no `config.json`;
  or one that changed since Zen started), each download fails with the
  reason, and nothing is saved.
- **A download whose folder changed is refused the same way.** zenius keeps
  downloads in a folder of its own under the profile. If a link stands in
  place of that folder, of a download's folder or of its file, the
  download is refused ("the folder it keeps downloads in had changed …"):
  a new one before it starts, a finished one before it moves.
  Nothing is read or written through the link. So is one the browser began
  outside that folder ("the browser began it outside the folder zenius
  keeps downloads in …"); starting it again works.
- `data.plain: true` marks what Ego throws as a plain `Error` without a
  code: `page.goto failed: …`, reload and wait timeouts, page exceptions
  (`JavaScript evaluation failed …`), fetch and download failures. The SDK
  throws those the same way.
- While a navigation is pending, a call that needs the page waits up to
  `responseTimeout` for its commit, then stops it and fails with
  `ZEN_PAGE_UNRESPONSIVE` (`data.stopped`, `data.currentUrl`), or for
  `page.evaluate` `ZEN_PAGE_EVALUATION_TIMED_OUT` with `data.stopped`.
  While a JavaScript dialog is open, such calls fail at once with
  `ZEN_PAGE_DIALOG_OPENED`.
- `page.evaluate`'s script is stopped after `responseTimeout - 1000` ms (at
  least 1000). Its timeout error has Ego's `executionStopped`,
  `mayHaveLateEffects` and `pageResponsive`. The world's own hook stops it,
  in the call or in a callback the call left running then, loops that call
  no built-in included; a callback that starts later still runs (Ego's late
  effects). Outside a call, a callback may run 1 s at once.
- The isolated world: one sandbox per
  document, kept across calls, that shares only the page's DOM. A page
  global the world can't see throws a ReferenceError naming it, and the call
  fails with `ZEN_PAGE_GLOBAL_HIDDEN`. Routes into the page's own JavaScript
  (string timers, another window's timers, `javascript:` URLs, location
  setters other than `window.location`, the page's `eval` and `Function`,
  script elements) run there. Since what they leave outlives the world, they
  mark the page with evidence (`hooked`; SPI, "The evidence flag"), and the
  user's defenses then apply to it. The world has the page's guards. The clipboard
  is the Space's, as for the page. A passkey request from the world is
  refused (`NotAllowedError`, a `deviceAccess` refusal), while the page's
  own waits for the user. A notification from the world is refused too
  (`NotAllowedError`, a `notification` refusal). A user's takeover stops the world's busy script
  within about 200 ms. A page that leaves its task (kept at the finish,
  left by a Stop, released) loses the world at once, with its timers,
  listeners and workers. A page the agent closes takes only its own
  world: the task's other pages keep theirs, its opener included. If the
  close waits for the user viewing the page, its opener's world ends too:
  the opener shares a group with a window outside the task, so its calls
  are refused (closed groups).
- The user's setting for agents' page code (observe/pagecode.sys.mjs):
  `zenius.agentTabs.pageCode` is `always` (the default), `ask` or `never`;
  any other value, or a pref of another type (a Boolean `false`), reads as
  `ask`. `zenius.agentTabs.pageCodeSites` lists the
  sites the user allowed, comma separated, each `scheme://eTLD+1`. Only the
  user writes them: in about:config, or on the Allow button of the card in
  the tab, on its trusted click. No method writes either. Page code is
  `page.evaluate` and `page.waitForFunction` (checked before each poll),
  and the agent's own `data:` and `blob:` pages. The check comes first, so
  a refused call makes no world and leaves no mark.
  - `never`: they fail with `ZEN_PAGE_CODE_OFF`, whatever the list says,
    and so do `page.goto` to a `data:` or `blob:` URL (`pages.new` with
    one too) and `page.reload` of one.
  - `ask`: on a site not on the list they fail with `ZEN_PAGE_CODE_ASKED`.
    The first such call per task and site shows the user the card in that
    tab. After the user's "Not now", the task's calls there fail with
    `data.declined: true`. Once the site is on the list, the next call
    runs. The agent's own pages run without asking. A page with no
    `http(s)` site to allow (`about:blank`, the opener's popup before it
    loads) is refused.
- Closed groups: in a page that shares a browsing context group with a
  window outside its task (the core's `pages.codeRefusal`), the agent's
  code doesn't run.
  `page.evaluate`, `page.waitForFunction` (checked before each poll),
  `page.goto` to a `data:` or `blob:` URL and `page.reload` of one fail with
  `ZEN_AGENT_CODE_REFUSED`, and so does `page.goto` to another site: one
  other than the site of the page's document (an opaque document's
  creator's) or of the URL it shows. The page's own site, `about:blank` and
  a reload of a web page still load. `data`: `method`, `page`, `reason`
  (`"group"`), `windows`; the message names no window or URL of the
  user's. Nothing is marked as the agent's code.
- `page.events()` records `Page.javascriptDialogOpening`,
  `Page.javascriptDialogClosed`, `Page.downloadWillBegin`,
  `Network.requestWillBeSent`, `Network.responseReceived`,
  `Network.loadingFinished`, `Network.loadingFailed`,
  `Runtime.consoleAPICalled`, `Zenius.refused`, `Zenius.mediaPaused` and
  `Zenius.mediaResumed`. Waits never consume them. A page's text can't grow
  the browser's memory:
  - an event carries at most 8192 characters of text, each string at most
    4096;
  - an array or object keeps 64 entries, and nesting 8 levels;
  - a console call forwards 32 arguments;
  - an event that lost anything says `truncated: true`, and so does a
    console argument that was cut;
  - each page keeps its newest 10000 events and at most 1 MiB of them;
  - a page's events go when it closes, or when its task finishes, kept
    tabs included.
- **Refused surfaces.** In a page the agent drives, zenius refuses Firefox
  UI that would open over the user's view, leave the browser or touch the
  OS, and says so. The page gets the answer it already handles:
  - `print`: `window.print()` returns as after Cancel.
  - `httpAuth`: HTTP sign-in; the response to the request without
    credentials loads.
  - `externalApp`: `mailto:`, `zoommtg:` and other links to apps; nothing
    opens.
  - `fullscreen`, `pointerLock`: the element gets `fullscreenerror`, or the
    document `pointerlockerror`, and the request's promise rejects
    (TypeError, NotAllowedError). The window stays as it is and the
    pointer stays free.
  - `wakeLock`: `navigator.wakeLock.request()` rejects with
    NotAllowedError.
  - `speech`: `speechSynthesis.speak()` ends the utterance with an `error`
    event (`synthesis-unavailable`), and nothing is spoken.
  - `share`: `navigator.share()` rejects with AbortError, as after Cancel.
  - `addonInstall`: an `.xpi` is neither downloaded nor installed. A
    `page.goto` to one fails with `ZEN_NAVIGATION_FAILED`, with the
    refusals in `data.refused`.
  - `popupBlocked`: a pop-up the browser blocked (opened without a user
    action) shows no bar, now or later; the event's `url` is the
    pop-up's. `redirectBlocked` is the same for a frame's blocked
    redirect of the whole page.
  - `protocolHandler`: `registerProtocolHandler()` returns as usual,
    changes nothing and shows no bar.
  - `browserConfirmation`: Firefox's own question about what the page did,
    which no page can ask: whether to send a form from a secure page over
    an insecure connection, or to send a form again on a reload. In a tab
    the agent drives, zenius answers Cancel at once, so it doesn't happen,
    and the message quotes Firefox's question and its buttons. Left to
    Firefox, the question would wait unseen in a hidden tab and hold the
    agent's action. A click that submits the form returns with the refusal
    in its receipt's `refused`. `page.reload` of a page a form posted to
    fails at once with `ZEN_NAVIGATION_FAILED` and `data.refused`. During
    the user's hold, Firefox asks the user as usual.
  - `serviceWorker` and `cacheStorage`: the site's storage that would
    outlive the task and reach the user's own tabs on the site.
    - `navigator.serviceWorker.register()` and Cache's `put`, `add` and
      `addAll` reject with SecurityError, as when the user's settings block
      site data. Reading Cache Storage still works.
    - This holds in every document of the task's pages, for the task's
      whole life, the user's hold included. It also holds in a popup they
      open from its first document, and in the workers they start:
      dedicated, nested and shared.
    - Each document reports each kind once, and so does each worker.
      The site's own service worker (below) is reported apart, each case
      once, told apart by their messages: a document or worker reports
      `serviceWorker` for a refused registration, for its first reach for
      the site's worker, and for the first message from it that zenius
      dropped.
    - A task's page never shares a shared worker with the user's tabs or
      another task's pages: it gets one of its task's own, whose
      `self.location` ends in `#zenius-task-<space>` (`#zenius-agent` in a
      page kept with the agent's code after its task).
    - A task's BroadcastChannels are its own. In its documents and their
      workers, a channel joins only the same name in the task's other
      documents: never one in the user's tabs or in another task, either
      way. `name` reads as given. A page that keeps the agent's code after
      the task gets channels no tab of the user's joins. A tab the task
      claims keeps the channels its document opened before.
    - A page the task kept is the user's again, unless the agent's code
      ran in it. Then the refusals stay until a load or reload replaces
      the document (see "After the task" below).
    - The site's own service worker, registered from the user's tabs, runs
      for them, outside the task. A task's pages don't use it:
      - Their requests and navigations skip it, frames and dedicated
        workers included, even after it claims them (a new version
        activating, or its own `clients.claim()`). So do a shared worker
        they start and the workers that one starts from a URL, from their
        start and after a claim. Those workers' URLs end in the shared
        worker's mark too (`#zenius-task-<space>`). The exception: a blob:
        worker that a claimed one starts inherits the site's worker.
      - The page, and the agent's code in its world, can't reach it, as
        if the site had none:
        `getRegistration()` resolves undefined, `getRegistrations()` an
        empty list, `ready` never settles, `controller` is null, and a
        ServiceWorker's `postMessage` does nothing.
      - Nor can it reach them first. A message it sends them (to each
        client its `clients.matchAll({ includeUncontrolled: true })`
        lists, say) never arrives: not in the page's listeners or
        `onmessage`, the agent's world, a frame or a worker. The ports it
        carries are closed, so nothing answers through them. Events the
        page dispatches itself still arrive.
      - The first such access reports `serviceWorker` once per document,
        and so does the first message dropped.
      - The workers they start get the same answers, dedicated, nested and
        shared, and each reports its first such access once and its first
        dropped message once.
      - The same holds after the task in a page that keeps the agent's
        code.
  - `deviceAccess`: the user's devices and location. The system's consent
    prompt for them (macOS's TCC) would decide for the user's whole
    browser, their own Zen included.
    - While the agent drives a page, the camera, microphone, screen,
      speakers and speech recognition are refused. `getUserMedia()`,
      `mozGetUserMedia()`, `getDisplayMedia()` and `selectAudioOutput()`
      reject with NotAllowedError, as when the user says no. Speech
      recognition ends with a `not-allowed` error event.
      `enumerateDevices()` resolves to an empty list. No request leaves the
      page: none reaches the browser's prompt or the OS. The message says
      the task can go to the user for it.
    - On evidence (SPI, "The evidence flag"), the location and MIDI are
      refused too. Geolocation calls the error callback with
      PERMISSION_DENIED, and `requestMIDIAccess()` rejects with
      NotAllowedError. All of these hold during the user's hold then, and
      the message names the evidence.
    - Otherwise a page asks for the location and MIDI as any site does.
      Its prompt goes to Firefox's own, which gives the Space to the user
      while the agent drives (`location`), and a stored grant answers.
    - During the user's hold (or Take over), with no evidence, the page
      uses the devices through Firefox's own prompt, as a tab of the
      user's does. When the agent has the tab again (Resume, a claim, an
      adoption), every stream in it stops. The agent hears of it once,
      with `api: "stopSharing"` and `asked` naming the devices it used.
      The site keeps the grants the user gave, and a tab the user keeps at
      the finish keeps its stream.
    - Where it holds is every document of the task's pages, and a popup
      they open from its first document. Workers have none of these APIs.
    - Each document reports each API once. A page the task kept is the
      user's again, as for `serviceWorker`.
  - `notification`: a desktop notification, refused on evidence, during
    the user's hold too. `new Notification()` gives one that fires `error`
    and nothing else, and `showNotification()` rejects with a TypeError,
    as where notifications are blocked. This covers every document of the
    task's pages, their fresh frames and their workers.
    - Without evidence a page makes its notifications as any site does.
      Its prompt goes to Firefox's own. Where the site has the user's
      grant, the UI's quiet notification answers while the agent drives:
      the page sees `show`, and the agent gets `Zenius.notification` (see
      "Notifications" in the UI's section). During the user's hold the
      page's own shows.
    - A task page's workers are refused for the task's whole life: a
      worker can't tell who holds its page.
    - The agent's own code is refused every time, evidence or not, and
      where the site has the grant too: `new Notification()` (however it's
      called) throws `NotAllowedError`, `showNotification()` rejects with
      it, and nothing shows.
  - `localNetwork`: the local network. On macOS 15 an app's first reach
    into it raises the system's Local Network prompt, which decides for the
    whole browser.
    - Requests to private addresses (10/8, 172.16/12, 192.168/16, fc00::/7),
      link-local ones (169.254/16, fe80::/10) and `.local` names are
      cancelled in the parent before they look anything up or connect:
      the page's own loads, frames, fetches, WebSockets, beacons, its
      dedicated workers', a redirect's next request, and a popup's first
      load. So are the requests of a shared worker it starts and of the
      workers that one starts from a URL; their refusals are told on a
      page of the task, as "(a request of a worker it started)". While a
      task's page shows a site, so are that site's blob shared workers'
      requests, told as "A blob shared worker of this site tried to reach
      …". Meanwhile that includes the user's own blob shared workers on
      the site. A task's page can't start a `data:` shared worker:
      SecurityError, reported as `localNetwork`. Gecko's other ways to
      write an IP literal (decimal, hex, IPv4-mapped IPv6) count. Loopback
      (127/8, ::1, localhost) stays open.
    - While the agent drives a page, or on evidence, `new
      RTCPeerConnection()` throws NotAllowedError, since gathering ICE
      candidates reads the machine's addresses. During the user's hold,
      with no evidence, the page makes its own.
    - `page.goto` to such a host fails before loading:
      `ZEN_NAVIGATION_FAILED`, `data.error: "localNetwork"`, a message that
      starts `net::ERR_ACCESS_DENIED.` A redirect there, or the page's own
      navigation, is cancelled the same way, and `page.goto` fails with the
      refusal's message.
    - The user can open hosts and ranges in the
      `zenius.agentTabs.allowPrivateNetworks` preference: a comma-separated
      list of `.local` names, addresses and CIDR ranges (`10.20.0.0/16,
      fd00::/8, printer.local`), empty by default. It is read in the
      parent; agents can't change it. It opens loads and requests, never
      WebRTC.
    - One event per page and host for 30 s, but each refused navigation
      has its own. Where it holds is as for `serviceWorker`.
    - A load the user starts in a task's tab is refused too, even during
      their hold: the agent resumes in that tab. The UI's notice in the tab
      says why and offers the user's own tab or the preference.
    - A task's documents and frames don't prefetch DNS: neither
      `<link rel=dns-prefetch>` nor an http page's links look names up.
      Lookups that preconnect and Early Hints make, which never connect to
      a private address, are an accepted residual. No event: nothing was
      refused.
  - `userTabNavigation`: a page where the agent's code ran tried to load a
    page in a tab outside the task, or in a frame of one: by its
    `location`, a named `window.open`, a link or form with its name, a
    `blob:` or `about:blank` alike. The parent stops the load before
    anything is sent, the tab stays as it was, and the page hears nothing.
    The page's own loads, its frames' and its new popups' and tabs' still
    go, and so do a page's where the agent's code didn't run (a sign-in
    popup moving its opener). After the task every other tab is outside.
    It's the closed groups' second layer: with the first in place it
    shouldn't fire.
  - `heldPageNavigation`: while the user holds a page after a hand-off, a
    page outside the hold tried to load a page in it or in one of its
    frames. The parent stops the load before anything is sent, and the
    held page stays as it was. The held page's own loads, those of the
    popups it opens during the hold (a sign-in popup reporting back), and
    the user's go. The agent hears of it when its page tried.
  - **The parent's second line.** The parent process refuses the same
    requests again, out of the page's reach, for when a page refusal is
    bypassed. It holds for every page of a live task and its frames, a
    stored grant or not, by the same rules. The agent hears of each API
    once per document:
    - Device requests (`getUserMedia`, `getDisplayMedia`,
      `selectAudioOutput`) are denied before any prompt or OS check while
      the agent drives and on evidence: NotAllowedError, `deviceAccess`.
      During the user's hold they reach Firefox's prompt.
    - A WebRTC peer connection is denied the same way, before it gathers
      an address: NotAllowedError, `localNetwork` with `api:
      "RTCPeerConnection"`.
    - On evidence, every permission prompt is cancelled before
      PermissionUI shows it, the user's hold included. That is the UI's
      `promptDenied` (see its "Permission prompts in a task's pages"), here
      with `api` and `asked` (`location`, `notifications`, `persistent
      storage`, `midi`, …). The page gets what a dismissed prompt gives:
      geolocation's PERMISSION_DENIED, `"default"` from
      `Notification.requestPermission()`, `false` from `storage.persist()`.
      Without evidence every prompt goes on to Firefox's own: the UI's
      hand-off while the agent drives, the user's answer during the hold.
    - What has no parent hook stays with the page refusals: a service
      worker, and a notification or MIDI the site already has the user's
      grant for (SPI's "Parent backstops").
  - **After the task.** `serviceWorker`, `cacheStorage` and `localNetwork`
    stay refused in a page the task leaves to the user while it may hold
    the agent's code: the agent's world wrote into it, the agent pasted html
    into it, or the agent made it (`data:`, `blob:`). `deviceAccess` and
    `notification` follow the evidence there, as in the task. Code the agent only ran in its world goes with the world as
    the page leaves the task, and the refusals go with it. A page leaves the
    task when it is kept at the finish, left by a Stop, released by the
    agent, or closed by the agent while the user views it.
    The code counts if it ran in the page's top document or a frame, or on
    the site of any of its documents during the task. Those are the pages
    where the UI shows its "ran the agent's code" pill. Code the agent left
    there keeps running after the task.
    - They hold in every frame of that page, and in the frames, popups
      and workers its code makes, until a load or reload replaces the top
      document. Going Back to that document brings them back.
    - The user's own navigation from the browser (the address bar, a
      bookmark) goes through and replaces the document; the page's own
      navigation to the local network doesn't.
    - The pill offers Reload. A page where the agent only clicked or typed
      is the user's again at once.
  - `audio` is muted, not refused. A tab the user can't see is muted, and
    its pages play on silently; the event comes when a page plays sound
    while muted, once per document. The sound comes back when the user
    opens the tab. A tab the user muted or unmuted by hand keeps their
    choice.

    Meanwhile, video that would keep the display awake pauses (SPEC
    §3.5): any playing video with an audio track, muted or not, and any
    MediaStream video. zenius resumes only what it paused, when the user
    opens the tab or the tab stops being the agent's; what the page or the
    agent paused stays paused. `page.events` gets `Zenius.mediaPaused` and
    `Zenius.mediaResumed` `{reason: "hidden", count, url}`. Pauses of media
    that starts while the tab is hidden come gathered, at most one event
    every 2 s.

  Each refusal is a `Zenius.refused` event `{kind, message, url}` in
  `page.events`. It also appears as `refused: [{kind, message}]` in the
  receipt of the action that caused it (`page.goto`, `page.reload`, and
  the input layer's actions). A `deviceAccess` or `notification` event adds
  `api`, the API the page called (`getUserMedia`,
  `geolocation.watchPosition`, `Notification`, …, or `stopSharing` for a
  stream zenius stopped), and `asked`, what it asked for: `camera`,
  `microphone`, `camera microphone`, `screen`, `speakers`, `device list`,
  `location`, `midi` or `notifications`.
  A task's page shows Firefox's own permission prompts, as any site does,
  unless it shows evidence. While the agent drives, each gives the Space to
  the user as in Ego (`ZEN_TASK_SPACE_USER_IN_CONTROL` with Ego's reason),
  once per site in a task (see the UI's "Once per site in a task"). During
  the hold the user answers it. On evidence the parent cancels every
  prompt (`promptDenied`, below).
- **The agent's JavaScript runs only while it controls the Space (I3).**
  `page.evaluate` and `page.waitForFunction` are held while the Space is
  paused (a takeover prompt, the panel's Pause) and refused under user
  control, like actions. A wait already polling stops before its next run
  of the predicate when the Space is paused, and goes on when the agent
  has it back; time paused doesn't count against its timeout. If the user
  takes the Space, the wait fails with `ZEN_TASK_SPACE_USER_IN_CONTROL`
  and `data.stopped`. An evaluation running when the Space is paused or
  taken fails the same way, with `data.reason: "paused"` for a pause, and
  a script still running is stopped: on http(s) and file pages, since
  Firefox doesn't stop scripts on data:, blob: or about:blank pages.
  Callbacks and promise continuations it left in the page aren't stopped.
- **Agents stay in web content (SPEC §3.9 I5).** The browser runs with the
  user's rights, so:
  - `page.goto`, `page.reload` and `pages.new` with a `url` load only
    `http:`, `https:`, `data:`, `blob:` and `about:blank` URLs, and never
    with the system principal (an http(s) load is triggered by the URL's
    own origin, so the request is same-origin, as a site's own link). Any
    other scheme fails with `ZEN_URL_NOT_ALLOWED`, and the page stays
    where it was. That includes a reload of a page the user opened.
  - Every `page.*` method that acts in or reads the document fails with
    `ZEN_PAGE_NOT_WEB_CONTENT` unless the page's document is web content:
    not the system principal or an add-on's; not a `file:`, `about:` (but
    `about:blank` and `about:srcdoc`), `chrome:`, `resource:`, `jar:`,
    `view-source:`, `moz-src:` or `moz-extension:` document, or Firefox's
    error page for a failed load; in a web content process. Firefox's PDF
    and JSON viewers count as web content. That holds whoever opened the
    page, the user during a takeover included, and it is checked before
    the method resolves anything. `page.url`, `page.info`, `page.events`,
    `page.goto`, `page.reload` and the `waitForURL`, `waitForLoadState` and
    `waitForEvent` waits still work, so the agent can see where it is and
    leave. Nothing in them comes from such a document: `page.info` gives
    the URL only, and `page.events` leaves out its console and requests.
  - Frames too: an action aimed at a frame that isn't web content (an
    add-on's frame in a web page, or an error page in a frame) fails the
    same way, with `data.frame: true`; `page.snapshot` prints such a frame
    empty, and locators and `waitForSelector` don't look into it.
    `page.screenshot` paints every frame, so it is refused while the page
    holds an add-on's frame or the browser's own, shown or hidden (the
    page could show a hidden one). Painting over an add-on's frame in gray
    instead is built but off: a page that moves the frame during the paint
    could leave it uncovered. The first update turns it on, with the page
    held still for the paint. No refusal names an add-on frame's URL: its
    host names the add-on. An error page in a frame still paints: it shows what the page
    asked for, and nothing can act in it.
  - A certificate warning is such an error page, though it shows under
    the site's URL: its "Accept the Risk" would add a lasting exception to
    the user's profile. A `page.goto` or `page.reload` that ends on one
    fails with `ZEN_NAVIGATION_FAILED`, Chromium's name for the error
    (`net::ERR_CERT_AUTHORITY_INVALID`, `..._COMMON_NAME_INVALID`,
    `..._DATE_INVALID`, or `net::ERR_CERT_INVALID`), the NSS error in
    `data.error`, and `data.certificateWarning: true`. It returns once the
    tab shows the warning, where every document method is refused.
  - The runtime reads or writes no file an agent names: screenshots,
    fetched bodies and downloads come back as bytes, and a `path` or
    `saveAs` parameter is refused before anything is written.
  - `browser.health` reports `i5: {loads, pageGate, contentGate,
    refuses}`, for zenius doctor, and opens nothing. `loads` lists what an
    agent may load, sorted: `["about:blank", "blob:", "data:", "http:",
    "https:"]`. `pageGate` and `contentGate` say the page gate and the
    content-call check are in place, and `refuses` that the runtime's own
    refusals pass a self-test. All are computed from what enforces them.

### Snapshot

| Method | Params | Result |
|---|---|---|
| `page.snapshot` | `{space, page, options}` | `{text, refs?}`. `text` is the full Ego-format output, header line included; the SDK reads only `text`. `refs: [{ref, role, name, loc?, url?}]` lists the printed refs, only with `includeRefs: true` (for tests and tools). Options: Ego's `scope` (`only_within_viewport` default, `full_page`, `subtree` with `root: "@N"`), `includeActionMarks`, `includeStableLocator`, plus `interactiveOnly` and `maxResultLength` (Ego's native options: the SDK rejects them as unknown options, as Ego's public `page.snapshot` does, and protocol clients such as tools can use them) |

A disabled control's line reads `disabled` after its name, followed by the
page's own description of it when the page gives one:
`button "Accept" disabled: "Tap or click this page to continue." [ref=12]`.
Disabled means `disabled`, a disabled `fieldset` around it, or
`aria-disabled="true"`. The description is `aria-describedby`'s text, else
`aria-description`, else `title`, quoted and capped as a name is. Enabled
controls get no description.

### Actions

| Method | Params | Result |
|---|---|---|
| `page.click`, `page.dblclick`, `page.hover` | `{space, page, target, options}` | receipt |
| `page.dragAndDrop` | `{space, page, source, target, options}` | receipt; an HTML5 drag carries what the page set in `dragstart` through to `drop`; ends in different frames drag in page coordinates, with mouse events only, as Ego's do |
| `page.fill` | `{space, page, target, value, options}` | receipt |
| `page.selectOption` | `{space, page, target, values, options}` | `{selected: [values]}`; fails with `ZEN_PAGE_DIALOG_OPENED` (`data.dialog`) when its `input` or `change` event opens a dialog, which stays open: as Ego's, it returns values, not a receipt |
| `page.focus` | `{space, page, target, options}` | receipt |
| `page.press` | `{space, page, target, chord, options}` | receipt |
| `page.setInputFiles` | `{space, page, target, files}` | receipt; `files` are file payloads (below), never paths; `[]` clears; an input without `multiple` keeps the first, as Chromium's does |
| `page.mouse` | `{space, page, action: "move"\|"down"\|"up"\|"click"\|"wheel", x?, y?, dx?, dy?, options}` | receipt for `click`, else `{}` |
| `page.keyboard` | `{space, page, action: "down"\|"up"\|"press"\|"type"\|"insertText"\|"paste", key?, text?, html?, options}` | receipt for `press` and `paste`, else `{}` |
| `filechooser.setFiles` | `{chooser, files}` | `{}`, or `{dialog}` if the page opened one; `files` are file payloads, `[]` cancels |
| `page.setInputFiles`, `filechooser.setFiles` with `attachments` | `{space, page, target, attachments, timeout?}`, `{chooser, attachments, timeout?}` | `{upload, uploaded, host}` after the user's Upload; else `ZEN_UPLOAD_PENDING` or `ZEN_UPLOAD_REFUSED` ("Attachments a Work task uploads", below) |

A receipt is `{}` when nothing extra happened. Otherwise, as in Ego, it has
`popups: [{label, targetId}]` for pages the action opened (`targetId` is
the popup's `tabs.list` tab), or `dialog: {type, message, defaultPrompt?,
url}` for a JavaScript dialog it opened. The call returns as soon as a
dialog opens, and the rest of the gesture is never sent, even after the
agent answers: no later click of a `dblclick`, no release, no later key, no
read-back or second try of `fill`, no next step of a wheel motion. Ego's
pending input commands fail the same way. The event whose handler opened
the dialog finishes, as the one Chromium was handling does (a `keydown`'s
`keypress`, a press's focus change). A press left unreleased is released
out of the page's sight, with no click.

A press waits until 750 ms after the agent's pointer came into its
document. That's the first press there of any action that presses
(`page.click`, `page.dblclick`, `page.dragAndDrop`, `page.mouse`, and
`page.fill` when it clicks an editor awake), and the first after the
pointer crossed a frame's edge. A person's pointer comes to rest before it
presses, and some pages turn away a press that comes sooner. The wait may
run past the action's timeout, as `delay` does. If the user takes the page
meanwhile, nothing is pressed, and the call fails with
`ZEN_TASK_SPACE_USER_IN_CONTROL` (SPI.md, "The pointer settles before a
press").

A ref (`@21`) whose element the page took out of its document stays that
element's. An action on it retries while the element is out, and acts once
the page puts the same element back, as Ego's does. Still out at the
timeout, it fails with `ZEN_NOT_ACTIONABLE` ("… element is not
connected"). The ref turns stale (`ZEN_REF_STALE`) only once its document
goes away or the element is garbage-collected.

An action whose point another element would take, such as a banner or a
dialog over its target, retries until its timeout, then fails with
`ZEN_NOT_ACTIONABLE` (`data.reason: "covered"`). The message and `data`
name that element (`data.cover`: `<tag id role href>`, or `dialog
"name"`) and the point as `position` gives one (`data.position: {x, y}`,
CSS pixels from the element's top left); the message adds the element's
size, and `page.dragAndDrop`'s say which end (`data.end`: `"source"` or
`"target"`). `options.position` (a drag's `sourcePosition` and
`targetPosition`) picks another point, where the check then looks, for
each of a selector's matches too; `options.force: true` skips the check:
the events go to whatever is at the point, the cover too, as a user's
would.

A target that computes `pointer-events: none`, set on it or inherited
from an ancestor, never takes the point: what the hit test finds there,
often the dialog the target is in, covers nothing. That action fails with
`ZEN_NOT_ACTIONABLE` (`data.reason: "no_pointer_events"`), whose message
and `data.noPointerEvents` (`<tag id role href>`) name the element that
set it, with the rest of `data` as for `"covered"`. A forced action's
events go to what's behind it, as a user's click would.

- **A middle click on a link** (an action with `button: "middle"`, or
  `page.mouse`) opens the link as a new page of the task, in the
  background, listed in `popups`, as Ego's does. Firefox's own handling
  stays cancelled, so nothing opens outside the task, and on Linux nothing
  is pasted from the user's PRIMARY selection. Nothing opens when the page
  cancels the `auxclick`, from an editable field, or for a URL that
  `page.goto` couldn't load (`mailto:`, `file:` and the like).
- **A click on a link with modifiers held** (`page.keyboard.down`, then a
  `click` or `page.mouse`) opens the link as a new page of the task, in
  the background, listed in `popups`, whatever Firefox or Zen would open
  for it: a tab (Ctrl, Cmd on the Mac), a window (Shift), or Zen's Glance,
  split view or little window (by Zen's prefs; Zen 1.25b: Shift, Alt,
  Ctrl+Alt). No Zen window comes to the front, and the page stays where it
  was. Nothing opens for a URL that `page.goto` couldn't load. Escape in
  the agent's page never closes a Glance the user has open.
- **The agent's cursor.** On a page someone can see, a pointer action
  flies the agent's cursor to its point before it acts, with the action's
  `label` beside it (`ui.cursor`). A `click` or `dblclick` without a
  `label` shows Ego's "Clicking element"; other actions leave the label
  shown. A `dragAndDrop` flies to its source before the press and on to
  its target before the release, so the release comes after that flight.
  The page hears the same events as on a page nobody sees.
- **File choosers** never show a native dialog in an agent tab. Send
  `page.waitForEvent` with `event: "filechooser"` (the SDK's
  `page.waitForFileChooser`) before the action. It resolves to
  `{chooser, multiple}`, which `filechooser.setFiles` answers, or fails with
  `ZEN_FILE_CHOOSER_TIMEOUT` (default 10000 ms), or at once with
  `ZEN_PAGE_NOT_FOUND` if the page closes first. `filechooser.setFiles`
  returns once the files are on the input and its `input` and `change`
  handlers have run, on an input the page never attached too. Otherwise the action
  cancels the chooser and fails with `ZEN_FILE_CHOOSER_OPENED`, as Ego's
  does, also when the page asks for the chooser itself during the action
  (`input.click()` or `showPicker()` in a handler). One the page opens after
  the action has returned is cancelled, and the action's result stands. A chooser
  waits for its answer only while the agent drives the tab. A handoff, a
  takeover or the task's end cancels it, as a user's Cancel would (the page
  hears `cancel`), so the user's own click finds the input free: an input
  has one chooser at a time. An answer to it then fails, with
  `ZEN_TASK_SPACE_USER_IN_CONTROL` while the user holds the task and
  `ZEN_INVALID_ARGUMENT` after. A chooser whose tab is no longer one of the
  agent's pages (released) is cancelled at the answer, which fails with
  `ZEN_PAGE_NOT_FOUND`.
- **Pickers.** While the agent drives a tab, a date input, a `<select>` or
  a color input opens no browser panel (nor the OS color panel), whether
  the agent clicked it or the page called `showPicker()`. The action's
  receipt and `page.events` carry the refusal: kind `datePicker`,
  `selectDropdown` or `colorPicker`. Set the value with `page.fill` or
  `page.selectOption`. Keys typed into a date or time input still fill its
  fields, in the locale's order, after a click into it or at a field's
  `spinbutton` ref (en-US: `01022024` is 2024-01-02). While the user holds
  control, their own clicks get the pickers.
- **Saved logins, addresses and cards** never reach an agent tab, and
  nothing an agent tab does reaches the user's password manager, autofill
  stores or form history. In a tab of an agent task, whoever holds
  control, nothing fills on load and nothing is captured (no "save
  password", address or card doorhanger, and no form history, whatever
  `browser.formfill.enable` says). While the agent drives, no suggestion
  popup opens (saved logins, addresses, cards, form history) and form
  autofill refills nothing. While the user holds control, their own clicks
  get their saved logins, addresses and cards as in their own tabs (not
  form history). Cookies and sessions stay shared: an agent that needs to
  log in hands off to the user.
- **Hand back clears the user's passwords, card details and one-time codes.** When the
  agent can run a task again (a hand back, `spaces.takeOver`, Resume
  agent on a takeover prompt, Resume after the panel's Pause, `spaces.claim`
  after the user's Stop), every secret field filled while the user held
  it, in every frame of its pages, is empty before the agent's next call
  runs. Secret fields are passwords, a card's number, security code and
  expiry (an expiry `<select>` goes back to its earlier choice), and
  one-time codes (`autocomplete="one-time-code"`). Card fields are found by
  Firefox's form autofill heuristics or by their `autocomplete`
  attribute. That covers what the user typed and what Firefox filled.
  Address fields keep what the user filled, for the agent to go on with.
  Fields the agent set itself keep their values, except the focused one
  after the user's key opened a takeover prompt (that key may have landed
  in it first). `pages.adopt` empties every secret field of the tab that
  holds a value, before the agent's first call there. The page's
  `page.events` gets
  `Zenius.passwordsCleared` `{count, passwords, cards, codes, message, url}`,
  which never says what the fields held.
- **Uploads carry bytes, never a path** (SPEC I5). Each file is
  `{name, mimeType, lastModified, base64}`: `name` is what the page sees as
  `File.name` (one path component; `/`, `\` and control characters become
  `_`), `mimeType` may be `""`, `lastModified` is ms since the epoch
  (default now), and `base64` holds the contents. The client reads the files
  (the SDK raises `<method> could not read <path>: no such file`, `it is a
  directory` or `permission denied` before sending). Refused with
  `ZEN_INVALID_ARGUMENT`, before anything changes:
  - a string in `files`: `<method> takes file contents, not paths: send
    {name, mimeType, lastModified, base64}; the client reads the files`;
  - over 50 MiB decoded in one call (Playwright's limit in remote mode):
    `<method>: the files total <n> bytes, over the limit of 52428800 (50
    MB)`;
  - a payload without a name or base64 contents, or with bad base64.
  An empty `mimeType` gets the type Gecko gives the name, as a real pick
  does. A chooser's files reach the page through Firefox's own picker, which
  hands over files on disk: the runtime writes them to a fresh private
  folder of its own under the profile (`zenius-uploads`), out of reach of
  any sandboxed CLI, unlike the system temp folder. It creates every folder
  and file there exclusively, never through a link, and deletes the folder
  when the tab closes or Zen quits (at most 20 answers are kept). If the
  write meets a link, `filechooser.setFiles` fails with `ZEN_INTERNAL` and
  the chooser stays open. A start removes leftovers from a crash. Their type comes from the name, as
  for a real pick. A one-file chooser keeps the first of several files, as
  Chromium's does. After a refusal the chooser stays open for another
  `filechooser.setFiles`.
- **Folder uploads.** Each file may also carry
  `relativePath`, the path the page reads as `File.webkitRelativePath`: the
  folder's own name, its subfolders, then the file's name, joined by `/`
  (`photos/2024/a.jpg`).
  - A call whose files carry it uploads one folder. `page.setInputFiles`
    gives it to an input with `webkitdirectory`, and `filechooser.setFiles`
    to a folder chooser, which Gecko opens for such an input.
  - The page gets the files as from the user's pick, with `input` and
    `change` once Gecko has walked the folder. The call returns after
    those events.
  - If Firefox's folder question wasn't answered yes, nothing is attached,
    and the call fails with `ZEN_INTERNAL`.
  - The runtime writes the folder under `zenius-uploads`, as above, and
    every path stays inside it.
  - Hidden files count. An empty folder sends nothing, so the SDK refuses
    it.

  Refused with `ZEN_INVALID_ARGUMENT`, before anything is written:
  - a `relativePath` that isn't a non-empty string, is absolute, has an
    empty, `.` or `..` segment, or holds a NUL, a backslash or another
    control character;
  - one without a folder (at least `<folder>/<name>`), or one that doesn't
    end in the file's `name`;
  - a segment over 255 UTF-8 bytes, or a path over 768;
  - two folders in one call, or files with and without a `relativePath`;
  - the same path twice, or a file that is another file's folder;
  - more than 1000 files, besides the 50 MiB above;
  - the wrong target: `the input takes files; a folder needs an input with
    webkitdirectory`, `this chooser takes a folder` (files for a folder
    chooser), or `this chooser takes files` (a folder for a file chooser).

  Two names that land on one file on the disk (letter case or Unicode
  forms, on the Mac) fail the call with `ZEN_INVALID_ARGUMENT` too.

  Firefox asks the user before any folder pick reaches a page. For the
  agent's own folder, zenius answers yes itself, once, for that folder in
  that frame. The page keeps no user activation from it.
- **Attachments a Work task uploads** (issue #13). In a task a Work chat
  of Zen's agent sidebar drives, `page.setInputFiles` and
  `filechooser.setFiles` take `attachments`, 1 to 20 names, in place of
  `files`: the files the user attached to that chat's questions, from the
  panel or the phone, by the names the questions give them (a second
  `photo.jpg` in the task is `photo (2).jpg`, which the page still gets as
  `photo.jpg`). The runtime keeps their
  original bytes, at most 50 MB a file, for that task alone; no byte goes
  over the wire, and no path names them.
  - The call resolves its target as with `files` (the input, or the
    chooser), then shows a card in the task's chat, "Upload <file> to
    <host>?", and waits for the user's answer for at most `timeout` ms
    (default 30000, at most 600000). Only the user's click on the card's
    Upload puts the files in, into that input or chooser in that document.
    One click, one upload.
  - After the click it returns `{upload, uploaded: [names], host}`, `host`
    the receiving document's (its scheme too for `http:`, its port when it
    has one). Don't upload fails it with `ZEN_UPLOAD_REFUSED`, reason
    `declined`. With no answer by `timeout`: `ZEN_UPLOAD_PENDING`,
    `data.upload` the card's id. The card stays open with no time limit,
    and the user's Upload then still puts the files in: `uploads.wait`
    (below) gives the answer. A task has one card open at a time: another
    ask meanwhile fails with `ZEN_UPLOAD_PENDING` and that card's id.
  - Refused before any card shows: `ZEN_ATTACHMENT_NOT_FOUND` for a name
    the task's questions don't have, or a task no Work chat of the user's
    drives, a remote task's included (`data.attachments`, the names it
    has); `ZEN_INVALID_ARGUMENT` for
    `files` with `attachments`, a folder input, more names than a one-file
    input takes, or a page that isn't `http:` or `https:`;
    `ZEN_UPLOAD_REFUSED`, reason `page_code`, in a page where the agent's
    own code ran (`page.evaluate`, `page.waitForFunction`, a page it made),
    until the page loads again: that code could send the file anywhere.
  - The card settles with nothing uploaded, and the call fails with
    `ZEN_UPLOAD_REFUSED` and the reason, when the user stops the task
    (`stopped`), it ends or is archived (`ended`), or Zen quits (`quit`);
    when the tab shows another document there (`page_changed`), closes
    (`closed`), or its chooser goes (`chooser_gone`); when the agent's code
    runs in the page before the click (`page_code`); and `failed` when the
    files couldn't go in (`data.detail` says why).
  - A chooser's card holds the chooser: the end of the script that took it
    doesn't cancel it while the card is open, and the user's Upload still
    answers it. A card that settles with nothing uploaded cancels it (the
    page hears `cancel`). A refusal before any card (its `data` has no
    `upload`) leaves the chooser open for another call.
  - The page gets the files as from the user's pick: the input's `input`
    and `change`, or the chooser's answer, from a private copy under
    `zenius-uploads`, as for `files`. The task's steps show "Ask to upload
    1 attached file to <field>", then "Upload 1 attached file to <host>"
    at the click.
- **Input lands only in web content (SPEC I5).** Raw `page.mouse` (a
  press, release or wheel, and where a move ends), `page.keyboard`, and the
  point of a click, hover or drag, forced or not, are refused with
  `ZEN_PAGE_NOT_WEB_CONTENT` when the document they would reach isn't web
  content. That means Firefox's error pages (`neterror`, `certerror`,
  `blocked`), an add-on's page, or a browser page, in any frame of the page.
  The check reads that document's own URI and principal, not the tab's
  URL: a certificate warning shows under the site's https URL, and its
  "Proceed" adds a lasting certificate exception. The observe layer's gate
  refuses the same documents as a page or an out-of-process frame. The
  rest of the page still takes input.
- **Other tabs' input comes first.** Gecko shares a content process's
  mouse capture, pointer capture and IME between its tabs, and one site's
  tabs share a few processes. So:
  - A press or release (a click, a drag, `page.mouse` down and up, the
    release of a held press) waits while the user composes text with an IME
    in another tab of its process, since it would commit their word. Moves
    and keys don't wait.
  - Any mouse event waits while a press is held in another tab of its
    process (the user's drag or text selection, another task's
    `page.mouse.down`), since Gecko would give it to that tab.
  - A wheel event (`page.mouse.wheel`, or the wheel that scrolls an
    action's target into view) waits while the user scrolls in another tab
    of its process, until their wheel, momentum included, has been quiet
    for 250 ms. For a while after a wheel event, Gecko sends every wheel
    of the process to the frame that event scrolled (its wheel
    transaction), so either side's would reach the other's page. zenius
    ends its own transaction after each wheel event it sends, so the
    user's wheel doesn't go to an agent's page. An agent's motion still
    scrolls what its first event scrolled, as one gesture does.
  - The wait lasts until the action's timeout (`page.mouse`: 3000 ms), then
    the call fails with `ZEN_TIMEOUT`, `data.reason` `"user_composing"`,
    `"mouse_held_elsewhere"` or `"user_scrolling"`. Nothing reaches the
    page meanwhile, and the
    user's word is never committed or cancelled. A failed `page.mouse` call
    leaves the agent's buttons and pointer where they were.
  - An agent's press keeps no mouse capture. Gecko's press on text
    captures the mouse for the whole process (for auto-scroll), which took
    the user's next press or release into the agent's tab. The agent's
    selection drag goes on without it. A press on a scrollbar, a range
    input or a list box keeps its capture, which its drag needs.
  - The agent's mouse events carry a pointer id of their own (32767), not
    the real mouse's 0. So a page's pointer capture of the agent's press
    holds the agent's pointer only, and the user's mouse stays with their
    own tab while the agent drags. Pages can read the id. The pref
    `zenius.input.agentPointerId` set to 0 puts the agent's mouse back on
    the real mouse's id, if a site breaks on it.
  - The user's mouse input that such a capture pulls into the agent's tab
    never reaches the agent's page. The press ends there, unseen by the
    page, and the user's next events go to their own tab. The event that
    ended it is lost to the user's page too, even a press or a release. A
    release that waits for the user's word goes once they finish.
  - Gecko makes a release's click on what its press's target and the
    release's own have in common, and it counts a press the guard dropped.
    So the agent's release makes no click when its press, for Gecko, is
    such a press of the user's at another point: after the user's input
    ended the agent's held press, the agent's `page.mouse.up` reaches the
    page as a release with no click. While the page holds the pointer
    capture, the click goes to the capturing element, as it would without
    the user's press, and stays.
  - Gecko counts `movementX/Y` from the process's last move, so the
    agent's moves count from the agent's own last point in the page (its
    first move there counts 0), never from the user's pointer.
  - When an input call ends, the agent's pointer leaves its tab, the way
    a real pointer leaves the window, and the page keeps its hover and
    hears nothing. So a reflow re-hovers neither the user's page at the
    agent's point nor the agent's page at the user's, and the user's next
    move counts from 0. While the agent holds a button the pointer stays,
    and the user's first move after the agent's isn't heard by their page.
  - None of this listens in a process where no task page lives: no
    listener there at all.
- **The page's microtasks come between keys.** A real key ends its task,
  and Ego's keys are separate commands, so a page's microtasks after a key
  run before the next key, and `fill` reads the field back after them. A
  field whose `input` handler undoes the text in a microtask fails `fill`
  with `ZEN_NOT_ACTIONABLE` ("page.fill did not accept the text"), as on
  Ego. The page's timers and other tasks run between keys only during a
  `delay`.
- **A page that doesn't come back.** The page ends an action's input call by
  its deadline, unless its script is busy or a browser prompt holds it in
  a nested event loop that zenius doesn't report as a dialog (Firefox's
  warning before a secure page posts a form over http, say). Then the call
  fails 5 s past its deadline (an action's `timeout`; raw input's 3000 ms
  plus its delays) with `ZEN_PAGE_UNRESPONSIVE`, `data.reason:
  "input_stuck"`, and `data.prompt: true` when a browser prompt is open in
  the tab. The input may still take effect (`data.mayHaveLateEffects`), so
  look at the page before repeating it.
- **Dialogs.** While a JavaScript dialog is open, `page.mouse` and
  `page.keyboard` return `{}` without sending, as Ego drops raw input.
  Their `click`, `press` and `paste` fail with `ZEN_PAGE_DIALOG_OPENED`, like
  any other action. A dialog that opens during raw input ends it the same
  way: the call returns `{}` at once, with the dialog open, and sends none
  of its later steps. Only a dialog in the input's own process stops those
  steps: when a cross-site frame opens one, the call still returns at
  once, but steps the input's process hasn't sent yet may still go out.
- **Clipboard.** Copy, cut and paste chords (`ControlOrMeta+C`, `+X`, `+V`)
  and `paste` use the Space's own clipboard. The system clipboard is
  never read or written.
  - On Linux, an agent's selection reaches the selection clipboard
    (PRIMARY) as any Firefox selection does: a double-click on a word, or
    select-all, puts it there for the user's next middle-click paste. The
    user can turn `clipboard.autocopy` off in `about:config`, which also
    ends copy-on-select for their own selections. zenius changes no
    preferences. macOS has no selection clipboard.
  - Pasted html reaches the page sanitized: a `paste`'s `html`, and the
    html a `ControlOrMeta+V` pastes from the Space's clipboard. Gecko's
    own sanitizer drops scripts, event-handler attributes and
    `javascript:` URLs, as Chromium does for a paste, and keeps styles
    and comments. The page and its editor get the sanitized markup as a
    whole document.
  - Any paste of html counts as the agent's code in the document it went
    into, as `page.evaluate` does, sanitized as it is: a `paste` with
    `html`, or a chord that pasted the Space clipboard's html. So the page
    keeps the refusals of "After the task" above when the task leaves it
    to the user. A paste of text alone doesn't count.
  - Pasted markup is evidence against the page (hooked) only when it
    carries code (a script, an inline handler or a `javascript:` URL), a
    frame, an object or embed, a form or a field, an editable area, a
    `<base>`, a meta refresh or a style sheet. It's read as the agent sent
    it, before the sanitizer. Then the user's first press there reloads the
    page clean. Plain markup, such as formatted text pasted into a mail,
    leaves the user's input there as in any page.
  - In a page that shares a window group with a window outside the task,
    a `paste` with `html` fails with `ZEN_AGENT_CODE_REFUSED`, and nothing
    is pasted. Text alone still pastes there, and a paste chord pastes
    only the Space clipboard's text.

### UI

| Method | Params | Result |
|---|---|---|
| `ui.cursor` | `{space, page, x, y, label?, kind?}` | `{ok, visible, animated}` |
| `ui.state` | `{space}` | `{space, ownership, paused, pausedByUser, reason, badge, prompt, controlNotice, controlNote, controlMore, controlAfter, controlButtons}`: what the user sees of the Space, for tests and tools (`controlNote` is the hold card's small text as shown closed, its line after Resume agent included, `controlMore` what waits behind its '?', `controlAfter` that line alone). Each task in it goes by its own name, as in `spaces.list`, not by the one its sidebar chat shows; `badge` names every task that waits for the user |
| `ui.sidebarStatus` | `{}` | `{loaded, windows, open, failed, perWindow, config, configPath, builtin?, error?}`: zenius's agent sidebar, for doctor |

`ui.cursor` moves the page's agent cursor to `x`, `y` (viewport CSS px of the
page's top document) with `label` beside it. `kind` is one of `move`,
`hover`, `click`, `dblclick`, `down`, `up`, `drag`, `drop`, `wheel`, `type`,
`focus`, `select` (default `move`); clicks add a ripple. It resolves when the
move animation ends, or at once with `visible: false` when nobody can see the
page. It fails with `ZEN_TASK_SPACE_USER_IN_CONTROL` when the user takes over
while it waits at the takeover prompt. Page actions call the same code in-process (`docs/SPI.md`, "UI
hooks"); the method is for tests and tools.

`ui.sidebarStatus` says whether zenius's agent sidebar (`docs/agent-sidebar.md`)
runs, for the SDK's doctor:
- `perWindow`: each open browser window, oldest first, as
  `{sidebar, kind?, error?}`. `sidebar` is `"started"`, `"failed"` (with the
  start's exception message as `error`), `"skipped"` in a popup (a window
  whose toolbar isn't visible, such as a site's sign-in window), where the
  sidebar doesn't start, or `"none"` when no start is recorded: the window is
  still opening, or its sidebar file isn't zenius's. Only `"failed"` and
  `"none"` carry `kind`, `"browser"`, `"private"` or `"popup"`, for doctor
  to name the window: any socket client may call this method, and other
  windows' kinds would tell it whether a private window is open. A sidebar
  script that isn't zenius's never counts, as only zenius's reports its start.
- `open`: how many windows the sidebar starts in, every one but popups.
  `windows`: in how many of them it started, and `failed`: in how many its
  start threw, with the first one's message as `error`. Popups count in none
  of them. `loaded`: it started in at least one open window.
- `config`: whether its agents' config is there: `"found"`, `"missing"`, or
  `"none"` when the pref `uc.agent-sidebar.config` is `"none"` (no agents,
  as in every dev profile). `configPath` names it: the pref, else
  `~/Library/Application Support/zenius-agent-sidebar/config.json`, in the
  sidebar's own folder. Without that file, while the pref is unset, the sidebar
  offers its built-in agents (`docs/agent-sidebar.md`), and `config` is
  `"builtin"` when one of them can run. So does the pref `"builtin"` (the
  tests'). A path the pref names never falls back to them: when it's
  missing, `config` is `"missing"`, with no `builtin`.
- `builtin`, where the sidebar would use them: what it finds of its
  built-in agents. `agents` lists those that can run. `folder` is the adapters'
  folder (`~/.zenius/agents`), and `node` its link to Node, or null when
  that's missing or broken. `clis` gives each agent's CLI path (or null),
  and `adapters` whether each adapter is installed, for the agents that run
  through one (Claude Code and Codex; not Gemini). `missing` is the one
  line the sidebar shows when none can run, else null. If finding them
  failed: `{agents: [], error}`.

**Clipboard in agent tabs (the UI).** A page's own clipboard calls in an
agent tab use the Space's clipboard, like the agent's chords: a "Copy"
button the agent clicks (`navigator.clipboard.writeText()` or `write()`, or
`execCommand("copy")` and `"cut"`) fills it, and `navigator.clipboard.readText()`
and `read()` return it. The system clipboard is never read or written. The
user's own copies in that page (after their click, after Take over) reach
their clipboard as usual.
- A page reads the Space's clipboard only from the site that wrote its
  current contents: the page that copied, or the page where the agent's
  keys copied. Another site's `readText()` or `read()` fails with
  NotAllowedError, as after a dismissed paste prompt. The agent gets a
  `Zenius.refused` event `{kind: "clipboardRead", message, url}` in
  `page.events`, and in the receipt of the action that caused it.
- The agent's own paste (Ctrl/Cmd+V) pastes it into any page.

**Notifications and passkeys in agent tabs (the UI).**
- **Notifications.** A notification an agent page shows with the
  permission already granted (`new Notification()`,
  `registration.showNotification()`) appears nowhere. The page sees it
  shown. The agent gets a `Zenius.notification` event in `page.events()`:
  `{title, body, tag, url}`.
- **Passkeys.** A passkey request (`navigator.credentials.create()` or
  `get()` with `publicKey`) puts the Space under user control, as a
  permission prompt does.
  - Agent calls fail with `ZEN_TASK_SPACE_USER_IN_CONTROL`, `data.reason`
    `"permission_prompt"`, or wait if they're held calls.
  - The request runs when the user opens the Space and sees the page. Once
    it settles, control returns to the agent.
  - If the user resumes the agent first, the page's request fails with
    NotAllowedError.
- **A page can't ask at will.** While the agent drives, a page's passkey
  request or permission prompt hands the task to the user automatically.
  Otherwise a page could pull the user in again and again, withdrawing each
  request itself (an abort, a reload) to ask anew. So:
  - A site (the requesting page's origin) that left a request unanswered in
    a task can't hand that task to the user again, by passkey or prompt.
    Unanswered means the user handed back before answering, or the page
    withdrew it. An answered one (allowed, blocked, a passkey completed or
    cancelled) leaves the site free to ask again.
  - After 3 requests left unanswered in a task, no page can hand it to the
    user.
  - Such a request is refused without a handoff, and the agent gets a
    `Zenius.refused` event:
  - `kind: "passkey"`: the page's request fails with NotAllowedError.
  - `kind: "permissionPrompt"`: the prompt is cancelled, as when its page
    goes away, and nothing is stored for the site.
  - The agent's own `handOff()` is never limited, and while the user holds
    the task, the page's requests are theirs, as before. To let the user
    answer a refused one, hand them the task.
- **Permission prompts in a task's pages** (the observe layer's backstops
  follow the same rules):
  - While the agent drives, a page's prompt hands the task to the user
    with Ego's reason key: `storage_access` (an embedded sign-in frame's),
    `local_network_access`, `location`, `notifications`, `midi`, `serial`,
    or `permission_prompt` for one without a key of its own (persistent
    storage, XR).
  - During the user's hold the prompt is theirs.
  - The camera, microphone, screen or speakers' prompt is cancelled while
    the agent drives, and is the user's during the hold.
  - On evidence of danger in the page, every prompt is cancelled without
    asking the user, held or not, and nothing is stored for the site.
  - When zenius cancels one, the agent gets `Zenius.refused`
    `{kind: "promptDenied", message, url}`, whose message says why. A site
    that can't have the location usually takes a typed place.

### Remote tasks: the sidebar

Another of the user's agents can send the sidebar's agent a task: a caller
on the user's machine passes
each request on through these methods. A remote task is a Work task in
a new chat. It shows in the directory like any task, and its card names its
source. It starts at once.

| Method | Params | Result |
|---|---|---|
| `sidebar.start` | `{text, source: {address, label?}, requestId?, harness?}` | `{taskId, state}` |
| `sidebar.send` | `{taskId, text}` | `{taskId, state}` |
| `sidebar.status` | `{taskId}` | the task's status (below) |
| `sidebar.list` | `{}` | `{tasks}`: each remote task's status, without `answer`, newest first |
| `sidebar.stop` | `{taskId}` | `{taskId, state}` |

- `text`: the task or a follow-up. It's at most 8192 bytes of UTF-8 and
  not blank.
- `source.address`: who asked, which is an hc address such as `lab/t5`.
  It's 1 to 64 characters of
  `A-Z a-z 0-9 . _ : @ / -`. `source.label`: once trimmed, at most 80
  characters of ASCII `A-Z a-z 0-9`, space and `- _ . / : @ #`; empty means
  no label. The agent's rules quote both
  values as JSON strings, so neither can close its quotes.
- `requestId`: the request's id, at most 64 characters of
  `A-Z a-z 0-9 . _ -`. A start with a `requestId` that a remote task
  already has returns that task, with no new chat and no limit check, so
  the caller can retry safely.
- `harness`: an agent in the sidebar's config.json that may run. By
  default it follows the sidebar's order: the user's last pick, then
  config.json's default, then Claude Code.
- `taskId`: the task's id in the directory (its uid).

A task's status is `{taskId, requestId?, state, source, title, harness,
turn, answer?, answerTruncated?, needs?, error?, stopReason?, startedAt,
updatedAt, endsAt, endedAt?}`, with times in ms since the epoch.
- `state`:
  - `running`: a turn is under way.
  - `idle`: the turn ended with an answer. The answer may end with a
    question for the caller.
  - `needs_user`: the user has to act. `needs` is `{reason, message,
    kind}`.
    - `reason` comes from the agent's hand-off: `sign_in`,
      `irreversible`, `human_check` or `other`.
    - `kind` says what holds the task: `handoff` (the agent handed the tab
      over), `takeover` (the user took it), `wait` (the agent waits for
      the user to resume it), `permission`, or `zenius` (zenius can't hand
      this page over).
  - `stopped`: final. `stopReason` is one of:
    - `caller`: `sidebar.stop`;
    - `user`: the user pressed Stop or archived the task, or it was taken
      off the sidebar's list;
    - `limit`: the 60-minute limit;
    - `zen_quit`: Zen quit during a turn;
    - `off`: the user turned remote tasks off.
  - `failed`: final. The turn ended with an error, given as
    `error: {code, message}`.
- `title`: the user's Rename of the task, else the name of its first zenius
  task, if its first round started one, else its first message, on one line
  of at most 80 characters. A later round's zenius task doesn't change it.
- `turn`: how many turns have finished, counting from 0.
- `answer`: the agent's text at the end of the latest finished turn, at
  most 32 KB. Beyond that it's cut, with `answerTruncated: true`. Only the
  agent's text goes back: no page, tool result or file.
- `endsAt`: when the 60-minute limit stops the task. `endedAt`: when it
  stopped or failed.

`sidebar.send` starts a turn only when none is running and the task hasn't
ended. That means `idle`, or `needs_user` once the agent's turn is over.
While a turn runs or waits for the user, `send` fails with
`ZEN_REMOTE_TASK_BUSY`. `sidebar.stop` stops the running turn, and changes
nothing on a task that has already ended.

Limits, which are zenius's and not the user's to set:
- At most 2 remote tasks are `running` at once. A `start`, or a `send` that
  would make a third run, fails with `ZEN_REMOTE_LIMIT` `{limit:
  "running"}`.
- At most 20 starts in any 60 minutes. The 21st fails with
  `ZEN_REMOTE_LIMIT` `{limit: "hourly", retryAfterMs}`.
- A task stops 60 minutes after it started.
- When both limits apply, `start` reports the hourly one, since its
  `retryAfterMs` is a wait the caller can keep.
- When a limit refuses a request, the caller keeps it and tries again:
  once `retryAfterMs` has passed for the hourly limit, or once a running
  task has ended.

An ended task stays in `list` and `status` for at least 24 hours, archived
or not. Unarchive leaves it stopped: `send` still fails with
`ZEN_REMOTE_TASK_ENDED`. A task taken off the sidebar's list reads
`stopped`/`user` until Zen quits, and `ZEN_REMOTE_TASK_NOT_FOUND` after
that.

`zenius.agentSidebar.allowRemoteTasks` defaults to true, and about:config
lists it. Setting it to false turns remote tasks off:
- `start` and `send` fail with `ZEN_REMOTE_OFF`;
- active remote tasks stop, with `stopReason: "off"`;
- `status`, `list` and `stop` still answer.

For tests, prefs can lower the limits but never raise them:
`zenius.agentSidebar.remote.maxRunning`, `.maxPerHour` and
`.maxTaskSeconds`. `.windowSeconds`, the span the hourly limit counts, is
read only on a dev profile, as the `dev.*` methods are (see "Dev only").

A remote task's agent is told that its messages come from another of the
user's agents (the source), not from the user. Steps that can't be undone
stop as `needs_user` with `reason: "irreversible"`, for the user to take
through Take over: paying, sending a message or post as the user, sharing
with anyone but the user's own accounts or by a public link, deleting, and
changing account or security settings. A sign-in stops the same way with
`reason: "sign_in"` when it's to an account not known to be the user's, or
needs a password the agent wasn't given, a code from the user's phone or an
authenticator app, a passkey, or a one-time code on a site the user hadn't
visited before the task, which zenius won't take from the agent. A captcha,
or another check only a person can pass, stops with
`reason: "human_check"`. An account the source's messages call the user's
counts as theirs only when Zen was signed in to it before the task, so
sharing with any other stops as `irreversible`, and signing in as one as
`sign_in`. Everything else, the agent does on its own, signing in to the
user's own accounts included.

The Zen log names each call with its time and outcome, never its params.
These methods name no space, so the control gate never meets them. A remote
task's agent can't reach them: its MCP tools don't, and it has no shell.

### Earlier chats: the sidebar's agents

What the sidebar's own agents read of its earlier chats, through their
zenius server's `search_chats` and `read_chat` (agent-sidebar.md, "Earlier
chats"). Both methods only read. They take no `space`, so they show no step
of their own on a task.

| Method | Params | Result |
|---|---|---|
| `chats.search` | `{from, words?, limit?}` | `{text}` or `{refused}` |
| `chats.read` | `{from, id, at?}` | `{text}` or `{refused}` |

- `from` is what the sidebar gave the server as `ZENIUS_SIDEBAR_TASK`: its
  chat's id, or for Codex's Chats a value for the process they share. The
  sidebar answers only for a chat of its own whose turn runs now, and in
  Work only before a step of that turn can have brought in a page's words.
  Any other caller gets `refused`.
- `text` is for the agent as it is, at most 9,000 bytes of UTF-8. `refused`
  is one sentence for the agent on why it reads nothing, which the server
  gives as its tool's error.
- `words` are separated by spaces, 20 at most, and a chat matches by any of
  them. Without them, `chats.search` gives the newest chats. `limit` is how
  many chats it gives at most, 1 to 10, 5 unless given.
- `id` is a chat's, as `chats.search` gives it. An id that names no chat,
  one from a private window or the asking chat itself gets the same
  `refused`. `at` is a message's number, from `"1"`, or a place in one, such
  as `"12.4000"`, as a search's line or the last part gives it; without it,
  the chat's first message.
- They need a window where zenius's agent sidebar started; without one they
  fail with `ZEN_SIDEBAR_UNAVAILABLE`.

### Dev only

Registered only on a dev profile: pref `zenius.dev` is true, and the
profile's real path, links resolved, is under the real
`~/.zenius-dev/profiles/`, where `scripts/zen-dev.sh` makes its profiles. A
daily profile doesn't have them, even with the pref set in its `user.js`.

A result of `dev.evalChrome` or `dev.evalContent` carries at most 1000 items
in each array, Set, Map, typed array or object. One with more fails the call
(`ZEN_INTERNAL`, naming where, such as `result.log`) rather than coming back
cut: return it in parts.

| Method | Params | Result |
|---|---|---|
| `dev.evalChrome` | `{code, arg?}` | value of `code` run as chrome JS in the parent (expression, or function body if it isn't one; promises awaited) |
| `dev.evalContent` | `{space, page, code, arg?, privileged?, timeout?}` | value of `code` run in the page's world, or as chrome JS in its content process with `privileged: true` |
| `dev.stats` | none | `{[method]: {n, p50, p95, max}}` over recent calls |
| `dev.viewState` | none | each window's selected tab, active workspace and focused element, for I1 checks |
| `dev.registry` | none | `[{method, module, access, accessDeclared, i5, i5Declared}]`, sorted by method: each method's access level and I5 class, and whether its module declared them |
| `dev.answerClaim` | `{space?, allow?, timeout?}` | `{id, space, verdict}`: answers the claim prompt for `space` (any, without it) as the user would, `allow` default true, waiting up to `timeout` ms (15000) for the ask; `{verdict: null}` when the claim needed none. Send it alongside the `spaces.claim`. |
| `dev.answerFeedback` | `{action, title?, body?, number?, timeoutMs?}` | the user's answer on the feedback card, as its buttons give it: `action` is `send`, `postNew`, `comment` (on the issue `number`, which the report's search found), `copyAndOpen` or `discard`, with the card's `title` and `body` (by default the report's). It waits up to `timeoutMs` (10000) for a report to show, then returns the action's result (SPI "zenius feedback"), or `{answered: false}` if none showed. Send it alongside the `feedback.propose`. |

### Calls

| Method | Params | Result |
|---|---|---|
| `calls.cancel` | `{id}` | `{canceled}`: stops this connection's request `id` ("Frames", "Stopping a request"), which then gets no answer. `canceled` is `false` when that request has already answered, or never came. |

### Scripts

zenius mcp's script tool runs each script on a connection of its own,
whose script step the sidebar shows with the steps of its calls under it
(SPI "Each task's steps").

| Method | Params | Result |
|---|---|---|
| `script.begin` | `{space, purpose?}` | `{step}`: this connection's script step begins in the task `space`, running, titled with `purpose`, the agent's one line. Each step this connection's calls make in that task then carries `within: step`. One per connection: a second fails with `ZEN_INVALID_ARGUMENT`. Access `task`: it never waits for a takeover prompt. |
| `script.end` | `{outcome}` | `{ended}`: the step ends with `outcome`, `"ok"` or a zenius error code; anything else reads `"failed"`. `ended` is `false` once it has ended. A connection that closes first ends it `"stopped"`. |

When the user stops a running script in the sidebar, its connection gets
`{"event": "scriptStopped", "params": {"step"}}`, with no subscription,
after every frame sent before it, and then the runtime ends the
connection: the script's waits and page code stop, and nothing it sends
later runs or gets an answer. The socket closes once the client closes
its side, as the SDK does on the event, or 5 s later.

### Uploads

| Method | Params | Result |
|---|---|---|
| `uploads.wait` | `{space, upload?, timeout?}` | `{upload, state, outcome?, files?, host?, frameOf?, detail?}`: the answer to the task's upload card `upload` (`ZEN_UPLOAD_PENDING`'s `data.upload`), else to its latest. `state` is `"open"` when `timeout` ms (default 50000, at most 600000) pass with no answer; `"settled"` with `outcome` `"uploaded"`, `"declined"` or one of `ZEN_UPLOAD_REFUSED`'s reasons, each answer reported once, whether by the asking call or here; `"none"`, with `upload` null, when there's none to report. It only waits, and answers while the user holds the task too. |

### Events

| Method | Params | Result |
|---|---|---|
| `events.subscribe` | `{space?, page?, names?: [..]}` | `{ok}`, then event frames on this connection for every event matching one of its filters |

The core's events: `spaceCreated {space, name, createdBy, ownership,
profileId, source?}`, `spaceChanged {space, …}` with only the keys that
changed (`ownership, reason, source`, plus, as a hold begins, `reloaded:
"reload" | "get"` when the page the user holds loaded afresh, `carried:
true` when a field came back filled, `secret: true, secretBy: "agent"`
when the agent's hand-off said the step will show a secret, and `evidence:
{label: {reason: detail}}`, for each page the hold loaded afresh, the
evidence it had (the observe layer's reasons: `hooked`, `made`, `listed`,
`flagged`); or `secret` and `secretBy` (`"agent"`, `"user"`, or null when
it isn't secret) when the held step's mark changes during the hold: the
agent's `secret: true` then, or the user's own mark or its undoing in Zen;
or `paused`, or `stateText`, or `name`, or `agentWaiting`: `true` once a
`spaces.waitForControl` waits on the space, `false` 10 s after the last
one ended, or at once when control came back or the task ended; or
`accountsToRestore` when `spaces.noteAccount` changes the task's notes,
and with the change that ends the task while notes are left),
`spaceFinished {space, closedSpace}`, `pageClosed {space, page, tab}`,
`popup {space, page, tab, opener}`.

The observe layer's: `download {space, page, download, url, suggestedFilename,
state, path?, failure?}`, for each download in a task's page, so that a
client can show it with no call or wait of its own. `state` is `started` as
the download begins (when `page.waitForEvent` resolves for it), then once
either `finished`, with `path`, the file in the working folder, once it's
there, or `failed`, with `failure` as `download.failure` gives it
(`deleted` when `download.delete` came before the file moved in). A
download zenius refuses at its start has only `failed`, and its `download`
is `refused-<n>`, which no `download.*` method knows. `page` is the page's
label; `url` is cut to 256 characters; `suggestedFilename` is empty when
zenius refused the download before it had a file. A download that starts
while its tab shows a sign-in result is the user's, and has none.

### Self-check

The post-install self-check has a socket of its
own: `~/.zenius/selfcheck/<instance>.sock`, mode 0600 in a 0700 folder, which
the runtime opens at idle after the agents' socket. It takes the same frames
and sends the same hello, and it serves one method. Anything else there gets
`ZEN_UNSUPPORTED`, `dev.*` included. The agents' socket doesn't have the
method, and the sandboxed CLI can't reach this socket.

| Method | Params | Result |
|---|---|---|
| `selfcheck.run` | none (`{}`) | `{ok, timedOut, callerLeft, ms, waitedMs, window, dir, runtimeVersion, commit, zenVersion, error, checks: [{id, title, ok, failedStep, error, shots}]}`, once the run has ended and cleaned up; `window` is the mode its window opened in: `invisible` on a Mac's display (`corner` if its see-through step failed, and the log says why), `offscreen` on another display, `floating` on a headless Zen, unless a dev Zen's test chose another |

- One run goes at a time. The call answers when the run ends, within its
  120 s limit plus 10 s, after any wait.
- While Zen is the app in front, the run waits before its window opens, for
  up to 60 s: a window opened then would take Zen's focus from the user's
  window for a moment. It opens once Zen is in the background, right after a
  check that it is. Meanwhile the call is held (as in "Held calls" above): a
  request with `"progress": true` gets `{id, held: true, reason:
  "zen-in-front"}`, then `{id, held: false}` when the wait ends. The run's
  limit starts after it. `waitedMs` is how long it waited (0 if it didn't).
  If Zen stays in front for the whole wait, nothing opens or runs, and
  `error` says Zen stayed in front. A headless Zen has no front app, so
  there a run doesn't wait.
- Only the connection that started a run can stop it, by closing. The result
  then has `callerLeft: true`.
- `dir` is the run's folder, `~/.zenius/selfcheck/<instance>/<time>/`. It
  holds `summary.json` (the result without `dir`) and a PNG per step. At each
  start, retention there keeps the runs of the last 7 days, at most the 10
  newest.
- `commit` is `""` on a profile that `install.sh` didn't fill. The top-level
  `error` is a failure outside the checks, such as a window that didn't open,
  and null otherwise.

### Hub

An app of the user's own, a hub on their computer that shows their tasks and
chats on their phone and relays their answers, has a socket of its own:
`~/.zenius/hub/<instance>.sock`, mode 0600 in a 0700 folder, which the
runtime opens at idle after the agents' socket, for an instance with a plain
name only, and closes at shutdown. It takes the same frames and sends the
same hello. It has no method registry and no gates, only the methods below.
The agents' socket has none of them, and the sandboxed CLI can't reach this
socket.

Only a client that holds the key gets in. The key is in
`~/.zenius/hub/key`, a file the hub's own setup writes. zenius never writes
or prints it.
- The file's content, less one trailing newline, is the key: 32 to 256
  printable ASCII characters (0x21 to 0x7e).
- The file must be a regular file, not a link, with no group or other
  permission bits, of at most 1 KB. Otherwise the hub is off, and zenius's
  log says why, never with the key.
- zenius reads it at each `hub.auth`, so a new key, or a removed file,
  counts from the next connection on. A connection already in stays in.

| Method | Params | Result |
|---|---|---|
| `hub.auth` | `{key}` | `{ok: true, methods}`: the methods below |
| `hub.list` | `{since?, watch?}` | `{conversations}`; with `watch`, `hub.list` events |
| `hub.peek` | `{space, width?}` | `{mimeType, base64, width, height, url, title, at}` |
| `hub.steps` | `{space, watch?}` | `{space, steps}`; with `watch`, `hub.step` events |
| `hub.chat` | `{taskId}`, `{space}` or `{chatId}`, and `watch?` | a Work chat: `{taskId, spaces, title, state, busy, queued, archived, pinned, pinnedAt, messages}`; a Chat: `{chatId, title, harness, page, tabPage, tabOpen, busy, queued, offer, messages}`; with `watch`, `hub.chat` events |
| `hub.reply` | `{taskId, text?, images?}` or `{chatId, text?, images?}` | `{taskId, queued}` or `{chatId, queued}` |
| `hub.editLoss` | `{taskId, id}` or `{chatId, id}` | `{taskId, id, loss}` or `{chatId, id, loss}` |
| `hub.edit` | `{taskId, id, text?, images?}` or `{chatId, id, text?, images?}` | `{taskId}` or `{chatId}` |
| `hub.answer` | `{taskId, id, answers}` or `{chatId, id, answers}` | `{taskId}` or `{chatId}` |
| `hub.permission` | `{taskId, id, optionId}` | `{taskId}` |
| `hub.continue` | `{chatId}` | `{chatId, taskId}` |
| `hub.stop` | `{space}` | `{space, stopped}` |
| `hub.rename` | `{taskId, name}` | `{taskId, title}` |
| `hub.pin` | `{taskId, pinned}` | `{taskId, pinned}` |
| `hub.archive` | `{taskId, archived}` | `{taskId, archived}` |
| `hub.unwatch` | `{space}`, `{taskId}`, `{chatId}` or `{list: true}` | `{ok}`: false when this connection had no such watch |

- A frame is at most 16777216 bytes (16 MiB), its line with its newline,
  from the first one on, `hub.auth`'s too: a client that holds no key yet
  can't have zenius hold a line as long as it likes. A longer one gets
  `ZEN_HUB_LIMIT`, with `data.limit: "frame"` and `data.max`, and `id` null,
  as soon as zenius has read past the cap: none of it runs, zenius never
  holds it whole, and it closes the connection once the error is out. The
  images below fit in one frame within their limits.
- The first frame must be `hub.auth` with the key, which zenius compares in
  constant time. Anything else first gets `ZEN_HUB_UNAUTHORIZED`: a line that
  isn't a JSON object gets it after the usual `ZEN_INVALID_ARGUMENT`, both
  with `id` null. A wrong key gets `ZEN_HUB_UNAUTHORIZED` too, and no usable
  key file `ZEN_HUB_OFF`. Either way zenius then closes the connection, once
  its frames are out. Frames sent behind a `hub.auth` wait for its answer,
  and run only if it let the connection in.
- One `hub.auth` per connection. After it, any other method gets
  `ZEN_UNSUPPORTED`, and the connection stays: the agents' methods,
  `dev.*`, and `hub.auth` again, whose key zenius doesn't read. A line that
  isn't a JSON object gets the usual `ZEN_INVALID_ARGUMENT`, and the
  connection stays too. zenius's log gets each call's method, time and
  outcome, never its params, an image's bytes among them.
- `hub.auth`'s `methods` lists the methods below, so a hub knows what this
  zenius has: one before 0.2.11 lists none of `hub.editLoss`, `hub.edit`,
  `hub.answer`, `hub.permission`, `hub.rename`, `hub.pin` and
  `hub.archive`, nor does its `hub.reply` take `images`.
- `space` is a task's id, as `spaces.list` and the task feed give it (SPI
  "The task feed"): a task's Space, live or ended, or a Space an agent
  claimed. Any other, a Space of the user's own included, is
  `ZEN_HUB_NOT_FOUND`.
- `taskId` is a task's id in the sidebar's directory (its uid), as
  `sidebar.start` gives one. A task another program drives, such as a CLI
  agent's, is listed there but has no chat: `ZEN_HUB_NOT_A_CHAT`.
- `chatId` is a Chat's id (its uid in the chats file), as `hub.list` gives
  it. A private window's Chat has none: it's never listed and can't be
  named, and no method acts in a private window. An unknown `chatId`, or a
  `taskId` given as one, is `ZEN_HUB_NOT_FOUND`.
- `id` is a message's id, as `hub.chat` gives it, in the chat that `taskId`
  or `chatId` names. When the chat has no message with that id now (an edit
  took it, or there never was one): `ZEN_HUB_NOT_FOUND`, with
  `data.messageId`.
- `hub.list`, `hub.peek`, `hub.chat`, `hub.reply`, `hub.continue`, and the
  methods that act on a chat's message or a task's menu (`hub.editLoss`,
  `hub.edit`, `hub.answer`, `hub.permission`, `hub.rename`, `hub.pin`,
  `hub.archive`) need a window where zenius's agent sidebar started. Without
  one: `ZEN_SIDEBAR_UNAVAILABLE`, with `data.reason: "no_sidebar"`.
  `hub.stop` works without it.
- A well-formed call that can't act now gets `ZEN_INVALID_ARGUMENT` with
  `data.reason`, as listed under each method. A malformed param gets
  `ZEN_INVALID_ARGUMENT` naming it, with no `data.reason`.
- `hub.peek` and `hub.stop` are a task's: a Chat's turn has no Stop from
  the phone, and its tab no picture. `hub.permission` and the task menu's
  methods are a Work task's too: only a Work chat has a permission, and the
  menus of a Chat and of another program's task aren't the phone's.

`hub.list` gives the sidebar's conversations, Work's and Chat's, newest
`activeAt` first.
- `since` is a time in ms since the epoch: only those active at or after it
  are listed. By default 0: all the sidebar keeps.
- Each row has:
  - `kind`, `"work"` or `"chat"`, and `id`, its `taskId` or its `chatId`;
  - `title`, its name as its directory shows it;
  - `harness`, its agent's id as the sidebar keeps it (`"claude"`,
    `"codex"`, `"gemini"`);
  - `busy`, whether a turn runs, and `queued`, how many messages wait for
    its end;
  - `activeAt`, when it last changed (a message, or an answer's words), in
    ms since the epoch.
- A Work row also has `state`, `spaces`, `archived`, `pinned` and
  `pinnedAt`, as `hub.chat` gives them, and `remote`: a remote task, whose
  caller sends its messages, so `hub.reply` and `hub.edit` refuse it. An
  archived task is listed too (`archived: true`), so the phone can
  unarchive it.
- A Chat row also has:
  - `page`, the page its last question was asked about, as its row in
    Chat's directory names it: `{url, title}`, the url without its query or
    fragment (a local file's is its name alone, as the sidebar shows it),
    or null;
  - `tabPage`, the page its tab shows now, in the same form, or null when no
    tab shows it;
  - `tabOpen`, whether a tab shows it now (`hub.reply` and `hub.continue`
    need one). A Chat no tab shows, which the chats file keeps, is listed
    too;
  - `offer`, whether its Continue in Work offer is up;
  - `text`, one line of its newest words, as a preview: its last answer's
    first line, or while a turn runs, its question's; at most 160
    characters.
- A task another program drives (Work's External agents) isn't listed: it
  has no chat, and the task feed gives the hub those.
- With `watch: true`, `{"event": "hub.list", "params": {change, ...}}`
  events come after the call's answer, and applied to it they keep a copy
  of the list:
  - `change: "update"`, `row`: the row as it is now. A row the copy doesn't
    hold yet goes in: a new conversation, or an older one active again.
  - `change: "remove"`, `kind`, `id`: the user removed it, or the sidebar
    let it go.
  - A row's updates come at most once a second, each with the row as it is
    then.
  - One list watch per connection: a second `watch: true` replaces it, and
    `hub.unwatch` with `{list: true}` ends it.

`hub.peek` gives what the sidebar's live card paints: the task's front tab,
while it's a page of the agent's own and the agent has the task.
- The whole viewport, `width` pixels wide (an integer from 160 to 1024,
  480 by default) and as tall as it comes at that width up to 1024 (a taller
  one's top), as a JPEG in `base64`.
- `url` is the page's address without its query or fragment, where a token
  may be; a local file's is its name alone, as the sidebar shows it.
  `title` is the page's title, or `""` when that's its address.
  `at` is when it was painted, in ms since the epoch.
- When there's none, `ZEN_HUB_NO_PICTURE` says why in `data.reason`:
  - `held`: the user holds the task (a hand-off or Take over), or a takeover
    prompt paused it. The user may type there, a password among the rest.
  - `ended`: the task ended, and its pages are the user's.
  - `no_page`: its front tab isn't a page of the agent's, as with a tab the
    user opened from it, or it has none. A Space an agent claimed has none
    the card paints.
  - `busy`: the page didn't paint in time.
- One picture of a task is painted at a time, and the calls that come
  meanwhile get it, whatever width they ask. One under a second old goes
  again to a call at its width. The refusals above are checked at every
  call, a picture that goes again included.

`hub.steps` gives the task's steps as the sidebar shows them (SPI "Each
task's steps"), oldest first. A navigation's text shows the page's origin
alone. With `watch: true`, a `{"event": "hub.step", "params": {space,
step}}` comes as each step begins and as it ends, with the same `step.id`.

`hub.chat` gives a Work chat of the sidebar's, as its panel shows it, by its
`taskId` or by the `space` of a task it drives.
- `messages` is the chat's messages in the tasks file's form: no tool
  inputs or results, no attached file's contents (an image's thumbnail goes,
  as the panel shows it), and of an ask's answer only the card's summary,
  with secret answers masked. Each has an `id`, a number that names it while
  the chat has it, and the live state the file doesn't keep:
  - an answer's `state`: `"streaming"` while its words come;
  - a thought's `ms`: null while it's open. A thought shows once it has words;
  - an ask's or a permission's `answer`: null while it's open (their forms
    are below);
  - a step's `status`, `"in_progress"` while it runs, and a script's lines'
    outcomes.
  A message the panel doesn't show, such as zenius's own prompt in the
  user's place, isn't there. No URL has its query or fragment, and a local
  file's is its name alone: a question's `page`, and the pages of the chat
  that a task's first question carries from Continue in Work (`carried`).
- `title` is the task's name as the sidebar shows it: the user's Rename,
  else the one round one settled, whatever its later zenius tasks are
  called. `state` is its state in the directory,
  `{state, text, why?, since}`. `busy` says whether a turn runs, `queued`
  how many messages wait for its end, `spaces` lists the zenius tasks it
  drives, and `archived` says whether the user archived it (read-only in
  the sidebar until they unarchive it). `pinned` says whether it's pinned
  (Pinned, at the top of All tasks, newest pin first), and `pinnedAt` since
  when, in ms since the epoch, or null.
- With `watch: true`, `{"event": "hub.chat", "params": {taskId, change,
  ...}}` events come after the call's answer, and applied to it in order
  they keep a copy of the chat:
  - `change: "add"`, `message`: a new message, after the others.
  - `change: "update"`, with `message` as it is now, or with `id` and
    `append`, text that goes at the end of an answer's or a thought's `text`
    when that's all that changed. A message's updates come at most every
    150 ms, each with its content as it is then, except that the updates
    due go at once before a `state` event: a turn's end comes after its
    answer's last words.
  - `change: "remove"`, `ids`: messages that went, by an edit or a thought
    the sidebar dropped.
  - `change: "state"`, with `state`, `busy`, `queued`, `spaces`, `title`,
    `archived`, `pinned` and `pinnedAt` as they are now: one of them
    changed, such as a turn's start or end, a Rename, an archive or an
    unarchive, a Pin or an Unpin.
  - The user removed the chat (or the sidebar let it go, as it does the
    oldest finished tasks past its list's cap): a last `change: "state"`
    with `removed: true`, and no `remove` for its messages. The watch ends
    with it.
- A connection watches at most 16 chats and 16 tasks' steps
  (`ZEN_HUB_LIMIT`, `data.limit` `"chats"` or `"spaces"`, and `data.max`).
  A removed chat's watch frees its place, and watching a chat again starts
  from the new answer. A connection's watches end when it closes.

With `chatId`, `hub.chat` gives a Chat as its panel shows it, as it gives a
Work chat.
- `messages` is in the chats file's form: an attached file by its name
  alone, and no page text. The ids and the live state are as a Work chat's.
  A question carries `page`, `{url, title}`, the page it was asked about,
  the url without its query or fragment (a local file's is its name
  alone). A message from the phone carries `source: "phone"`.
- `title`, `harness`, `page`, `tabPage`, `tabOpen`, `busy`, `queued` and
  `offer` are as in `hub.list`'s row.
- With `watch: true`, `hub.chat` events have `chatId` in place of `taskId`,
  and the same changes. A `state` change carries `title`, `page`,
  `tabPage`, `tabOpen`, `busy`, `queued` and `offer`. The tab going to
  another page is one, and those come at most once a second.
  - A Chat whose tab closes stays, with `tabOpen` false. Once a tab shows it
    again (its directory row's Open), under the same `chatId`, the watch
    follows it there, with the same message ids.
  - One the user removes, or the sidebar lets go (the chats file keeps the
    newest): a last `change: "state"` with `removed: true`, and the watch
    ends with it.
- Chats count with Work chats toward a connection's 16 watched chats.

`hub.reply` sends the user's message into a Work chat, as the composer's
Enter does: at once when the agent is idle (`queued: false`), else when its
turn ends (`queued: true`). Two things the Enter does at the computer it
doesn't: it never answers an ask the agent has open, so it waits in the
queue while the user answers there, and it never hands back a task the user
holds (a hand-off or Take over).
- It's marked as from the phone. The panel says "from your phone" over it,
  and its turn tells the agent that the user may be away from the computer:
  steps that can't be undone (paying, sending as the user, sharing,
  deleting, account changes) wait for the user there, through a hand-off,
  even when the message asks for them. So do the sign-ins and human checks
  that every turn hands to the user, such as a sign-in to an account not
  known to be theirs, or a captcha. An account the message calls the
  user's counts as theirs only when Zen was already signed in to it before
  the task.
- `text` is at most 8192 bytes of UTF-8, and not blank. With `images`, the
  photos that go with it (below), it may be blank or absent: the
  question is then the composer's default for files ("Explain this.", or
  the user's own default), as the panel's.
- At most 5 of the phone's messages wait in a chat's queue (`ZEN_HUB_LIMIT`,
  `data.limit: "queued"`). The user's Stop puts what waits back in the
  box, as it does any message, and Edit on a queued row that message alone:
  `queued` falls, a phone's message frees its place, and what the user
  sends again from the box is their own, no longer marked as from the
  phone.
- A remote task, whose caller sends its messages: `ZEN_INVALID_ARGUMENT`,
  with `data.reason: "remote"`. An archived task: `"archived"`.

With `chatId`, `hub.reply` sends the user's message into a Chat, as its
composer's Enter does: at once when the agent is idle, else when its turn
ends. It goes with the page its tab shows when it goes out, as the Enter's
does.
- It's marked as from the phone: the panel says "from your phone" over it.
  A Chat's agent only reads that page and offers Work, so its turn needs
  none of the phone's rules above.
- When no tab shows the Chat: `ZEN_INVALID_ARGUMENT`, with `data.reason:
  "tab_closed"`. A message that still waits when the Chat's tab closes goes
  with the tab, as the composer's does: it's never sent, and a watch sees
  `queued` 0 and no `add` for it.
- `text`, `images`, and the 5 of the phone's messages that may wait, are as
  for a Work chat. A message that waits in the queue waits with its images.

`hub.editLoss` gives what the panel's edit box says under the question's
text before the edit goes. `loss` is the box's line, word for word, when
sending the edit makes the agent forget steps or messages (for example
"Sending this edit takes the agent back before the last 3 steps above, and
it forgets them. The pages stay as they are. To keep them, send a new
message instead."), or null when it forgets nothing. It's refused as
`hub.edit` would be now, so a phone that gets an answer can send the edit.

`hub.edit` is the panel's Edit, then Send, of the user's question `id`.
- The question and everything after it go (a watch's `remove`, with their
  ids), and the edited question goes at once in their place (a watch's
  `add`). It keeps the passage, the files and a task's carried chat the
  question had, as the panel's Edit does; the phone's images go after its
  files.
- A question the sidebar read back from the chat's saved form keeps only
  its files' names, which `hub.chat` still shows: one from before Zen last
  started, or in a Chat one a tab got back from that form (Undo Close Tab,
  or a duplicated tab's copy). Its edit goes without those files, as the
  panel's does, and `text` is then as for a question with no files.
- When the agent forgets something, the chat gets the note the panel's
  edit adds ("The agent went back before the last 3 steps above, and forgot
  them."), as a watch's `add`, before the edited question's.
- It's marked as from the phone (`source: "phone"`): the panel says "from
  your phone" over it, and a Work turn gets the phone's rules, as
  `hub.reply`'s does. (The panel's own Edit makes a question the user's own
  words at the computer.)
- A Chat's edit goes with the page its tab shows then, as the panel's Edit
  does.
- As with `hub.reply`, these are the user's words: a task that had ended
  comes back as it would for their Enter, and a task the user holds stays
  theirs.
- `text` is at most 8192 bytes of UTF-8. It may be blank or absent only when
  the question has a passage or files its edit keeps, or images come: the
  question is then the composer's default for those, as the panel's.
- The edit never waits in the queue. Refusals, `ZEN_INVALID_ARGUMENT` with
  `data.reason`:
  - `"not_a_question"`: `id` names a message that isn't one of the user's
    questions (an answer, a step, a note, an ask).
  - `"busy"`: a turn runs (the panel's Edit waits for its end too).
  - `"archived"`: the task is archived.
  - `"remote"`: a remote task, whose caller sends its messages.
  - `"tab_closed"`: no tab shows the Chat.
  - The images' refusals, below.

`hub.continue` is the offer's Continue in Work, from the phone. With the
Chat's offer up, a new Work task in the window of the Chat's tab asks the
offer's question as the panel's press does: the question as it was, then
"Continue in Work.", the chat carried. Its first question is marked as from
the phone, and its turn gets the phone's rules, as `hub.reply`'s Work
messages do. The Chat gets its "Continued in Work" note, which leads to the
task.
- `taskId` is the new task's, for `hub.chat`.
- Nothing on the user's screen changes: the panel doesn't open or change
  its mode, and no window or tab comes forward. A panel that shows the Chat
  goes on showing it, with the note.
- When the offer isn't up: `ZEN_INVALID_ARGUMENT`, with `data.reason:
  "no_offer"`. When no tab shows the Chat: `"tab_closed"`.

`hub.stop` is the user's Stop. For a task the sidebar drives, it's the
panel's Stop: the turn ends, what waits goes back in the box, and a remote
task ends for its caller, stopped by the user. For another program's task,
it's the strip's Stop, and that agent's next call fails saying the user
stopped it (`ZEN_TASK_SPACE_INACTIVE`, `data.reason: "stopped"`). `stopped`
says whether something ran that the Stop ended.

An agent's question for the user, its ask card in the panel, is in
`hub.chat` as `{id, role: "ask", from, title, questions: [{key, text,
header, multi, options: [{value, label, description}], other, secret}],
answer, credential}`. `answer` is null while it's open, then `{action,
summary}`: `"accept"` with what the card shows after its arrow, `"decline"`
for Skip, or `"cancel"` when it ended with its turn.
- `credential` is true for an ask for a password or a code, by the panel's
  own test: a question with `secret`, a question headed "Code", or words in
  its title, questions or headers that ask for a password, a one-time code,
  a card number and the like, in English or Chinese. Else false. The panel
  masks all such an ask's fields and keeps none of its answer. Such an ask
  is answered at the computer only, Skip included.

`hub.answer` is the ask card's Send, or with `answers` null, its Skip.
- `answers` is `{<key>: {picks?, text?}}`, by each question's `key`.
  `picks`: the values of the options the user chose, one, or more for a
  `multi` question. `text`: the words in its field, for a question with
  `other`, or one with no options. Every question needs a pick or words. All
  the words together: at most 8192 bytes of UTF-8.
- The card shows the answer as it shows one given at the computer, and the
  agent gets it in its request's shape.
- Refusals, `ZEN_INVALID_ARGUMENT` with `data.reason`:
  - `"not_an_ask"`: `id` names a message that isn't an ask.
  - `"answered"`: the ask isn't open now: answered, skipped, or ended with
    its turn.
  - `"credential"`: an ask for a password or a code (`credential` true).
  - `"incomplete"`: a question has neither a pick nor words.
  - `"bad_answer"`: a key that isn't a question's, a pick that isn't one of
    its options' values, more than one pick for a question that isn't
    `multi`, or words for a question that takes none.

An agent's request to take a step, its permission card in the panel, is in
`hub.chat` as `{id, role: "permission", title, options: [{id, name, kind}],
answer}`. `title` is the step the agent wants to take; `kind` is
`"allow_once"`, `"allow_always"`, `"reject_once"` or `"reject_always"`;
`answer` is null while it's open, then the chosen option's `id`, or
`"cancelled"`. Only a Work chat has one: there a permission reaches the user
only for a zenius step the chat shows.

`hub.permission` is a press of one of its options' buttons, as in the
panel: the agent gets that option. `optionId` is an option's `id`.
- Refusals, `ZEN_INVALID_ARGUMENT` with `data.reason`:
  - `"not_a_permission"`: `id` names a message that isn't a permission.
  - `"answered"`: it isn't open now.
  - `"no_option"`: `optionId` isn't one of its options' ids.

A Work task's upload card ("Attachments a Work task uploads" above) is a
permission row too: `{id, role: "permission", title, options, answer,
files: [{name, kind, size, thumb}], host, frameOf, result}`. `title` has
the words of the task's Needs you line, host first, with the whole name:
"Upload to visa.example: passport.jpg", "Upload to upload.example: 2
files". The host and the name are each in an isolate (U+2068, U+2069). An
app that cuts the title at its end cuts the name, never the host.
`options` are exactly `{id: "upload", name: "Upload", kind: "allow_once"}`
and `{id: "skip", name: "Don't upload", kind: "reject_once"}`; `frameOf`
is the tab's host when the input is in another site's frame, else null;
`result` is the card's line once it's answered ("Uploaded to
visa.example.", "Not uploaded: the task was stopped."), else null.
`hub.permission` answers it as the card's buttons do, with the same
refusals. Upload starts putting the files in; the result comes in
`hub.chat`'s watch.

`hub.reply` and `hub.edit` take `images`, `[{mimeType, base64, name?}]`:
the photos that go with the message, after its other files. Chats take them
too, as their composer does.
- `mimeType` is `"image/jpeg"`, `"image/png"`, `"image/webp"` or
  `"image/gif"`, and the bytes must be of that type: their first bytes are
  checked. `base64` is the image's bytes in standard base64 (RFC 4648,
  section 4): padded, with no line breaks or spaces. `name` is the file
  name its chip shows, at most 120 code points; by default `"photo.jpg"`
  (or `.png`, `.webp`, `.gif`).
- At most 8 images a message, each at most 3670016 bytes (3.5 MiB) once
  decoded, and all of a message's together at most 10485760 bytes (10 MiB):
  `ZEN_HUB_LIMIT`, with `data.limit` `"images"`, `"image_bytes"` or
  `"message_bytes"`, and `data.max`.
- Bad base64, or an image the browser can't open: `ZEN_INVALID_ARGUMENT`,
  with `data.reason: "image_unreadable"`. Another type, or bytes not of
  their type: `"image_type"`.
- Each is read as the panel reads an attached image: scaled to at most 1568
  px on its longer side, with the panel's thumbnail. In Work, `hub.chat`'s
  question then has it as it has an attached image, with its size (`info`)
  and its thumbnail; in a Chat, by its name.
- No image reaches the chat or the agent unless all of the call's pass, and
  a refusal leaves the chat as it was.

`hub.rename`, `hub.pin` and `hub.archive` are a task's menu's Rename, Pin
or Unpin, and Archive or Unarchive, for a Work task `hub.list` lists, by
`taskId`. A remote task has them too, as its menu does.
- `hub.rename`: `name` is a string of at most 8192 bytes, taken as the
  Rename box takes it: one line, cut at 80 characters. A blank one gives
  the task its own name back, and one left as the task shows it renames
  nothing, as the box's Enter. `title` is the name the task shows now. A
  Rename only shows, in Zen and here: the zenius tasks keep the names their
  agent gave them (`spaces.list`).
- `hub.pin`: `pinned` true pins the task (Pinned, at the top of All tasks,
  newest pin first); false unpins it. Already so: nothing changes. Pinned
  holds 20 tasks at most: `ZEN_HUB_LIMIT`, with `data.limit: "pins"` and
  `data.max: 20`. An archived task can't be pinned: `ZEN_INVALID_ARGUMENT`,
  with `data.reason: "archived"`.
- `hub.archive`: `archived` true archives the task, as the menu's Archive:
  it goes to Archived, a turn that runs stops as at the panel's Stop (a
  remote task ends for its caller), its tabs stay, and its pin goes. False
  unarchives it. Already so: nothing changes. Nothing else on the screen
  changes: a panel that shows the task shows it archived, where the menu
  moves its own panel on.
- A Pin or an Unpin is a `state` change for a watched chat, and a row
  update for a list watch, as a Rename and an archive are.

### Problem reports

`zenius feedback` reports a problem with zenius itself. The runtime composes
the report from the client's fields and its own data, and the agent
sidebar's card shows it to the user, who sends it to zenius's GitHub issues
with their own `gh`, copies it to GitHub's form, keeps working on it with
the agent, or discards it. Nothing goes out before the user's click, and
the caller gets only the outcome.

| Method | Params | Result |
|---|---|---|
| `feedback.compose` | `{line, cli: {version, protocol, commit?, sandboxed?}, node, doctor?, source?}` | `{id, title, body}`: the report, kept under `id` for an hour, 20 at most. Each field is held to a narrow shape, and any other is left out. `line` is the one free text: its first 2,000 characters are cleaned to one line of at most 300, with links, email addresses and the home folder's path taken out. `doctor` is at most 40 `{id, status}`. `source` says who writes the report, as `spaces.create`'s says who drives a task, and is cleaned the same way: a field outside its set is left out. The runtime keeps it beside the report for the sidebar's card, never in the report's text. The runtime adds its own version and install commit, Zen's version, the OS, whether the instance is the default one, its last 20 calls from clients, oldest first, and the last one that failed since Zen started. A call keeps only its method's name, its time and its outcome (`"ok"`, the error's code, or `"stopped"` for one its client canceled or whose connection closed, which is no failure): no params, results or messages. `feedback.*` calls and the status reads `zenius doctor` makes (`browser.version`, `browser.health`, `browser.methods`) aren't kept. The title is `zenius <cli.version>: <code> in <method>` for the last failed call, the same one the body names, or `zenius <cli.version>: a problem report` when the body names none. A field that doesn't fit: `ZEN_INVALID_ARGUMENT`, naming it |
| `feedback.propose` | `{id, waitMs?}` | `{outcome, number?, url?}`: shows the report in the card and waits for the user's answer, for `waitMs` at most (default and limit 600000). `outcome` is `"posted"` or `"commented"` with the issue's `number` and `url` in zenius's repository, `"copied"`, `"deferred"` or `"discarded"`; `"pending"` when the wait ends first or the caller's connection closes. `"deferred"`: the user wants to keep working on the report with the agent before anything goes out. Nothing was sent, and the next report can show at once: compose the revision as a new report. The card stays until the user answers; proposing the same `id` again waits again, and once answered it returns that outcome at once, so an answered report never shows again by a proposal. For 10 minutes after a Discard, no report shows (the cooldown): `ZEN_FEEDBACK_DECLINED`. Only the user can end it early, by undoing the Discard in the card, which shows that report again under its `id`: a proposal of the `id` then waits again. No sidebar to show the card: `ZEN_UNSUPPORTED` at once, with `data.reason: "no_sidebar"`. Another report waits for the user: `ZEN_FEEDBACK_PENDING` |

### The update prompt

Zen's app menu can offer a newer zenius the way it shows Zen's own pending
update: Firefox's app-menu doorhanger at the menu button, "zenius <x.y.z> is
ready", with Quit and update and Not now. After Not now, Zen's update badge
sits on the menu button, and a row at the top of the app menu does what Quit
and update does. The release installs once Zen has quit. It comes in one of
two ways, never in both at once:

- an installer that waits for Zen's next quit offers it while it waits
  ("An installer that waits", next);
- where none does, zenius gets a new x.y ready itself ("zenius's own
  updates", after that).

While another doorhanger is up there (Zen's own update, say), the offer shows
as that row, and as the badge once that doorhanger is put away.

On a Mac the badge and the row show only while Zen's menu button is shown.
Zen hides it there in its default layout, Only Sidebar, unless the pref
`zen.view.mac.show-three-dot-menu` is true. Zen's settings have no switch
for that pref, and `about:config` doesn't list it: the user adds it there,
as a Boolean, `true`. The doorhanger opens either way.

**An installer that waits** offers its release through `zenius update offer
<x.y.z>`, a command that agents' help and the Skill don't list. Its
doorhanger comes back a day after it last showed.

| Method | Params | Result |
|---|---|---|
| `update.offer` | `{version}` | `{shown}`: `"prompt"` (the doorhanger) or `"badge"` (the badge and the row). It takes the place of a release that zenius offers itself. Offered again, a release already up stays as it is, but the doorhanger comes back once the day has passed. `ZEN_INVALID_ARGUMENT` when `version` isn't `x.y.z`, isn't newer than the runtime, or isn't the release `~/.zenius/update/pending.json` names |
| `update.withdraw` | `{}` | `{removed}`: takes the installer's release away, with its doorhanger, badge and row, and says whether that was up. One that zenius offers itself stays |

- Only the release the installer names in `~/.zenius/update/pending.json`
  (`{"version": "<x.y.z>", ...}`) shows. The installer writes it while it
  waits and removes it when it stops, after `update.withdraw`. An agent in
  the sandbox can't write there, so it can't put up a prompt whose click
  would quit Zen with nothing to install. A click on Quit and update reads
  the file again: if it no longer names the release, as when the installer
  stopped without reaching Zen, the offer goes and Zen stays open. An
  installer killed before it could remove the file leaves the click nothing
  to tell: Zen then quits, and nothing installs the release or reopens Zen.
- Quit and update writes `~/.zenius/update/quit.json`,
  `{"version":"<x.y.z>","at":<epoch seconds>}` with no spaces, then quits Zen
  as the app menu's Quit does: Zen's quit checks, which may cancel (a page's
  "Leave page?", a download), then the quit, in which Zen saves its session
  as at any quit. A cancelled quit takes the marker back and leaves the
  badge. The installer can take a quit with a fresh marker for its release
  as the user's click, and open Zen again after the install. It removes the
  marker once it has read it.
- The words say Zen opens again by itself, so the user leaves it to the
  installer, and promise the tabs, "Quit now, and Zen opens again by itself
  in a few seconds, with your tabs and windows.", only when Zen's own
  setting brings them back (`browser.startup.page` 3, Zen's default).
  Otherwise Zen keeps only pinned tabs at start, and the words are "Quit
  now, and Zen opens again by itself in a few seconds."
- `~/.zenius/update/prompted.json` keeps when the doorhanger last showed or
  was put off, for the day. It stays after a withdraw.

**zenius's own updates.** Where no installer waits, zenius asks GitHub once a
day for its latest release. A new x.y it downloads and checks, and only then
offers. The release installs at Zen's next quit, through a script of its own,
and Zen opens again by itself only after a click on Quit and update. No method
belongs to any of this: a program that calls zenius can neither start an
update nor take one away.

- **Where it runs.** Only where zenius was installed from a release's
  package, which the profile's `zenius/install.json` says (`"from":
  "release"`): never from a checkout. And never on a home with an installer
  that waits: `prompted.json` or `pending.json` in `~/.zenius/update/`, or a
  valid `update.offer`, ends it until Zen's next start, which finds those
  files again. A dev profile never asks GitHub. It asks the server that its
  pref `zenius.dev.updateCheckURL` names, over `http:` on 127.0.0.1, ::1 or
  localhost, or no one.
- **The off switch.** The pref `zenius.update.check`, which `about:config`
  lists as true. False ends the check and whatever it's at, takes an offer
  that's up away at once, and lets no quit install a release. An installer's
  offer isn't its business.
- **When it asks.** Once in 24 hours at most, counted from the last attempt,
  whatever came of that, over restarts too. The first attempt after a start
  waits two minutes.
- **What it asks.** One `GET` of
  `https://api.github.com/repos/zhuconv/zenius/releases/latest`. When that
  names a new x.y, one more of that release's own answer,
  `.../releases/tags/v<x.y.z>`, and, unless they're here already, of its two
  files, `install.sh` and `zenius-<x.y.z>.tar.gz`, from
  `https://github.com/zhuconv/zenius/releases/download/v<x.y.z>/`. GitHub
  redirects those two to `https://release-assets.githubusercontent.com`, and
  zenius follows that one redirect, to that host alone. Every request says
  `User-Agent: zenius`, `Accept-Language: *`, which stands in for the user's
  languages, and `Accept`: `application/vnd.github+json` for the two answers,
  `*/*` for the files. None has cookies or other credentials, a referrer, or
  anything about this computer or its zenius. Zen adds its usual headers, as
  to any site, such as `Sec-GPC` while that setting is on. An answer gets 30
  seconds and 1 MiB at most, a file 10 minutes, 64 MiB, and not a byte more
  than its release says.
- **What it takes from the answers.** Of the daily one, the version alone:
  `tag_name`, when it reads `v<x>.<y>.<z>`, each part 0 or a number from 1 to
  9999 with no leading zero, and neither `draft` nor `prerelease` is true. Of
  the release's own, that same version, and each file's size and SHA-256.
  zenius makes every address itself, from the three numbers, but for that
  redirect's. An attempt that fails changes nothing the user sees: what was
  on offer stays, and the next attempt waits its day.
- **When a release is ready.** Both files are on disk with those sizes and
  SHA-256s, `install.sh` names this version and that package's SHA-256, and
  the package is of this version too. The files are read again before each
  doorhanger, at the click, and once more as Zen quits. Nothing of the
  release runs before that.
- **What a click needs.** The Node that the last install recorded, with its
  npm, in a version that the release runs on; the release that runs, in
  `~/.zenius/release/`, to go back to; `/bin/bash`; a mark that tells this
  start of the computer from another one; and on Linux a Zen that isn't in a
  systemd service that ends with it (`ExitType=main`, the default), since that
  would end the script too. zenius asks the user's systemd for that setting.
  KDE's launcher gives each app a service with `ExitType=cgroup`, and so does
  systemd for what opens at login: those last until the script is done. Any
  other answer, or none within 5 seconds, counts as `main`, and a service of
  the system's does without asking. The release's script also has to take the
  job that this zenius writes. Where one of these is missing, the offer has
  the install command instead: "zenius <x.y.z> is out", with Copy command and
  Not now. While an update of Zen's own waits for Zen's next start, nothing is
  offered: that start drops fx-autoconfig's two files from Zen's app, and
  zenius with them.
- **What shows.** Only a newer x.y than the running zenius's, compared as
  numbers: from 0.3.1, 0.4.0, 0.4.2 and 1.0.0 show, and 0.3.2 doesn't, not
  even as the badge. The badge and the row stay until the user runs that x.y
  or a newer one, over restarts too, and name its latest patch. The
  doorhanger comes up once for each x.y, and never within 7 days of its last
  time. One that has to wait comes up at the first start, or after the
  first good answer, once those days are over. It never comes up over
  another doorhanger, such as Zen's own update: it then waits for the next
  start or good answer. When the Node on record is late with its version, it
  waits for the next look, within the hour, since a click may work by then.
  Its words are an installer's offer's, with "once that's done" in place of
  "in a few seconds": npm gets the sidebar's agents meanwhile.
- **What a quit installs.** After a click on Quit and update, the release
  that the click was for. The click first looks whether a quit would still
  install it. If not, Zen stays open, and the offer has the command, or goes.
  Without a click, a release that's on offer for one installs too, but only
  once a doorhanger has told the user that a quit installs that x.y: the
  release's own, or one after a failure (below). An x.y whose doorhanger gave
  the command alone waits for a click. So does a release that failed by its
  own fault, and an x.y that the user has gone back from. Nothing installs
  without a click while Zen's own update waits, or while an earlier install
  may still be at work or was cut off, and nothing at all at a restart. Once
  the user has copied the install command, nothing installs without a click
  either, until Zen's next start: that command needs Zen closed, and would find
  the quit's own install at work.
- **The install.** The release's script, `scripts/update-helper.sh`, starts
  once Zen's quit is final, in a process group of its own, so it outlives Zen.
  It waits for Zen to end, and after a quit without a click 10 seconds more.
  Then the release's `install.sh` does all that can fail in that script's own
  folder, npm's part included, and what it replaces is copied. Only after that
  does it change anything, without network. If it fails, the copies go back,
  and the old release's installers put that one in the profile again. After a
  click, Zen opens again whatever came of it.
- **One install at a time.** `~/.zenius/install.lock` names the process that
  installs, in a link that leads nowhere. An install by hand meanwhile stops
  before it changes anything, and says which process that is. The script of a
  click waits for the other one, up to 15 minutes, and that of a quit without
  a click leaves it at that. A lock whose process has gone is free.
- **After a failure**, the doorhanger says so once: "zenius <x.y.z> didn't
  install", why, what to do, and where its log is. It comes at Zen's next
  start. When Zen was open already as the install failed, or another
  doorhanger was up, it comes at a later look, within the hour, whatever
  GitHub answers. The row says the same until a newer release is out or an
  install works. That's so for any failure after a click, Quit and finish
  below included. After a quit without one, a failure by the release's own
  fault is told as well. After any other, such as no network, the next quit
  tries again. But every quit may end like that, as where the user quits Zen
  only by shutting the computer down. So a second one in a row is told too,
  for whatever patches of an x.y the two were, and whoever asked for them:
  once for that x.y.
- **Where neither a quit nor a click may ever do**, the doorhanger has the
  install command to copy as well, as a third button. That's after any failure
  where npm couldn't reach its registry or took too long, since only a terminal
  may have the proxy that npm needs, and for any other reason outside the
  release from the second failure in a row on, as on a computer that ends the
  script each time. The row brings that doorhanger back. After a click's first
  failure for such another reason the doorhanger comes without the command. If
  the quit after it comes to nothing too, it comes once more, with it. A release
  whose script failed by itself has the command in place of Quit and update,
  which would only run that script again.
- **A quit tries again after a click, too**, when the release itself wasn't
  why, a click works here, and the user hasn't gone back from that x.y. The
  words then say so: "zenius tries again when Zen quits, or now with Quit and
  update." The row has them, and a quit does it, also while another doorhanger
  still keeps this one back. It counts as the doorhanger for its x.y, but the
  next x.y's needn't wait 7 days after it. One that came up with the command
  alone says nothing of a quit. So if a click works later, a quit still
  installs nothing, unless an earlier doorhanger had said that it does, or this
  one is open at that look and takes the new words.
- **An install that didn't finish** was cut off halfway, or it failed and the
  old release couldn't be put back. The doorhanger says "zenius <x.y.z>
  didn't finish installing" once in each run of Zen while that stands, at its
  start or, as after a failure, at a later look. It has Quit and finish, Not
  now, and Quit and put zenius <the old x.y.z> back. The first and the last
  quit Zen, work from what's on disk, without network, and open Zen again.
  Where they can't, since its records or its script aren't whole or no script
  can run here, there's Copy command in their place: an install by hand
  settles it. Until it's settled no other release is on offer. The row brings
  the doorhanger back.
- **When such a click comes to nothing**, the next doorhanger says that the
  last try didn't work. If another try can help, it also says why, and has
  the same three buttons: Zen was open again, Zen took too long to quit,
  another install was under way, or something ended the script, as a logout
  does. The same goes for a try that was cut off itself, as by a power cut:
  the script has left no reason then, and the computer has started since.
  After anything else it has Copy command.
- **Going back.** The user goes back from a release by that last button, by
  an older release's `install.sh` over an install that was cut off, or by one
  after an update that worked. zenius remembers each of them. That x.y, and
  any before it, then gets no doorhanger, only the badge and the row, and
  installs only at a click. A newer one comes as usual.
- **An installer comes first.** `update.offer` takes the place of a release
  that zenius offers itself, under the offer's own rules, and neither that
  one nor the check comes back before Zen's next start.

Its files are in `~/.zenius/update/` (folders 0700, files 0600), each made
once under a new name but for `check.json`. `<id>` is 8 hex digits.

| Name | What it holds |
|---|---|
| `check.json` | `{"attemptedAt": <epoch ms>, "latest": "<x.y.z>", "popup": {"series": "<x.y>", "at": <epoch ms>, "how": "click"}, "told": {"name": "<name>", "command": "<x.y>"}, "ran": "<x.y.z>"}`: when the last attempt was; the version in the last good answer, and a new x.y only once it was ready; the newest x.y whose doorhanger came up, when a release's own last did (0 before the first: one after a failure doesn't count), and `"click"` when it said that a quit installs it, or `"command"`; the install that failed last and whose doorhanger came up, by its record's name below, and the x.y of the last one that failed for a reason outside its release and whose doorhanger had the install command; and the newest version that has run here, or that an install had brought in. Each field is read by itself: one that's missing, or not in this form, counts for nothing. `ran` tells an older zenius that the user has gone back to it, so it keeps its name and form in every later release |
| `<x.y.z>-<id>/` | one download of a release: `install.sh`, `zenius-<x.y.z>.tar.gz`, and `ready.json`, which is written last and says what GitHub said of the two. `<x.y.z>-<id>.json` beside it says that zenius made the folder. Once no install may need a release any more, what's certainly zenius's own of it goes |
| `click-<id>.json` | `{"click": "click-<id>", "version": "<x.y.z>", "at": <epoch seconds>, "reopen": true}`: one click on Quit and update, until its install has ended or its quit was called off |
| `run-<id>/` | one install that Zen's quit started: `update-helper.sh`, its `job`, `started` (which process it is), `journal` (how far it is, and why the last click that was to go on with it came to nothing), `result` (how it ended) and `log`, for people. While it's at work also `prepared/`, which it installs from, and `undo/`, its copies to go back to. `tried` is the last click that was to go on with it |
| `failed-<id>.json` | `{"failed": "failed-<id>", "version": "<x.y.z>", "at": <epoch seconds>, "click": "click-<id>", "reason": "<word>", "error": "<text>"}`: an install that couldn't be started, with `click` only after one. On a full disk it's the click's own file, under this name |

`job`, `started`, `journal` and `result` have a line `name=value` for each
thing they say, and `end=yes` for their last. The top of
`scripts/update-helper.sh` says what the last two hold, and its reasons. The
zenius that reads them can be older than the release whose script wrote them,
so they keep their form in every later release (what 0.3.1 goes by is in
`tests/fixtures/update-records-0.3.1.json`), and a run's folder never
holds anything under another name than those here and in the list `IN_RUN` in
`updaterun.sys.mjs`. At Zen's next start, once the app menu has what there is
to tell, the records of an install that has ended go. The last failure's log
stays, and so does what the menu and the quits still go by: the last failure
itself, and until a newer x.y is on offer, the last two installs where the later
one came to nothing for a reason outside its release. What stays loses its
`prepared/` and `undo/`.

## Errors

`error.code` takes one of the values below. They mirror Ego's codes one for
one, with `ZEN_` in place of `EGO_`, so ported tests can map them
mechanically.

```text
ZEN_INVALID_ARGUMENT        ZEN_UNSUPPORTED             ZEN_INTERNAL
ZEN_BROWSER_UNAVAILABLE     ZEN_TASK_SPACE_NOT_FOUND    ZEN_TASK_SPACE_NOT_SELECTED
ZEN_TASK_SPACE_INACTIVE     ZEN_TASK_SPACE_UNAVAILABLE  ZEN_TASK_SPACE_USER_IN_CONTROL  (data.reason)
ZEN_TASK_SPACE_NAME_IN_USE
ZEN_PROFILE_NOT_FOUND       ZEN_PAGE_NOT_FOUND          ZEN_PAGE_BUDGET_REACHED
ZEN_PAGE_UNRESPONSIVE       ZEN_PAGE_EVALUATION_TIMED_OUT (data.executionStopped, data.mayHaveLateEffects)
ZEN_NAVIGATION_FAILED       ZEN_TIMEOUT                 ZEN_SNAPSHOT_FAILED
ZEN_REF_STALE               ZEN_REF_NOT_FOUND           ZEN_SELECTOR_NOT_FOUND
ZEN_SELECTOR_AMBIGUOUS      ZEN_NOT_ACTIONABLE (data.reason: hidden|disabled|covered|no_pointer_events|detached)
ZEN_DIALOG_NOT_FOUND        ZEN_DOWNLOAD_FAILED
```

- `ZEN_NAVIGATION_TIMEOUT` (the observe layer): `page.goto` timed out; `data`: `committed`, `stopped`, `url`, `readyState`, `waitUntil`, `timeoutMs`.
- `ZEN_PAGE_DIALOG_OPENED` (the observe layer): a JavaScript dialog is open, or opened during the call; `data.dialog`, `data.method`.
- `ZEN_URL_OPENED_IN_POPUP` (the observe layer): `page.waitForURL`'s URL opened in a popup of the page; `data.popup`, `data.popupUrl`.
- `ZEN_EVALUATION_FAILED` (the observe layer, plain): page code threw, or returned an Error.
- `ZEN_FETCH_FAILED` (the observe layer, plain): `page.fetch` failed or timed out. Firefox gives one error for a network failure, a CORS refusal and a refusal by the page's Content-Security-Policy (such as a `data:` URL its `connect-src` leaves out), so the message names both rules.
- `ZEN_URL_NOT_ALLOWED` (the observe layer, I5): `page.goto` or `page.reload` of a URL agents may not load (anything but `http:`, `https:`, `data:`, `blob:` and `about:blank`); `data.url`, `data.scheme`.
- `ZEN_PAGE_NOT_WEB_CONTENT` (the observe layer, I5): the method would act in or read a document that isn't web content (a browser, local, add-on or error page, or one outside a web content process); `data.url` (what `page.url` reports), `data.page`, `data.method`; for a frame, `data.frame: true` and the frame's URL, except from `page.screenshot`, whose refusal for an add-on's or the browser's frame has no `data.url`.
- `ZEN_PAGE_NOT_WEB_CONTENT` (the input layer, I5): raw input, or the point of a click, hover or drag, would land in a frame of the page that isn't web content; `data.url` is that frame's document, `data.method`, `data.frame: true`. For an add-on's frame there's no `data.url`, and the message says "an add-on's frame": its URL's host is the add-on's id in this profile.
- `ZEN_HANDOFF_REFUSED` (the core): `spaces.handOff` can't make the page safe for the user's typing (`data.page`, `data.reason`: `agentPage`, `discardFailed`, `reloadFailed` or `reachable`; "The hand-off" above).
- `ZEN_AGENT_CODE_REFUSED` (the observe layer and the input layer, closed groups): the page shares a window group with a window outside the task, which the agent's code there could reach, so zenius runs none of it. The observe layer's methods that run the agent's code, and its `page.goto` to another site (whose code could reach it), and the input layer's `page.keyboard.paste` with `html` (paste the text alone instead). `data`: `method`, `page`, `reason` (`"group"`), `windows`.
- `ZEN_PAGE_GLOBAL_HIDDEN` (the observe layer): the agent's code read a page global its isolated world can't see; `data`: `method`, `page`, `name`.
- `ZEN_PAGE_CODE_OFF` (the observe layer): the user's setting for agents' page code is `never` (`zenius.agentTabs.pageCode`), so the agent's code doesn't run, and its own `data:` or `blob:` page doesn't load; `data`: `method`, `page`, `setting`.
- `ZEN_PAGE_CODE_ASKED` (the observe layer): the setting is `ask` and the user hasn't allowed page code on the page's site. `data`: `method`, `page`, `setting`, `site` (`null` for a page with no site to allow), `asked` (this call showed the user the card), and `declined: true` once the user said "Not now" for this task, after which the agent shouldn't ask or hand off for it again.
- `ZEN_PAGE_GROUP_SHARED` (the core): `pages.release` of a page that shares a browsing context group with other pages of the task; `data.pages` lists them. The message offers `group: true` or closing them first, and the hand-off for the user's input mid-task, in the SDK's calls (`task.release(label, { group: true })`, `task.handOff()`).
- `ZEN_TASK_SPACE_CLAIM_DENIED` (the core): the user said no to an agent's `spaces.claim` in the browser (`data.verdict: "deny"`), or nobody answered by its deadline (`"timeout"`); `data.space`.
- `ZEN_FILE_CHOOSER_OPENED` (the input layer): the action opened a file chooser nobody waited for; it was cancelled before any dialog showed.
- `ZEN_FILE_CHOOSER_TIMEOUT` (the input layer): `page.waitForFileChooser` timed out.
- `ZEN_ATTACHMENT_NOT_FOUND` (the input layer): an attachment upload names a file the task's questions don't have, or its task isn't a Work chat's; `data.name`, `data.attachments` (the names it has).
- `ZEN_UPLOAD_PENDING` (the input layer): the task's upload card is still open: the call's `timeout` passed with no answer (`data.timeoutMs`), or another card of the task is open; `data.upload`, the card's id.
- `ZEN_UPLOAD_REFUSED` (the input layer): nothing was uploaded; `data.reason`: `declined`, `stopped`, `ended`, `quit`, `page_changed`, `closed`, `chooser_gone`, `page_code` or `failed`; `data.upload` once a card showed.
- `ZEN_NOT_ACTIONABLE` (the input layer) with `data.reason: "covered"`: `data.cover`, `data.position`, and `data.end` for a drag ("Actions" above).
- `ZEN_NOT_ACTIONABLE` (the input layer) with `data.reason: "no_pointer_events"`: the target computes `pointer-events: none`; `data.noPointerEvents` names the element that set it, the target or an ancestor, and `data.cover`, `data.position` and `data.end` are as for `"covered"` ("Actions" above).
- `ZEN_NOT_ACTIONABLE` (the input layer) with `data.reason: "disabled"`:
  - `data.hint` comes from zenius's state, never from the page, and the message says it in a sentence: `"emulateFocus"` where the tab has no focus and the task doesn't emulate it (`spaces.emulateFocus`), and `"handOff"` on a grant page ("Focus emulation" above).
  - `data.description` is the page's own description of the control: `aria-describedby`'s text, else `aria-description`, else `title`. It ends the message, behind `The page's own words for it:`, on one line, with quote marks as apostrophes and at most 120 characters, and nothing of zenius's follows it.
  - `data.reason` and the next step come from zenius's text, never from those words.
- `ZEN_TIMEOUT` (the input layer): an action or a `page.mouse` call waited out its timeout for another tab of its process; `data.reason` is `"user_composing"` (the user is composing text there, which a press would commit), `"mouse_held_elsewhere"` (a press held there would take the event) or `"user_scrolling"` (the user is scrolling there, and the process's wheel transaction would send the wheel to their page), and `data.timeoutMs` is the timeout.
- `ZEN_TIMEOUT` (the core, after a restart): a call on a restored page waited out its timeout (10 s if it names none) for the page's document to reach zenius, which then can't tell whether the document's scripts ran without the guards (SPI, "Documents from before the start"); `data.reason: "restored_unseen"`, `data.page`, `data.timeout`. Nothing of the call ran, and the next call on the page checks again.
- `ZEN_PAGE_UNRESPONSIVE` (the input layer): an action, or raw `page.mouse` or `page.keyboard` input, hasn't come back from the page 5 s past its deadline; `data.reason: "input_stuck"`, `data.prompt` (a browser prompt is open in the tab, which the agent can't see or answer), `data.mayHaveLateEffects: true`.
- `ZEN_PATH_NOT_ALLOWED` (the SDK, the CLI): raised in the CLI before any request, never by the runtime. In the sandboxed CLI, a script's screenshot, download or fetch `saveAs` would write outside the working folder and its temporary folder (a relative path lands in the working folder), or an upload would read a file outside the working folder, the folder the script started in, its temporary folder and the install's read folder (`--read-dir`), a link to one included; `data.path`, and `data.realPath` for a link. In any CLI, when there's no working folder to use: none while `ZENIUS_HOME` isn't `~/.zenius` and holds no `config.json`, a `ZENIUS_WORKING_DIR` that isn't absolute, or one the CLI can't make.
- `ZEN_REMOTE_OFF` (the observe layer): the user turned remote tasks off (`data.pref`: `zenius.agentSidebar.allowRemoteTasks`).
- `ZEN_REMOTE_LIMIT` (the observe layer): a remote-task limit; `data.limit` is `running` or `hourly`, `data.max`, and `data.retryAfterMs` for `hourly`.
- `ZEN_REMOTE_TASK_NOT_FOUND` (the observe layer): no remote task has that `taskId` (`data.taskId`).
- `ZEN_REMOTE_TASK_BUSY` (the observe layer): `sidebar.send` while the task's turn runs or waits for the user (`data.state`).
- `ZEN_REMOTE_TASK_ENDED` (the observe layer): `sidebar.send` to a stopped or failed task (`data.state`, `data.stopReason`).
- `ZEN_SIDEBAR_UNAVAILABLE` (the observe layer): the sidebar can't run a remote task; `data.reason` is `no_sidebar`, `no_agents` or `agent_unavailable` (with `data.harness`).
- `ZEN_SELFCHECK_BUSY` (the core): `selfcheck.run` while a run is going; one runs at a time.
- `ZEN_SELFCHECK_UNAVAILABLE` (the core): this profile's agent sidebar has no self-check, or the instance's name isn't a plain one.
- `ZEN_FEEDBACK_PENDING` (the core): `feedback.propose` while another report waits for the user's answer in the card; one waits at a time.
- `ZEN_FEEDBACK_DECLINED` (the core): `feedback.propose` less than 10 minutes after the user discarded a report, unless they undid it; the message names the time reports show again, which is `data.until` (ms since the epoch), and `data.retryAfterMs`.
- `ZEN_HUB_UNAUTHORIZED` (the core): on the hub's socket, a first frame that isn't `hub.auth`, or a wrong key ("Hub" above). zenius then closes the connection.
- `ZEN_HUB_OFF` (the core): `hub.auth` with no usable key file: none, or one that breaks the key file's rules ("Hub" above); zenius's log says which. zenius then closes the connection.
- `ZEN_HUB_NO_PICTURE` (the core): `hub.peek` has no picture to give; `data.reason` is `held`, `ended`, `no_page` or `busy`.
- `ZEN_HUB_NOT_FOUND` (the core): on the hub's socket, no task has that space, no task of the sidebar's that `taskId`, no Chat that `chatId`, or the chat has no message with that `id` now (`data.space`, `data.taskId`, `data.chatId` or `data.messageId`).
- `ZEN_HUB_NOT_A_CHAT` (the core): on the hub's socket, another program drives that task, so it has no chat in the sidebar (`data.space` or `data.taskId`).
- `ZEN_HUB_LIMIT` (the core): a limit of the hub's socket; `data.limit` is `chats`, `spaces`, `queued`, `frame`, `images`, `image_bytes`, `message_bytes` or `pins`, and `data.max`.
- `ZEN_SIDEBAR_UNAVAILABLE` (the core, on the hub's socket): no window has started zenius's agent sidebar (`data.reason: "no_sidebar"`).
- `ZEN_SIGN_IN_PAGE` (the core and the observe layer, the sign-in rules): the method would read or act in a sign-in result, or act on a device-login page or a consent screen; `data.reason` (`authorization_response`, `device_login`, `consent` or `one_time_code`), `data.page` (`a sign-in result`, `the page right after a sign-in result`, or which provider's device sign-in page or consent screen), `data.method`, and `data.frame: true` for a frame of such a page. A sign-in result is a document whose address carries an OAuth authorization response (a `code` of at least 16 characters, or an `access_token` or `id_token`, in its query or its fragment), or whose referrer did: an agent that wrote the authorize link could sign in as the user with that code. Every method that reads or acts in documents (I5 class `document` or `frames`) is refused there, and its title, console, dialogs, downloads and requests aren't reported. A device-login page is a major provider's page for typing a device code (GitHub, Microsoft, Google, Facebook, Twitch), matched on its host and path however they're spelled (escapes decoded, each on its own and through up to three layers of encoding, repeated slashes collapsed, in any case, a trailing dot on the host dropped): reading works there, and every action (class `document` or `frames` with access `mutate`, `page.evaluate` included) is refused. A consent screen is a major provider's page where the user grants an app access to their account: Google's OAuth consent (and its unverified-app warning), GitHub's Authorize page, Microsoft's admin consent and personal-account consent by their addresses, and Microsoft's work and school consent prompt, where its page settings name consent (its page id or its form's target), since it shares its addresses with the sign-in page. Reading works there, and every action is refused, as on a device-login page; an action on Microsoft's sign-in host waits until the page has been parsed and checked. An action is also refused where the tab's current address is a device-login page's or a consent screen's, so a page that moves to one in place (`history.pushState`) is covered. Account choosers, sign-in pages and Google's identity step ("Sign in to <app>") are not consent screens. A one-time code: the agent's entry into a one-time-code field (its autocomplete token `one-time-code`, four or more one-character inputs side by side, or a name, id, label or placeholder that asks for a code, not a promo, coupon, gift, discount, referral, postal, zip or card code) by `page.fill`, or by a key of `page.press` or `page.keyboard` that puts text in or takes it out, a paste and `insertText` included, is refused with `data.site` when the tab's site had no visit in the user's history from before the task began (for a claimed Space, before its claim). Nothing goes in, and that page is then left to read but not act on, as a consent screen is, until it loads again or the user hands it back. Enter, Tab and the arrows go through. Navigation, `spaces.handOff` and `pages.close` work on all of them. In every frame a client gets, a URL that carries such a response is cut at its `?` or `#`, relative ones in headers included, so is a URL that holds one (as Firefox's error page for a failed load holds its address).

`ZEN_TASK_SPACE_USER_IN_CONTROL` uses Ego's reason keys in `data.reason`:
`manual_takeover` (the user's Take over), and from a task's pages
`storage_access`, `local_network_access`, `location`, `notifications`,
`midi`, `serial` and `permission_prompt` (a passkey request, persistent
storage or XR). On evidence of danger, the parent cancels every prompt
before it shows (`promptDenied`; see the UI's "Permission prompts in a
task's pages").
