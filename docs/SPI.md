# Zenius runtime internals (SPI)

How the browser side is put together, and how to add methods and content
code to it.

## Layout

```text
runtime/JS/zenius.uc.js            per-window bootstrap (fx-autoconfig loads it into every browser window)
runtime/JS/zenius/
  modules/                         parent-process modules (the core)
    service.sys.mjs                ZeniusService singleton: server, method registry, ctx, actor registration
    server.sys.mjs                 NDJSON over the Unix socket
    spaces.sys.mjs, pages.sys.mjs  task spaces on Zen workspaces; managed pages p1, p2, …
    windows.sys.mjs                host window, tab enumeration, background tab creation, viewState()
    ctrltab.sys.mjs                agents' tabs in Zen's recently used order for Ctrl+Tab
    errors.sys.mjs                 ZenError and codes (safe to import in content processes)
    serialize.sys.mjs              toJSONSafe() for results (both processes)
    sandbox.sys.mjs                evalAsync()/evalFunction() in sandboxes (both processes)
    util.sys.mjs                   log(), paths, timing helpers
  actors/ZeniusParent.sys.mjs, ZeniusChild.sys.mjs   the "Zenius" JSWindowActor
  methods/index.sys.mjs            which method modules load, in order
  methods/<area>.sys.mjs           RPC handlers, one module per area
  content/<module>.sys.mjs         code that runs in the page's process, called through the actor
```

fx-autoconfig scans only the top level of the profile's `chrome/JS/`: it runs
`*.uc.js` in windows and imports any top-level `*.sys.mjs` as a background
module. It never looks into subfolders, so everything except the bootstrap
lives under `JS/zenius/`. Don't put a `.sys.mjs` file at the top level.

Window actors (JSWindowActors), each in every frame of tab browsers
(`messageManagerGroups: ["browsers"]`):
- `Zenius` (the core, `actors/`): content modules, the page guards at
  DOMWindowCreated, `installGuards`, and the UI's guard actors in a task's
  documents. A user's document loads only its module and the leaf
  `content/taskset.sys.mjs`.
- `ZeniusClipboard` (the UI, `clipboard/`): made by the Zenius actor in a
  task's documents only (`installGuards()`), it guards a page's own
  clipboard calls there (the Space's clipboard).
- `ZeniusSystemUi` (the UI, `ui/systemui/`): made the same way, it guards
  passkey requests and notifications from a task's pages, which would open
  the system's UI over the user's view.
- `ZeniusInput` (the input layer, `input/capture.sys.mjs`, child
  `content/capture.sys.mjs`): web processes only, armed where a task page
  or a page the agent's code hooked lives. Capture listeners for
  mouse, pointer, wheel and dragstart events, which do nothing until zenius
  holds a press or dispatches. On those pages' roots only
  (`content/typing.sys.mjs`), the user's keys, presses, pastes, drops,
  compositions and input events: the Take over's discard of the agent's
  worlds, the typing guard of hooked pages (`input/typing.sys.mjs`), and
  `onSecretTyped` (`input/handback.sys.mjs`).

Every module URL starts with `chrome://userscripts/content/zenius/`. Import
other modules by that full URL; relative imports aren't used.

## Adding methods

Write `runtime/JS/zenius/methods/<area>.sys.mjs`:

```js
import { ZenError } from "chrome://userscripts/content/zenius/modules/errors.sys.mjs";

export const methods = {
  "page.title": async (ctx, params) => {
    const { browser } = ctx.resolvePage(params);   // throws ZEN_TASK_SPACE_NOT_FOUND / ZEN_PAGE_NOT_FOUND
    return browser.contentTitle;
  },
};
```

- `methods/index.sys.mjs` already lists every planned area (`navigation`,
  `observe`, `io`, `snapshot`, `actions`, `ui`, …). A listed file that
  doesn't exist yet is skipped, so you normally don't edit the index at all.
  For a new area, add one line.
- Modules load in index order. A later module that defines the same method
  replaces the earlier one, and the log says so.
- They load at the first client connection (the server's `onOpen`, before
  any frame is read), or at any call (`dispatch`) or registry read before
  that. When `spaces.json` lists agent work (a task in any state, or a
  Space whose ownership isn't `user`), they load at the start instead,
  before the socket listens, so a restored agent tab never loads before
  its guards. They also load when the restart rebuild finds a close that
  waits again (a tab marked closing that a window shows): the UI's pill
  for it comes with them, and its task is usually gone. That's I4's idle
  cost: on the Linux server most of zenius's +4.7 MiB in
  the main process came from these modules. So a module's import-time
  setup must cover the windows and documents that already exist, as
  the UI's, the observe layer's and the input layer's do (enumerate the open windows,
  patch prototypes, register actors and `addGuardActor`). It must also be
  synchronous: the first call runs right after the import returns. The
  start log says `methods at the first connection` until then, and
  `loaded N methods in T ms (why)` when they load, `why` being `agent work
  at the start`, `a connection`, `a call` or `a close waits`.
- A handler gets `(ctx, params)`; `params` is always an object. Return any
  JSON-serializable value (`undefined` is sent as `null`). Throw `ZenError`
  for expected failures; anything else becomes `ZEN_INTERNAL` with a stack in
  `error.data` and a log line.
- A result JSON can't carry: return `new Unserializable("NaN")` (from
  `modules/serialize.sys.mjs`; texts `NaN`, `Infinity`, `-Infinity`, `-0`,
  `123n`, `undefined`). The frame becomes `{id, result: null,
  unserializable: "NaN"}`. A raw top-level NaN, ±Infinity, -0 or BigInt
  result is converted by itself; `undefined` only through the marker.
- A module may also export `access` (how the control gate treats its
  methods) and `pageGates` (readiness checks); see "Dispatch".
- Methods named `dev.*`, and methods of I5 class `dev`, register only on a
  dev profile: pref `zenius.dev` is true, and the profile's real path, links
  resolved, is under the real `~/.zenius-dev/profiles/`, where
  `scripts/zen-dev.sh` makes its profiles (`readSettings` in
  `modules/util.sys.mjs`). The pref alone turns nothing on, since anything
  that can save a file into the user's own profile could write it in a
  `user.js` there.
- Every call is timed and logged as `[zenius] rpc <method> <ms>ms <ok|code>`,
  plus `(held <ms>ms)` when the control gate held it.
  `dev.stats` returns count, p50, p95 and max per method, without held time.
- The service also keeps the last 20 client calls as method, duration and
  outcome only, and the last one that failed, for `zenius feedback`'s report
  ("zenius feedback" below). A stopped call (its client canceled it, or its
  connection closed) is in the list and is no failure. Params, results and
  messages stay out of it, since they can quote a page or what the agent
  typed. `feedback.*` calls and doctor's status reads stay out too, so the
  list is the agent's own.

## Dispatch

`ZeniusService.dispatch()` runs a chain before each handler:

1. **Control (I3).** For a call that names a `space`, `spaces.gate(rec,
   access)`, by the method's access level:

   | Access | Meaning | Methods |
   |---|---|---|
   | `mutate` | The agent must control the space; waits while a takeover prompt is open. | every method not listed below |
   | `read` | The agent must control the space; never waits. | `pages.list`, `tabs.list`, `pages.userPage`, `spaces.open`, `page.info`, `page.url`, `page.title`, `page.snapshot`, `page.screenshot`, `page.look`, `page.events`, `page.waitFor*`, `download.path`, `download.failure` |
   | `task` | An agent task must be in progress, even one handed to the user. | `spaces.handOff`, `spaces.setState`, `script.begin` |
   | `none` | No gate (the method checks ownership itself, or is a tool). | `spaces.list`, `spaces.create`, `spaces.claim`, `spaces.takeOver`, `spaces.waitForControl`, `events.subscribe`, `calls.cancel`, `script.end`, `ui.state`, `browser.*`, `profiles.list`, `update.*`, `dev.*` |

   Each method module declares every method's level, `export const access
   = { "page.foo": "read" };`. `tests/core/registry.test.mjs` fails on a
   method without one, which would get `mutate` (`none` for `dev.*`).
   `dev.registry` lists every method's level.

   Each module also declares each method's I5 class:
   `export const i5 = { "page.foo":
   "document" };`, one of `document` (acts in or reads the page's
   documents), `outside` (what the parent knows, or a load whose URL is
   checked), `frames` (content calls checked, no page gate), `none` (no
   content call) and `dev`. `registerMethod` records each method's module,
   access and class, and whether its module declared them. `dev.registry`
   lists them. The registry test fails on a missing or unknown class, and
   on a declared class the gates don't apply.

   The class, not the method's name, decides I5, and fails closed:
   - A method whose module declares no class (or an unknown one) doesn't
     run: `ZEN_INTERNAL`.
   - `document` and `outside` get the page gates (step 2). The observe layer's
     web-content gate checks `document` and lets `outside` by.
   - `ctx.content` refuses every content call of a `none` method
     (`ZEN_INTERNAL`). For `document` and `frames` it checks the frame's
     document (the observe layer's `checkContentCall`); `outside` and `dev` go
     unchecked.
   - A method declared `dev` exists only in dev profiles, as `dev.*` ones
     do.
   - `ctx.i5` is the method's class, for gates and handlers.

   The sign-in rules (`content/signin.sys.mjs`) ride on the same content
   calls. After `checkContentCall`, `ctx.content` gives each call of a
   `document` or `frames` method a gate: `act` for a `mutate` method,
   `read` for any other.
   - The parent checks first, against the sign-in pages the Zenius actor
     has reported (`observe/signin.sys.mjs`).
   - The page's process checks the gate again when the call enters, and
     once more before its result goes out (`content/signinguard.sys.mjs`).
     It assesses the document and its tab's top document itself, so a
     document the parent hasn't heard of yet is covered.
   - A sign-in result refuses both kinds, in its frames too, and a
     device-login page, a consent screen or a page a code refusal left
     (below) refuses `act`: `ZEN_SIGN_IN_PAGE`.
   - **The code measure** (`input/codes.sys.mjs`, built 2026-11-27): the
     agent's entry into a one-time-code field goes ahead only when the
     tab's site has a visit in the user's history from before the task
     began (`createdAt`, or a claimed Space's `claimedAt`, kept in
     memory). The tab's site, its registrable domain or else its host, not
     the field's frame's: a new page framing a big site's hosted form is
     still caught.
     - A code field (`content/codefield.sys.mjs`): the autocomplete token
       `one-time-code`; one of four or more one-character inputs side by
       side; or an input whose name, id, label or placeholder asks for a
       code in the words the sidebar's ask checks (a code's names, its
       digits, where it came from: "the code we sent to your email"), less
       a password's, a PIN's and a card's, or says just "Code" or "Enter
       the code", as the ask's CODE_HEADER does. A number counts only at a
       code's count, 4 to 8 digits, so a phone's "10-digit number" doesn't.
       A promo, coupon, gift, discount, referral, postal or zip code never
       counts, nor a card's security code (a field that says card, CVV, CVC
       or CSC, or whose own autocomplete token, or a field's in its form,
       is a card's). Form autofill's heuristics aren't asked: they take a
       lone "Verification code" for a card's.
     - An entry: `page.fill`, or a key step that puts text in or takes it
       out (a printable key, a paste, Backspace, Delete, `insertText`), by
       `page.press` or `page.keyboard`, checked at each step against the
       focused element. Enter, Tab and the arrows go ahead, so a code the
       user typed can be sent.
     - The page's process refuses each entry the parent hasn't checked
       (`signinguard#refuseCodeEntry`), before anything goes in. The parent
       reads Places once per task and site (a visit to the site or a host
       under it before the start, not a download or a framed link), and
       calls again with the top document's innerWindowId (`codeOk`, which
       the page's process checks against the top document it sees), from
       the key the refusal stopped at. Otherwise it refuses for good:
       `ZEN_SIGN_IN_PAGE` with reason `one_time_code` and `data.site`. Its
       message says only what zenius found: no visit (a history read that
       fails, or a page with no site, finds none), or, after two calls
       again (`MAX_TRIES`), a top document that changed under each.
     - A refusal for good first marks the field's document, and its tab's
       top document when that's in the same process, with the flag
       `one_time_code` (`signinguard#markCode`): left to read but not act
       on, as a consent screen, until the document goes or the user hands
       back (`input/handback.sys.mjs` clears it with the secrets). So the
       usual retry, `page.evaluate()` setting the value, is refused.
     - Not covered (potential-issues): an agent that sets the field with
       `page.evaluate()` before any entry was refused, a custom page's
       unlabelled plain field, and a site the user visited before the task
       that serves a phishing page.
     - Tests: `tests/core/codes.test.mjs`.
   - For an `act`, the parent also matches the tab's current address
     against the device-login pages and consent screens, at dispatch and
     again before each of the act's content calls. So an act on a page
     that moved to one in place (`history.pushState`), the parent's own
     input included, is refused, and so is an act that was waiting when
     it moved.
   - Microsoft's work and school consent prompt shares its addresses with
     its sign-in page and account chooser, so only the parsed document can
     tell it apart: it counts as the prompt where its page settings name
     consent (its page id or its form's target). Before an `act` on those
     hosts, the third page gate (`signInPageGate`) waits for the page's
     process to check the document (`signinguard#settle`), and the page's
     process waits for that check at the call's entry too. So no input,
     the parent's own (`page.mouse`, `page.keyboard`) included, reaches a
     document on those hosts before its check has run.
   - Content calls the runtime makes for itself, outside `ctx.content`,
     carry no gate.
   - A screenshot, which the parent paints, makes a gated
     `signinguard#check` call to the page and asks each frame to assess its
     own document, so a sign-in result in any frame refuses the shot.
   - `Connection.send` passes every frame a client gets through
     `redactText`, which cuts a URL that carries an authorization response
     at its query.
   - The case these rules leave to the agent (`tests/core/signin-case.test.mjs`,
     loopback, made-up accounts): signing in to the user's own accounts
     through a provider's account chooser and identity step, a callback's
     HTTP redirect, and a code the app emails, read in the user's webmail
     in another of the task's tabs; then sharing, and switching the user's
     tabs back. A callback that moves on by a script, with the page it
     leaves, a scopes consent screen, a device-code page, and a code on a
     site the user never visited still refuse.
2. **Page gates**, for methods declared `document` or `outside`. The
   dispatcher's own comes first: it loads an unloaded tab ("Unloaded
   pages", above). Then each function in a module's
   `export const pageGates = [fn]`, in index order. `fn(ctx, params,
   method)` decides itself which methods it applies to. It returns nothing
   when the page is ready, throws to fail the call, or returns a promise
   only when it must wait. The observe layer's gate (pending navigation, open
   dialog) is the first; its rules are below.
3. **The handler.**

Rules:
- **Frame order.** The chain stays synchronous until a step waits, so a
  handler starts before the server reads the next frame on the connection.
  Register any waiter before your handler's first `await`: the SDK sends
  `waitForEvent` before the action that triggers the event.
- **After any wait, control is checked again**: the user may have taken
  over meanwhile.
- **Held calls.** While control waits for a takeover prompt the call is
  held. It hasn't started: the handler, and every timeout it applies, start
  at release. A request with `progress: true` gets `{id, held: true,
  reason: "paused"}`, then `{id, held: false}` at release, or just its
  error. If it stops while held (below), the call ends there, without
  running. Take over (or Stop) during the hold fails it with
  `ZEN_TASK_SPACE_USER_IN_CONTROL` (or `ZEN_TASK_SPACE_INACTIVE`).
- **Stopped requests.** A client's request stops when the client sends
  `calls.cancel` for it, as zenius mcp does once its own client cancels a
  tool call, or when its connection closes (PROTOCOL "Frames"). It stops as
  a call does when the user takes the task in mid-call:
  - its waits end at once: `page.waitFor*`, `page.waitForEvent` (a
    download or chooser it would have taken stays the next waiter's),
    `spaces.waitForControl` and `feedback.propose`;
  - its page code stops (`watchControl`, `observe/control.sys.mjs`), as
    `page.evaluate`'s and `page.waitForFunction`'s does at a takeover;
  - a hold at the gate ends, and a call waiting at any other gate (a
    pending navigation, an unloaded tab's load) never starts;
  - an action still looking for its target (one not yet visible, enabled
    or stable) ends without acting: element actions and drags check
    `ctx.stopped()` at each try and right before each content call that
    may act;
  - an action already under way finishes: half a click isn't safer, and a
    drag that has pressed still releases.

  A request its client canceled gets no answer. A call that fails once
  stopped gets outcome "stopped" in its task's steps; one that succeeds
  anyway keeps "ok". `ctx.call` passes the request on, so a nested call
  stops with it. A handler that waits watches for it with `ctx.stopped()`,
  `ctx.onStopped(fn)` or `ctx.unlessStopped(promise, cleanup)` (below).
- **`ctx.gate()`** re-runs the control check from inside a handler, as a
  mutating call whatever the method's level, with the same held frames, and
  resolves to the ms held (leave them out of your own timeouts). Call it
  right before acting after a long step: pointer actions call it after
  `moveCursor()`.
- **After a call that activates its Page** succeeds, the dispatcher makes
  it the task's front tab (`pages.noteFront`) and calls the UI's
  `notePage(tab)`, so a user who opens the space lands on that page.
  These are Ego's: `pages.new` and the `page.*` methods in
  `ACTIVATING_PAGE_METHODS` (`service.sys.mjs`): navigation, `evaluate`,
  `snapshot`, `screenshot`, `look`, page-side waits and every action. Metadata reads
  (`url`, `title`, `info`), `waitForURL`, `waitForEvent`, `events`, the
  dialog methods and `pages.adopt` leave the current Page alone. Add a new
  action method to that set.

## ctx

| Member | What |
|---|---|
| `ctx.resolveSpace(params)` | The space record for `params.space`. Throws `ZEN_TASK_SPACE_NOT_SELECTED` if missing, `ZEN_TASK_SPACE_NOT_FOUND` if unknown. |
| `ctx.resolvePage(params)` | `{space, page, tab, browser, browsingContext}` for `params.space` + `params.page`. `browsingContext` is the tab's top-level `CanonicalBrowsingContext`. |
| `ctx.content(bc, "module#fn", args, opts?)` | Calls `fn(actor, args)` exported by `content/<module>.sys.mjs` in `bc`'s process and returns its result. `bc` may be any frame, including an out-of-process iframe (`browsingContext.children`, or `getAllBrowsingContextsInSubtree()`). `opts.timeout` (ms) turns a hang into `ZEN_PAGE_UNRESPONSIVE`. |
| `ctx.call(method, params)` | Runs another method in-process (gated, timed and logged as internal). `pages.new {url}` uses it to call whichever `page.goto` is registered. |
| `ctx.gate()` | The control check again for this call's space, with held frames; resolves to the ms held. See "Dispatch". |
| `ctx.stopped()` | The error this call ends with once its request stopped (its client canceled it, or its connection closed), else `null`. Throw it from a wait's loop. See "Dispatch". |
| `ctx.onStopped(fn)` | `fn()` when the call's request stops, at once if it has; returns `off()`, which a handler calls as it ends. Never for the runtime's own calls. |
| `ctx.unlessStopped(promise, cleanup?)` | `promise`, or `ctx.stopped()`'s error once the request stops first, after `cleanup()` ends what the wait holds (a timer, a waiter). |
| `ctx.noteHooked(detail)` | The agent's code left `detail` (the observe layer's words, such as "a style sheet") in a page that wasn't hooked before. The request's final frame carries the first as `hooked` (PROTOCOL), result or error. page.evaluate and page.waitForFunction call it with the world's report; other values are ignored. |
| `ctx.pageBudget` | The page budget for this request: its top-level `pageBudget` (PROTOCOL "Frames"), else pref `zenius.pageBudget`, else 8. `pages.new` and `pages.adopt` enforce it; snapshot headers show it. `ctx.call` passes it on. |
| `ctx.watchPopups(spaceId, label)` | Collects the popups that page `label` opens: `w.stop()` returns `[{label, targetId}]` for the action receipt. |
| `ctx.emit(event, params)` | Emits an event to in-process listeners and to clients that called `events.subscribe`. |
| `ctx.spaces`, `ctx.pages` | The registries (`modules/spaces.sys.mjs`, `modules/pages.sys.mjs`). |
| `ctx.service` | The `ZeniusService` singleton. |
| `ctx.ZenError`, `ctx.log(...)` | Error class and logger. |
| `ctx.method`, `ctx.conn` | The method name and the client connection (`null` for internal calls). `ctx.conn.state` is a per-connection object you may keep state in. |

Space records have `{id, uuid, name, displayName, createdBy, ownership,
reason, ended, paused, stateText, profileId, userContextId, ledger,
window}`; `uuid` is the Zen workspace id, and `displayName` a task's name
for the user where that isn't `name` (`spaces.setDisplayName`, below), else
null. Read them, and change them only through the ownership
API below. Page records have `{label, spaceId, openedBy, key, createdAt,
opener}`; `ctx.pages.tabFor(page)` returns the live `<tab>`, and
`ctx.pages.tabId(tab)` the tab id (`"t12"`) that results carry as `tab`.
Close a tab with `ctx.pages.closeTab(tab)`: it skips beforeunload prompts,
which would wait in a tab nobody sees.

## Ownership

`modules/spaces.sys.mjs` is the only writer of `ownership`, `reason`,
`paused` and `stateText`. The UI's prompt and panel call it, and so do the
`spaces.*` methods.

| Call | Effect and event |
|---|---|
| `spaces.setPaused(rec, paused)` | A takeover prompt opened or closed. `spaceChanged {space, paused}` |
| `spaces.setOwnership(rec, ownership, {reason, source})` | `ownership`: `agent`, `agentDelegatedToUser` or `user`. `reason` (Ego's key) is kept only for `agentDelegatedToUser`, default `manual_takeover`. `source`: `agent` (a method), `user` (prompt or panel), `permission` (a permission prompt). An agent task that goes to `user` has ended (`rec.ended`): calls fail with `ZEN_TASK_SPACE_INACTIVE` until a claim. `finish()` also ends its labels, as Ego discards its ledger; after the user's Stop they stay for a later claim. It never changes `paused`. `spaceChanged {space, ownership, reason, source}` |
| `spaces.setStateText(rec, text)` | Ego's setAgentTaskState. `spaceChanged {space, stateText}` |
| `spaces.setDisplayName(rec, name)` | The name the user sees for a task in place of its own; null gives it its own back. The agent sidebar gives each zenius task of a chat the chat's name: the user's Rename, else the one round one settled (`AgentService.nameZen`). What the user reads takes `displayNameOf(rec)`: the strip and the tasks panel, Watch, the cards, the tabs' tags, the claim prompt. It only shows: a result, an error or an event for a client, `ui.state`'s answer included (`ZeniusUI.describe`), has `rec.name`, the one its client gave the task, by which `taskSpace` finds it and `spaces.create` refuses a second, and nothing is looked up by a display name, so two tasks may have the same. It may be the user's own question. Kept across a restart (`spaces.json`, only where set). A claim for another sidebar chat, or for none, ends it (`setSource`). `taskNamed {space}` on a change, to in-process listeners only (`emitLocal`) |
| `spaces.noteAccount(rec, {site, account} \| {site, restored: true})` | A task's notes of the accounts its agent will switch the user's tabs back to (PROTOCOL `spaces.noteAccount`), checked as there, kept across a restart. Returns `{site, accountsToRestore}`: the site as kept, and the list now. `spaceChanged {space, accountsToRestore}` on a change, and the task's end carries the list while notes are left. |
| `spaces.gate(rec, access = "mutate")` | The I3 check: `null` when the call may go on now, a promise while a takeover prompt holds it (no timeout of its own; it rejects if ownership changes), or a throw: `ZEN_TASK_SPACE_USER_IN_CONTROL` with `data.reason`, `ZEN_TASK_SPACE_INACTIVE`, `ZEN_TASK_SPACE_NOT_FOUND`. |
| `spaces.waitForControl(rec, {timeout, stopped})` | Resolves when ownership is `agent` and no prompt is open. `stopped`: `ctx.stopped`, checked whenever the wait wakes; `spaces.wake(rec)` wakes it. While one waits, `rec.agentWaiting` is true (in memory, never saved), each flip a `spaceChanged {space, agentWaiting}`: from the first wait that waits until 10 s after the last one ends (`spaces.agentWaitingGraceMs` in tests), or at once when the agent has control or the task ended or went. A wait that returns at once marks nothing. |
| `ZeniusService.lookup(tab)` | `{rec, page}` for a managed tab, or null, without refreshing anything (cheap enough for every click). |

Events, from `ZeniusService.addEventListener((event, params) => …)` in
process or `events.subscribe` over the wire: `spaceCreated {space, name,
createdBy, ownership, profileId}`, `spaceChanged` as above (only the keys
that changed, plus `space`), `spaceFinished {space, closedSpace}` (sent
before a closed space's record goes), `pageClosed {space, page, tab}`,
`popup {space, page, tab, opener}`.

Ego's behaviors the methods keep:
- Under user control, reads fail too, as in Ego; they just never wait for
  a prompt.
- `claim` and `takeOver` return `userPage`, the tab the user sees in the
  space, captured in the same synchronous step as the ownership change.
  After a claim, the tabs already in the space stay unmanaged (`unknown`)
  until adopted.
- Labels are never reused within a task. `pages.close` of the last tab
  leaves a blank tab, recorded as the agent's, so `finish()` closes it and
  it never keeps a space open. Tabs of user or unknown origin keep
  `finish({keep: []})` from closing the space; the receipt counts them in
  `protectedTabCount`.
- Records persist in `~/.zenius/state/<instance>/spaces.json` (ownership,
  reason, ended, state text, labels used). Tab ids don't survive a
  restart, so after one a space's tabs are unmanaged, as in Ego.

**The user's say over claims and takeovers** (built; SPEC §3.4). `spaces.claim` of a
workspace of the user's, or of an ended task, waits in `askClaim` below.
- `spaces.noteUserInput(rec)`: the UI's takeover detector calls it for the
  user's real input in a task's tabs, whoever controls the task. It sets
  `rec.lastUserInputAt`, in memory only.
- `spaces.checkUserQuiet(rec)`: `takeOver` of a task handed to the user,
  and `claim` of one, fail with `ZEN_TASK_SPACE_USER_IN_CONTROL` until
  `USER_INPUT_QUIET_MS` (10 s) after that input. `data.retryAfterMs` says
  when to try again, and `data.reason` keeps Ego's key. Nothing changes on
  a refusal, so the input layer's clear still runs on the return that follows.
- `spaces.askClaim(rec, {client, timeout, conn})` waits for the user's
  answer to a claim:
  - It emits `claimAsked {id, space, name, client, until}` to in-process
    listeners (`emitLocal`), `name` being the one the user sees (its
    display name, else its own; the refusal has its own). The UI shows the
    prompt and calls
    `spaces.answerClaim(id, allow)` on a real click.
  - It ends with `claimSettled {id, verdict}`: `allow`, `deny`, `timeout`
    (at `until`) or `gone` (the space went, or the claim's connection
    closed with nobody else waiting).
  - One ask per space: a later claim joins it and its deadline.
  - `spaces.pendingClaims()` lists the open asks, for a window that opens
    meanwhile.
  - Deny and timeout fail the claim with `ZEN_TASK_SPACE_CLAIM_DENIED`
    (`data.verdict`); a space that went fails it with
    `ZEN_TASK_SPACE_NOT_FOUND`.
  - `client` is the name the client gives itself, cleaned by
    `clientLabel()`: no Unicode Cf characters (bidi, zero-width), control
    characters and separators as spaces, at most 40 code points, else
    null. The prompt shows it only after zenius's own words.
- Tests answer as the user would with `dev.answerClaim {space?, allow?,
  timeout?}`, sent alongside the claim on any connection. It answers
  `{verdict: null}` when the claim needed no ask.

**A send as Resume agent** (the core's part). The agent sidebar may let
the user's send in a task's Work chat count as Resume agent on the page
they're watching. The core gives it these, in process:
- `spaces.takeoverSiteOf(rec, browser)`: the site of the page `browser`
  shows, or null, and then the hold stays. It's a site only when all of
  these hold:
  - the user holds `rec` by their own Take over (`heldBy` "user", reason
    `manual_takeover`), never an agent's hand-off or a permission hold;
  - `browser` shows one of `rec`'s managed pages, any window's copy
    (`pages.forBrowser`), not a tab of the user's own;
  - its top document, by its own principal, is on a site one of `rec`'s
    pages was on when the user took over.
- `rec.takeoverSites`: those sites. `setOwnership` notes them when the
  user's Take over starts the hold, and forgets them at any change away
  from `agentDelegatedToUser`. They live in memory only, so after a
  restart there are none, and `takeoverSiteOf` is null.
- `siteName(uri)` and `documentSite(browser)` in `modules/util.sys.mjs`:
  the site rule. A site is an http(s) URL's registrable domain, with an IP
  address or a one-label host as itself, shown as the address bar shows it
  (punycode for a name that could spoof another). The UI's cards name
  sites by the same rule.
- `spaces.takeHandBackNotes(rec)`, given once (a `spaces.waitForControl`
  with `keepNotes` leaves them): the task's pages zenius
  loaded afresh since the agent last had control (`reloaded`: at the Take
  over, at the user's first press in a hooked page, or at the hand back),
  the secret steps' tabs it blanked (`blanked`), and whether the held page
  lost its opener (`openerCut`). The turn's note carries them, so the
  agent reads those pages again.

The sidebar checks the rest itself, and only then hands back:
- only the user's own press in the composer counts, never a message
  queued during the hold, a steer turned question, a remote task's
  `sidebar.send`, `submit()` or the self-check;
- only for the chat's own task, held by Take over (`isHeld(conv) ===
  "takeover"`), and not while a permission or passkey prompt is open on
  the task's pages;
- it hands back through the hold card's own entry, ZeniusUI's
  `#beforeAgentRuns(rec, run, {handBack: true})`, as Resume agent does:
  the quiet reload of each page whose document holds a secret the user
  typed and evidence of the agent's code, `noteReloaded`, the hand-back
  guard's clear and the resume token. It sends the prompt only once that
  resolves, so the agent's first call finds the task its own.

**The reply after a finish** (the core's part). The user's send in a
finished task's Work chat hands the task back to its agent with the pages
its finish kept that the user left alone. No claim prompt shows: the
user's message is the approval. The core gives the sidebar these, in
process:
- `service.resumeFinishedTask(space, {sidebar})`, with the chat's task
  (`conv.zen.id`) and the chat (`conv.uid`). It resolves null when there's
  nothing to take up: no such task, one its agent's finish didn't end,
  another chat's (the task's `source.sidebar`), one that kept no page, or
  one finished before a restart (the kept pages live in memory only).
  Otherwise it resolves `{space, name, pages, notBack}`:
  - `pages`: those that came back, each `{page, url, reloaded, stopped,
    cleared}`, under its old label where it's free. `reloaded`: it loaded
    afresh first, since a secret field changed and its evidence says a
    clean copy helps (Resume's rule). `stopped`: what its streams
    captured ("camera", "microphone", "screen"), which stop as it joins
    the agent's tabs. `cleared`: the secret fields the hand-back guard
    emptied.
  - `notBack`: those that stay the user's, each `{page, url, why}`. `why`
    is `closed`, `moved` (out of the Agents Space, marked the user's own,
    or another task's page), `navigated` (another document, history entry
    or address than after the finish's own loads, the page's own changes
    included), `clicked` or `typed`. `url` is the address at the finish,
    never where the user took the page. Such a page leaves the task: no
    ledger entry and no session value, so no adoption, claim or restart
    gives it back, and a call naming its label hears it was released.
  - With `pages` empty the task stays ended. Otherwise the pages' last
    check, their registration and the flip to the agent are one step, as
    a claim's are.
- `service.finishedTaskOf(tab)`: the finished task that kept `tab` for a
  reply, or null, for any window's copy.
- `service.noteKeptInput(rec, browser, kind)`: the user clicked
  (`"clicked"`) or typed (`"typed"`) in a kept page, and the first reason
  stays. The UI's takeover listener calls it. So does the typing sense
  (content/typing.sys.mjs), for any trusted input event in a kept page,
  fills included: it watches the pages in `zenius:keptBrowserIds`
  (`KEPT_BROWSERS_KEY`) and holds nothing back there.
- `service.keptPagesOf(space)`: the kept pages once their baselines are
  taken, `[{page, why}]` with `why` null while the page may come back, or
  null when none may: for tests, and for the sidebar to tell ahead.

The finish (`finishTask`) notes the kept pages of a task a Work chat
drives (`noteFinished`). Once its own loads are done (`endTaskCode`'s
promise, 10 s at most) it takes their baselines: each top document, and
every frame's secret fields (`snapshotKept`). A page the finish loaded
afresh counts only in the document its own clean load made (`cleanLoad`'s
`doc`): another one by then, such as the user's load while a slower
page's clean copy still ran, makes it `navigated`. The reply's own clean load
counts the same way. The sidebar calls
`resumeFinishedTask` for the user's own sends only, after its session is
up and before the prompt. The chat's zenius MCP server
(`ZENIUS_SIDEBAR_TASK`) goes on in the task at its next call, on the page
the agent last used if that came back (docs/mcp.md).

### The task feed (the core, for the UI's sidebar)

Every task's life for the sidebar's directory, whoever drives it.
- `spaces.feed()` lists the entries now: live tasks (and claimed Spaces
  while a task runs there), then the ended tasks the registry no longer
  holds, from the last day and at most 50. `spaces.json` keeps them across
  a restart (`keptEndedFeed`).
- The `taskFeed` local event (`ZeniusService.addEventListener`) carries an
  entry each time one changes: creation, ownership, the agent's words, a
  rename, the accounts it noted, the end, and the removal of an ended task.
- An entry is `{space, name, kind, source, state, reason, message, ended,
  createdAt, updatedAt, endedAt, accountsToRestore?}`:
  - `name`: the task's own, not its display name (`spaces.setDisplayName`).
  - `state`: `working` (the agent drives it), `needs_you` (the agent's
    hand-off, or a permission prompt, waits for the user), `held` (the
    user took over) or `done`.
  - `reason`: the hold's key while `needs_you` or `held` (`sign_in`,
    `manual_takeover`, a permission's), else null.
  - `message`: the agent's words (`setState`, which a hand-off's card
    shows), or null.
  - `ended`: `stopped` (the user's Stop), `finished` (the agent's
    `finish()`) or `closed` (its tabs went), only when `done`.
  - `accountsToRestore`: `[{site, account}]`, only while the agent's notes
    (`spaces.noteAccount`) are left: the account the user's tabs used on
    a site before the agent signed in there as another of theirs. An
    ended entry keeps them, across a restart too, so the UI's line at the
    end can name them for a task it doesn't drive. `site` is a bare host,
    as the URL parser gives it. `account` is the agent's text, one line
    without control or bidi characters, but it may hold other invisible
    characters inside: drop those, turn its quote marks into apostrophes
    (as `keptAccounts` does), then quote it, isolated, and show it as text.
  - `source`: `{terminal?, agent?, folder?, sidebar?}` from
    `spaces.create` or `spaces.claim` (`cleanSource`): each of the first
    three is kept only in the remote label's set (ASCII letters, digits,
    spaces and `- _ . / : @ #`, 1 to 80 once trimmed), and `sidebar`, the
    agent sidebar's conversation (`ZENIUS_SIDEBAR_TASK`), only exactly as
    given, 1 to 64 ASCII letters, digits and `-`. The rest is left out, so
    a task always starts. Show it as text.
- `setOwnership`'s `endedHow` names the end when it isn't the default
  (`finished` when the agent decides, `stopped` when the user does):
  `closed` from the last tab's close and from the Agents Space's removal.
  The agent's next call gets it as `ZEN_TASK_SPACE_INACTIVE`'s
  `data.reason`.
- The steps a task's calls made are the input layer's (`input/steps.sys.mjs`:
  `stepsOf(spaceId)`, `onStep(fn)`), next to the feed, not in it.

### Flagged and listed (the core's evidence)

Two of the evidence flag's reasons are the core's (the observe layer's
`markEvident`). Both get the UI's warning on the page, not a hold or a clean
copy: the danger is the page itself.
- `flagged`: `page.flag {space, page, reason}` (`methods/pages.sys.mjs`)
  marks the page's top document with the agent's one-line reason.
- `listed`: from the first task page to the last (I4), the service observes
  `window-global-created`. Each new http or https document of a task tab is
  classified (`nsIURIClassifier.classify`), and one on a phishing, malware,
  unwanted or harmful list is marked with `"<kind>: <list>"`, for example
  `phishing: goog-phish-proto`. Gecko blocks such a page as it loads, so
  this finds the one someone clicked through its warning to. Tests use
  Mozilla's `moztest-*` entries offline, through `network.dns.localDomains`.

### The hub's socket (the core, reading the UI's sidebar and the input layer)

`modules/hub.sys.mjs` serves the hub's socket (PROTOCOL "Hub"). What it
reads of a chat, which chats there are and each message as the panel shows
it, is in `modules/sidebarchats.sys.mjs`, which `chats.search` and
`chats.read` use too (The sidebar's earlier chats, below). It keeps
no state of the sidebar's or of the input layer's: it reads theirs, and acts
only through the calls the panel's own presses make: Enter, Edit, an ask
card's Send or Skip, a permission's button, Stop, Continue in Work, and a
task menu's Rename, Pin and Archive. So AgentService's rules hold with no
copy of them in the hub. The checks that live in the sidebar's UI, which
the hub can't call, are mirrored in it, each with a comment at the UI's
that names its mirror, so a change to one goes to both:
- `askChecked`: the ask card's `wordsFor`, `askComplete` and pick rule
  (`panel.js`).
- `editTarget`: `startEditing`'s and `sendEdit`'s busy and archived checks
  (`panel.js`).
- `hub.edit`'s blank words: `sendEdit`'s rule, the composer's default only
  for a passage or files (`panel.js`).
- `hub.rename`'s compare: both Rename boxes' `endRename` (`panel.js`,
  `directory.sys.mjs`).
- `hub.pin`'s refusals: the row menu's Pin (`directory.sys.mjs`'s
  `openMenu`).

A change to what it reads keeps the hub in step:
- The sidebar (`agent-sidebar/AgentService.sys.mjs`), once a window has
  started it (`AgentService.base`, then `tasksReady` and `chatsReady`):
  - `tasks`, `chatOfSpace(space, source)` and `externalTasks()` find a
    Work chat by its uid or a task's space, and tell another program's
    task from no task.
  - `serializeMessage` (exported for the hub), `taskName`, `conv.task`,
    `conv.busy`, `conv.queue`, `conv.archivedAt`, `conv.pinnedAt`,
    `isCredentialAsk(ask)` (an ask's `credential`), `zenTasksBy(uid)` and
    `conv.subscribe` (its `add`, `update`, `truncate`, `reset`, `task`,
    `busy`, `queue`, `zen` and `offer` changes) give a chat and its
    changes. The hub adds the live state the file's form leaves out, and
    leaves out the sidebar's bookkeeping. A `reset` once the chat is out of
    `tasks` is its removal: `removeTask` and `pruneTasks` take it out
    before `forget` resets it.
  - `enqueue(conv, {question, source: "phone", attachments, [USER_SEND]:
    true})` is the composer's Enter for `hub.reply`. `send()` puts
    `PHONE_NOTE` (`remote.sys.mjs`) before such a question in a Work chat,
    the panel says "from your phone" over it, and the panel's own edit or
    Retry of it is the user's own words (`ownSource`).
  - `editPlan(conv, i)` and `editLossText(plan, work)` give `hub.editLoss`
    the edit box's line. `send(conv, {question, selection, attachments,
    replace, source: "phone", carried, [USER_SEND]: true})` is the panel's
    Edit, then Send, for a Work chat's `hub.edit`, which keeps the phone's
    source.
  - `answerAsk(conv, message, answers)` and `answerPermission(conv,
    message, optionId)` are an ask card's Send or Skip and a permission's
    button, for `hub.answer` and `hub.permission`.
  - What `hub.editLoss`, `hub.edit`, `hub.answer` and `hub.permission`
    read of a message: its `role` and `hidden`; a question's `selection`,
    `attachments` (the files whose contents the sidebar still holds) and
    `carried`; an ask's `questions` (`key`, `options[].value`, `multi`,
    `other`) and `answer`; a permission's `options[].id` and `answer`.
  - `taskName` and `earlierEntry` give the hub its names: the user's
    Rename, else the one round one settled (`settleName`). A zenius task's
    own name is never one.
  - `renameTask`, `pinTask`, `unpinTask`, `canPin` (with `pins.sys.mjs`'s
    `PIN_CAP`), `archiveTask` and `unarchiveTask` are a task menu's, for
    `hub.rename`, `hub.pin` and `hub.archive`.
  - `conv.activeAt`, which the tasks file keeps too, orders `hub.list`.
  - Chats: `liveChats` (a tab's, by uid, only in a window whose chats are
    kept) and `savedChats` (the chats file's), read as the file keeps them
    (`serializeChat`, `chatMessage`, and the directory's name from
    `earlierEntry`), with `oneLine` for a preview, and `conv.workOffer`.
    `subscribeChanges(fn)` tells the hub what no chat's own changes do: a
    tab shows a chat (`shown`), lets go of it (`letGo`, with its saved form
    and the messages it had, so a watch goes on with the same ids), its
    tab's page or the agent's title changed (`page`, `title`), and saved
    chats went (`chats`, with no chat). A `reset` of a Chat no tab holds
    any more is a clearing's (`clearChat`), which took the saved one too.
  - `cancel(conv)` is the panel's Stop for `hub.stop`, and `remoteActive`
    (`remote.sys.mjs`) says whether a remote task still ran.
  - `zenFrontTab(conv)`, `pageAddress` and `pageTitle`, with
    `AgentSidebarPictureParent.sys.mjs`'s `paintable(conv, tab)` and
    `drawPicture(conv, tab, {width, height})` on a stand-in chat
    (`{kind: "work", zen: {id: space}}`), give `hub.peek` the live card's
    picture. The hub encodes the JPEG, with the observe layer's `toBase64`.
- The glue of the window whose tab shows a Chat (`window.ucAgentSidebar`):
  `tabOfChat(conv)` finds that tab, never in a private window;
  `enqueue(conv, {question, source: "phone", attachments})` is that Chat's
  composer's Enter, with the tab's page as it goes out; `submit(conv,
  {question, selection, attachments, replace, source: "phone"})` is its
  panel's Edit, then Send, with the tab's page then; and
  `continueFromPhone(chat)` is the offer's press, with nothing on the
  screen changing. The glue tells `AgentService.tabPageChanged(conv)` as a
  tab goes to another page or its title changes.
- The glue of that window, or for a Work chat of any window where the
  sidebar started but a private one: `readAttachment(file)` reads the
  phone's images as the panel reads an attached image (`attachments.mjs`,
  in the window's realm), and `defaultQuestion()` is the composer's
  question for files that come with no words.
- The input layer: `stepsOf(space)` and `onStep(fn)`
  (`input/steps.sys.mjs`), the ring the sidebar reads too.
- The core: `spaces.feed()` says what is a task, a record's `ownership`,
  `paused` and `gone` give the picture's refusals, and
  `ZeniusUI.stopByUser(rec)` is the strip's Stop for another program's
  task. `RpcServer`'s `onInvalid` lets the hub end a connection whose first
  line isn't a JSON object, and its `maxFrameBytes` and `onTooLong` cap a
  frame on the hub's socket (`service.sys.mjs`'s `HUB_FRAME_MAX`), before
  `hub.auth` too, without ever holding a longer one whole.

### The sidebar's earlier chats (the core, reading the UI's sidebar)

`methods/chats.sys.mjs` gives the sidebar's own agents its earlier chats
(PROTOCOL "Earlier chats"; agent-sidebar.md, "Earlier chats"). It reads the
chats as the hub does, by `modules/sidebarchats.sys.mjs`, and keeps nothing
but each message's folded text (a WeakMap, by the message's version). A
change to what it reads keeps it in step:
- `AgentService.lookBack(from, {tool, args})` says whose look a call is and
  whether it may read: `{refused}`, the sentence for the agent, or
  `{leftOut, codex}`, the ids it leaves out and whether they're all the
  Codex Chats that answer now. The rules are the sidebar's, so the core has
  no copy of them.
- `conv.fromPrivate`: a Work chat no look finds.
- `taskName` and `earlierEntry` for the names, `oneLine`, `lineOf` and
  `quotedOf` to write them, `conv.activeAt`, `conv.createdAt`,
  `conv.archivedAt`, `conv.busy` and `conv.ownWork` for a chat's line, and
  `CHATS_MS` for how long Chats are kept.
- The sidebar reads one thing back: a chat's own line in a look's result, which
  begins `Chat "<name>" (id <uid>` or `Work chat "<name>" (id <uid>`, behind a
  row's number in a search (`chatLine`; AgentService's `LOOK_LINE`). The names
  in the agent's answer become links by it, so a change to one side goes with
  the other.
- A message's `v` (`Conversation.touch`), by which it knows that a message
  changed.

## Content modules

A content module is `runtime/JS/zenius/content/<module>.sys.mjs`; `<module>`
may contain `/` (for example `snapshot/index`). Each exported function you
call through `ctx.content` has the shape:

```js
// content/example.sys.mjs
export async function countLinks(actor, args) {
  // actor is the ZeniusChild (a JSWindowActorChild) for this frame:
  // actor.contentWindow, actor.document, actor.browsingContext.
  return actor.document.querySelectorAll(args.selector).length;
}
```

- It runs in the frame's own process with chrome privileges. Page objects are
  behind Xrays; `Cu.waiveXrays(obj)` sees page-defined properties.
- Only web content processes have the actor (`remoteTypes: web,
  webIsolated, webCOOP+COEP`): never the parent's own tab documents
  (`about:preferences`), nor file, privilegedabout or extension processes.
  A content call there fails with `ZEN_UNSUPPORTED`. A method exempt from
  the I5 check answers such a document from the parent.
- Arguments and return values are structured-cloned across processes: plain
  data only. Return JSON-safe values (`toJSONSafe` from
  `modules/serialize.sys.mjs` helps).
- Throw `ZenError` (from `modules/errors.sys.mjs`) for expected failures; the
  code, message and data reach the client unchanged. Other errors become
  `ZEN_INTERNAL`.
- If the document goes away mid-call (navigation, tab closed, crash), the
  call fails with `ZEN_PAGE_UNRESPONSIVE`, `data.reason: "context_destroyed"`.
- Modules are imported once per content process and cached. Restart the dev
  instance after editing them (`zen-dev.sh <name> restart`).
- To push something to the parent unprompted, call `actor.emit(name, params)`;
  the service re-emits it with `space` and `page` filled in. A content
  process is the untrusted side, so the service takes only the names in
  `CONTENT_EVENTS` (`modules/service.sys.mjs`: `observe.console`,
  `observe.media`, `observe.refused`, `observe.sound`), only from a page of
  an agent task, and drops the rest. `observe.guardFailed` is listed too,
  from any web-content document: the parent only logs and keeps it, and no
  agent hears it. A new content event needs its name added there.
- Running code in the page's own world: `pageWorldSandbox(win)` and
  `evalFunction()` / `evalAsync()` in `modules/sandbox.sys.mjs`. Results come
  back through an exported callback, so awaiting page promises is safe.

The actor is registered for all frames in tab browsers only
(`messageManagerGroups: ["browsers"]`), with `safeForUntrustedWebProcess:
true`, which Gecko 160 requires for web content processes.

**Page guards.** The actor listens for `DOMWindowCreated`, so its child
exists in every document of every tab.
- Its child imports only `content/taskset.sys.mjs`, a leaf with the checks
  (`isAgentTaskPage`, `isAgentDriven`, `needsRefusals`, …) and the
  sharedData keys. So a user's document loads nothing else of zenius (I4).
  `content/guards.sys.mjs`, `content/refusals.sys.mjs` and the modules a
  call needs load with a task's first document. Both re-export the leaf's
  names. The parent's modules take the keys from the leaf too.
- In a page of an agent task (`isAgentTaskPage`, under any ownership), the
  child installs the page guards before the page's scripts run. That costs
  one Set lookup per document elsewhere.
- In the same documents, top and frames, it makes each guard actor that
  `service.addGuardActor(name)` published (`zenius:guardActors`):
  `this.manager.getActor(name).installGuards()`. The UI's guard actors have
  no DOMWindowCreated of their own, so a user's document never makes them.
- Each guard checks `isAgentDriven` per call. So a tab the user holds
  behaves natively, and a page they loaded meanwhile is guarded once they
  hand it back.
- A tab that joins the task-page set already has documents: an adopted tab,
  a task claimed again after the user's Stop, a new page's first document.
  `publishAgentBrowsers()` calls `ZeniusService.installGuards(tab)` for it,
  and `pages.adopt` awaits that.
- `installGuards` sends `"installGuards"` to every guard actor in every
  current document of the tab, the top one and its frames, and waits at
  most 2 s. Each actor's child installs once per document, so a repeated
  request changes nothing.
- Another actor whose child guards documents does the same: its child has
  `installGuards()` and answers `"installGuards"`, and it registers with
  `service.addGuardActor(name)`, which publishes the name. The UI's
  `ZeniusClipboard` and `ZeniusSystemUi` do.
- `guards#installed` tells a test whether a document has the page guards
  (`tests/core/guards.test.mjs`).

## Tasks in the Agents Space

The design for SPEC §3.4 and §3.5 (2026-11-20), and what runs. The one-workspace-per-task model it replaced, and its pref
`zenius.agentsSpace`, are gone.

**Built** (`tests/core/agents-space.test.mjs`): records, the Agents
Space's lifecycle, placement, each task's own tabs in `tabs.list`,
`pages.list`, `userPage` and `finish`, the session value, the UI's tag
attribute, waiting closes with the pill's Close and Keep, the auto-close and
the front tab; the restart rebuild (`tests/core/restart-*.test.mjs`).

**Records.**
- `modules/spaces.sys.mjs` keeps a record per task and per Zen workspace:
  the `space` ids and `rec` objects the methods use.
- `rec.kind` is `workspace` (the user's, or one an agent claimed) or
  `task` (in the Agents Space).
- `rec.uuid` is the workspace a record's new tabs open in: for a task, the
  Agents Space. There is no separate `home`.
- `spaces.json` version 2 keeps a list of records (version 1 kept them by
  uuid, which tasks share), `agentsSpace {uuid, name, icon}`, and per task
  `lastNamedAt`, for the auto-close. A version 1 file loads as workspace
  records.
- No migration beyond that: the daily install comes after this.

**Which tabs are a task's (built).** A tab belongs to a task while it
carries the session value `zenius` (`TAB_VALUE_KEY`), written with
`SessionStore.setCustomTabValue(tab, "zenius", …)`. `readTabValue(tab)`
in `modules/pages.sys.mjs` reads it:

```json
{"v": 1, "task": 7, "label": "p2", "openedBy": "agent", "opener": "p1", "sync": "1795510523071-6046f761-..."}
```

- Only tasks (`kind: "task"`) write it: a workspace's tabs are its by
  where they are.
- `sync` is the tab's Zen sync id (`tab.id`) when the value was written,
  or null before Zen gave the tab one: Zen gives it from a queue of its
  own, after `TabOpen`. Once Zen has, the value of a tab a task holds
  names it. With window sync off, Zen still gives every tab a sync id,
  and the session keeps it across restarts.
- `movedFrom`, on a tab moved to another window, is the sync id its old
  tab had (`pages.carryOver`).
  - Zen closes the old tab's copies in the other windows later, from its
    own event queue and with an animation. A window's session state lists
    every tab still in its strip (`gZenWorkspaces.allStoredTabs`),
    closing ones too.
  - So a quit right after a move can bring those copies back. They come
    back blank, with their own sync id and the task's value, which names
    them as the task's.
  - The restart rebuild closes them before anything else (below). Zen
    never gives a sync id twice, so only those copies have it.
  - The moved tab's `sync` is its own from the move: none in a torn-off
    window, or none until Zen gives it one. So a quit at any point finds a
    value the moved tab owns.
  - Putting the moved tab back writes its value afresh, without
    `movedFrom`, so a later restart has nothing to act on.
- **A tab the user makes from a task's tab is theirs.** Firefox copies a
  tab's session values into the tabs made from it: Duplicate Tab, Reopen
  Closed Tab, Reopen Closed Window. Zen gives a duplicate and a reopened
  tab a sync id of their own (Duplicate Tab clears the saved one, and
  Reopen Closed Tab doesn't restore it). So:
  - when a tab restores (`SSTabRestoring`) carrying a task's value and no
    task holds it (`pages.holderOf(tab)`: a page, a tab a ledger keeps, or
    a close that waits), the service deletes the value and the tag;
  - the restart rebuild counts a value only on the tab whose sync id it
    names (`ownValue(tab, value)`, below).
  - Each window listens for `SSTabRestoring` only once the session has a
    task's tab: from the first task value written (`pages.onTaskValue`),
    the rebuild's for the tabs it brings back included. So a Zen without
    tasks holds nothing more (I4). A tab restored before that, such as one closed in
    an earlier session, keeps its value until the next restart, whose
    rebuild drops it: nothing else reads a value to find a task's tabs.
- `pages.register` writes it, for pages, popups (`adoptPopup`) and
  adopted tabs.
- `pages.addUnmanaged(rec, tab, openedBy)` writes it without `label`: a
  released page, `finish()`'s kept pages and the task's other tabs, the
  blank tab the last `pages.close` leaves, a tab the user opens from a
  page. The tab stays the task's, unmanaged.
- A tab the user opens from a page of a task that hasn't ended gets
  `{v, task, openedBy: "user"}`: `service.noteOpenedTab(tab, options)`,
  from the `addTab` wrapper. That's decision (b): it never becomes a page
  by its opener alone.
- **The user's own tab.** The UI's "Use your own tab" opens a tab for a
  page the user logs in to themselves, then calls
  `pages.markUserOwn(tab)`. That writes a session value of its own,
  `zenius-own` (`OWN_TAB_KEY`), kept across restarts and window moves, and
  drops the tab from any task. No task ever holds such a tab (I2):
  - `tabsOf` leaves it out, so `tabs.list`, `pages.adopt` and a claim of
    its workspace do;
  - `userTab` leaves it out too;
  - `addUnmanaged` refuses it;
  - `spaces.list`'s `recentTabTitles` never shows it.
- **The UI's tag.** A task's pages not of user origin carry the attribute
  `zenius-task="<id>"` (`TASK_ATTR`). It's set with the label and removed
  with it (release, `finish`'s keep, `dropSpace`). The UI writes
  `zenius-task-state` beside it.
- A tab moving to another window is a new element there: `TabClose` with
  `adoptedBy` copies the value and the tag (`pages.carryOver`). The value
  names the new tab's own sync id from the move, none until Zen gives it
  one, while a task holds the tab, and the old tab's as `movedFrom`.
  - A page goes with its document. When the tab that moved held it, the
    page is the new tab, and `pageMoved` goes out. carryOver runs at the
    old tab's `TabClose`, before Firefox swaps the browsers, so it goes by
    the old tab's permanentKey, which the swap brings to the new tab.
  - A copy that moved without the document (another window's copy of a
    page) takes nothing. Firefox has already moved the old tab's session
    values into the new tab, so carryOver deletes the task's: the new tab
    is the user's. The page stays with its document, or ends with it.
  - A tab the task keeps that isn't a page goes the same way. Its copy
    with the document is the one whose contents show (window sync), else
    the one that moved, as for a tab no window has selected since a
    restart. Moved with it, the tab keeps the tab id the task's ledger
    holds it by: carryOver gives the permanentKey that moves to the new
    tab that id.
- The value moves with the tab: a tab the user drags to another Space stays
  the task's.
- Tab ids (`t12`) still don't survive a restart; the value does.
- Lookups stay in memory, in `Pages` (`lookup(tab)`, `findTab`). The value
  is written on each change and read only at start.

**Windows: a page is its sync id** (built, 2026-11-20; suite
`tests/core/windows.test.mjs`). Zen 1.24 makes every window a view of the
same tabs (`zen.window-sync.*`, on by default):
- Each tab has a copy in every synced window. The copies share Zen's sync
  id, `tab.id`.
- One copy holds the page's docShell, and with it the page's `browserId`.
  Zen moves the docShell to the copy the user selects in the focused
  window, and off a window before the window closes.
- Each copy keeps its own `permanentKey`.

zenius treats a tab's copies as one tab:
- **The live copy.** `pages.tabFor(page)` returns the copy that holds the
  page's docShell, in whichever window. So `resolvePage`, content calls and
  the content guards' browser-id sets follow it. In
  `modules/windows.sys.mjs`, `copiesOf(tab)` lists a tab's open copies
  (most recently used window first), `liveCopy(tab)` gives the one with
  the docShell, and `copyIn(tab, win)` gives one window's copy.
- **Any copy maps to its page.** `pages.lookup(tab)`,
  `pages.forBrowser(browser)`, `service.lookup(tab)` and
  `service.controlOf(browser)` take any copy, live or not.
- **Shown, and counted once.** `isShown(tab)` is true when any copy is
  shown in its window. Tab lists keep one element per tab, the live copy:
  `tabsInWorkspace`, `pages.tabsOf`, `tabs.list`, `spaces.list`.
- **Marks on every copy.** The session values `zenius`, `zenius-own` and
  `zenius-unused` (an agent's tab the user hasn't been on yet: "Watching a
  task") and the tag `zenius-task` go on every copy: copies in windows
  opened later and copies Zen remakes (pin, unpin, Essentials, split view)
  get them on their `TabOpen`. `isUserOwn(tab)` is true when any copy has
  the mark, and a tab the user's own tab opens is their own too
  (`noteOpenedTab`). Keep-alive is on the live copy. A tab's id (`t12`) is
  the same for every copy.
- **Restart.** Zen restores every window with its copies, one state per
  tab (measured with two windows). The rebuild finds one page per tab and
  gives every copy the marks any copy has.
- **Tear-off.** Move to New Window, or a drag out of the strip, makes an
  unsynced window: Zen gives its tabs no sync id, keeps none for them
  across a restart, and closes the copies the torn-off tab leaves in the
  other windows.
  - Torn off with its document, a page stays the task's in the new window
    (by its permanentKey; its value names no sync id). The close of the
    last copy left behind keeps the page when `tabFor` finds its document
    in another tab. The restart brings it back there.
  - The new window has no Spaces, so `workspaceWindows()` leaves it out.
    `pages.userTab`, the page a hand-off or Take over holds, also looks
    at each window that holds one of the task's tabs: the page the user
    sees there is the one they get, and the hand-off's clean load covers
    its document. The task's front tab follows the page into its new tab
    (`#rehome`).
  - Torn off from another window's copy, a page loses its document too:
    Zen closes the live copy with the others, so the page ends
    (`pageClosed`), and the new window's tab is the user's.
  - A tab the task keeps that isn't a page, torn off with its document,
    stays the task's under its tab id. The close of the last copy left
    behind keeps it in the ledger while another open tab has that id
    (`pages.movedTab`), so the task doesn't end. Its value names no sync
    id, and the restart brings it back there. Torn off from another
    window's copy, it ends with the copies Zen closes.
  - A quit before Zen has closed the copies a torn-off tab left behind
    can keep them in the session. The restart closes them by the moved
    tab's `movedFrom`, whether the tab was a page or not.
- **Compare with `sameTab(a, b)`** (`modules/windows.sys.mjs`), not `===`:
  two copies of a tab are the same tab.
- **`pageMoved`.** When a page's live copy changes, the service emits
  `pageMoved {space, page, from, to}` with `service.emitLocal`, in process
  only, since it carries the elements.
  - The UI moves the pill and the cursor to `to`.
  - State of your own keyed by a `<tab>`, a `<browser>` or a
    `permanentKey` starts fresh on the new copy. Key it by the page's
    `browserId`, which moves with the docShell, or move it on `pageMoved`.
- Without a sync id (window sync off), a tab is its own only copy.

**The Agents Space.**
- `spaces.create` calls `#ensureAgentsSpace(win)`. That creates it once:
  `createAndSaveWorkspace(name, icon, dontChange = true, 0)`, which
  propagates it to every window without switching any of them, with the
  name and icon it last had (default "Agents").
- It has no record: `spaces.list` lists its tasks, not the Space.
- `spaces.agentsSpace` is `{uuid, name, icon}`, `uuid` null while it
  doesn't exist; `spaces.isAgentsSpace(uuid)` tests a tab's workspace.
- After each task tab's close and each task's removal,
  `spaces.maybeRemoveAgentsSpace()` removes it if no tab is in it and no
  window shows it. A rename or new icon from the user is noted at each
  `refresh()` and kept.
- A user who deletes it sends no event. `refresh()` notices, and so does
  the tab-close path, since every task's pages close. Both end those tasks
  with `source: "user"`.

**Opening tabs.**
- `addBackgroundTab(win, uuid, {userContextId, place})` in
  `modules/windows.sys.mjs` adds an `about:blank` tab with `inBackground`,
  `skipAnimation` and `skipBackgroundNotify`, then moves it into the
  Space: with `place`, else with Zen's `moveTabToWorkspace`.
- `pages.addTab(rec, win)` adds it and places it: a page, or the blank tab
  `pages.close` leaves. A popup comes through the `addTab` wrapper (with
  the same three options), and `adoptPopup` calls `pages.moveIn(rec, tab)`.
  - Placement is `placeTab(tab, uuid, after)`: right after `after`, the
    task's last tab (or the folder or split view holding it), else at the
    bottom. A tab from another Space enters in that one move.
  - While any window shows the Agents Space and its strip can't scroll
    (`pages.stripCanScroll(win)`; the UI's), the tab goes to the bottom.
    `pages.settle()` moves it next to its task once no window shows the
    Space, on a window's next `TabSelect`.
  - It moves no other tab.
- **Window sync and placement** (measured on Zen 1.24.2b):
  - Zen copies a new tab into the other windows from its `TabOpen`
    handler, and moves the copies on `TabMove`, to where the tab is at
    that moment. In an RPC call the handler runs inside `addTab`; in a
    promise job, right after.
  - `moveTabToWorkspace` puts a tab at the top of the Space
    (`zen.view.show-newtab-button-top` is true by default). So
    `placeTab` moves a tab into the Space at its place in one move, and
    the copies land there too.
  - Tabbrowser fires `TabMove` only when a tab's index changes, and
    `gBrowser.tabs` lists only the Space the window shows. A move inside
    a Space the window doesn't show fires none, so `placeTab` then calls
    window sync's own move handler for the copies.
  - Copies of an agent tab open as the tab does: the `addTab` wrapper
    adds `skipAnimation` and `skipBackgroundNotify` while
    `copyingAgentTab()` says window sync is copying one. Zen's open
    animation would slide a window's tabs down over 120 ms, and Firefox's
    background-tab notification scrolls a strip to the new tab.
  - Window sync animates its move of a copy in a window that shows the
    copy's Space (`handle_drop_transition`), as a drag from where the copy
    sat: from a Space that window doesn't show. The tabs in between start
    a row off and slide back over about 300 ms. The guards wrap each
    window's `tabDragAndDrop.handle_drop_transition` and skip it for
    copies of a tab zenius placed in the last 2 s (`zeniusPlaced(tab)`;
    `placeTab`, `addBackgroundTab` and `pages.moveIn` call
    `notePlacing`). The user's own drags still animate.
  - A window can lack a copy for good. Zen hands a new window the other
    windows' tabs as a first window's state, and Firefox's
    `restoreWindow` drops a first window's lone tab with no history: a
    window opened while a new agent page is the session's only tab gets
    no copy of it. Window sync puts a copy after the copy of the tab
    before it and does nothing when that one is missing, so the next
    page's copy stays where it opened, in the Space the window shows.
    So `registerWindow` makes a new window's missing copies of agent
    pages (the Agents Space's and claimed workspaces'), once its window
    sync is ready (`fillCopies(tabs, win)`; made as Zen's `on_TabOpen`
    makes one). `fillCopies` runs only in a promise job: Zen's queued
    `TabOpen` handler must find the copy's sync id set, or it would copy
    the copy into every window.
  - A tab before the original whose copy is gone already, a closing tab's,
    leaves the copy where it opened too. So `placeTab` never puts a tab
    right after a closing one (`closing`, or in Tabbrowser's removing
    tabs), but before them; a close that waits for the user (Closing
    tabs, below) is an open tab still.
  - After each placement, `repairCopiesSoon(tab)` checks every window's
    copies of the tab's strip up to the tab: it makes those a window
    lacks, and moves those outside the strip of the tab's Space in that
    window into it, each after the nearest copy already there, else
    first, as window sync places one (`zenHandleTabMove`, with
    `notePlacing`). A copy window sync put in that strip already stays,
    unless the window lacks the copy of the item before the tab
    (`lacksItemBefore`): in a window that shows the Space, window sync
    leaves the copy at the strip's end then. Once the copies it lacked
    are made, window sync puts it after them (`syncCopies`). It runs in
    a promise job when the tab has its sync id, and again each time
    window sync has handled the tab's `TabOpen`
    or `TabMove` in the next 10 s (`ZenWindowSync.addSyncHandler`,
    removed at shutdown). A new tab gets its sync id, copies and their
    first place in window sync's queued `TabOpen` handler, which may run
    after the tab's add and move; the check right after it runs before
    the view keeper puts each window's view back. A Zen without
    `addSyncHandler` gets the check once the tab has its id
    (`syncedSoon`). The strip it checks leaves out Zen's empty tab, which
    Zen puts first in the strip of the Space a window shows, and glance
    tabs (`stripTabs`).
  - The same handler gives an agent's page's copies its icon
    (`copyIcon`). Window sync sets each copy's icon from the page's
    image attribute, which for an SVG favicon Gecko has made a
    `moz-remote-image:` URL, and `setIcon` refuses that as remote: the
    copies of a new page kept no icon. So after window sync's
    `ZenTabIconChanged` handler, a page with the UI's tag whose contents
    show gives each copy its browser's `mIconURL`, the `data:` URL.
    `fillCopies` calls it too, after its own direct call to that
    handler, which `afterWindowSync` doesn't see. The user's own tabs
    stay as Zen leaves them.
  - After a restart, Zen marks no copy of a restored background tab as
    the one showing it until a window selects one. Till then Zen takes no
    title for any copy, and window sync passes on none of the tab's icon
    or title changes. A window that then selects a copy loads a document
    of its own there, beside the one the agent drives. So the restore gate
    marks the copy a call loads a page in, as window sync marks a selected
    copy, when no copy has the mark (`markLiveCopy`). The page's title and
    icon then reach every copy, and a window that selects another copy
    gets this one's docShell. Once task tabs are back, the rebuild also
    has window sync call `afterWindowSync` (`followWindowSync`), so
    `copyIcon` covers restored pages too.
- `pages.keepView(fn)` runs every strip change zenius makes and returns
  its value: `addTab` from the add on (which passes through the window's
  active Space), a popup's add and move, `closeTab`'s `removeTab`, and
  `settle()`. The UI's view keeper replaces it: Zen's strip has no scroll
  anchoring. For an add, it puts every window's view back once window sync
  has made the copies (`syncedSoon`).

**Closing tabs (built).** `pages.closeTab(tab)` is how agent code closes
a tab, for every kind of record. It returns whether the close waits.
- A window *shows* a tab (`isShown(tab)`, `shownTabs(win)` in
  `modules/windows.sys.mjs`) when the tab is the window's selected tab, or
  in the split view holding it (Zen's `split-view-group`). Minimized or
  covered windows count (SPEC §3.5); with window sync, each window counts
  on its own. Being on screen is for what depends on being seen (the UI's
  checks).
- A tab no window shows closes at once, inside `pages.keepView`.
- A shown tab waits, and leaves its task now: its label ends
  (`pageClosed` goes out), the tag and keep-alive go, and its session value
  gets `closing: true`. The service emits `tabClosing {space, tab}` with
  `service.emitLocal`, in process only, since it carries the element: that's
  the UI's "Task finished" pill.
- The tab closes on the first of these:
  - a `TabSelect` in its window that leaves it unshown (another tab, or a
    workspace switch): `pages.closeLeft()`;
  - `service.closeDeferred(tab)`, the pill's Close.
- `service.keepDeferred(tab)`, the pill's Keep, ends the wait: the tab
  stays as the user's, a tab of user origin of its task while the task
  exists (a plain tab once it's gone). A waiting tab dragged to another
  window is the user's too.
- `pages.close` returns `{ok, deferred}`, and `finish` counts waiting tabs
  in `pendingCloseCount` (PROTOCOL). A `finish` that closes the task leaves
  the Agents Space while a waiting tab is in it; it goes after that tab.
- `finish` never removes a workspace (SPEC 3.4). On a claimed workspace of
  the user's, even with no tab of theirs left, it closes the agent's pages
  and ends the task, and the workspace stays the user's: `closedSpace`
  false. `spaces.remove` deletes a workspace only for test cleanup, and not
  while a window shows it.
- An Agents Space left empty while a window shows it (the user closed its
  last tab there) goes at that window's next `TabSelect` elsewhere.
- At start, tabs marked `closing` close, unless a window shows them
  (step 4).

**The auto-close (built).** SPEC §3.4, at Zen start (step 4) and when a
client connects (the server's `onOpen`, before the client's first frame):
- `service.isIdleTask(rec)`: a task the agent owns (not paused), never
  handed to the user (`rec.handedToUser`, set by any move to
  `agentDelegatedToUser`), all of whose tabs the agent opened, that no
  client named for `zenius.autoCloseHours` (default 72; 0 turns it off).
  The UI's panel marks the same tasks.
- `rec.lastNamedAt` is updated by `ctx.resolveSpace`, so any method with
  `space` counts, and saved at most once a minute per task.
- `service.closeIdleTask(rec)` closes it as `finish({keep: []})` does
  (`finishTask` in `methods/spaces.sys.mjs`), waiting closes included: the
  auto-close and the panel's one-click close. Like the agent's finish, it
  first lets each page from before the start that the user touched leave
  the task (`leaveTouchedBeforeStart`; "Documents from before the start",
  below), and closes once that check has answered: the auto-close then
  closes the task only if it's still idle, and a check that fails closes
  nothing.

**Which tabs a task has (built).** `pages.tabsOf(rec)`: a workspace
record's are every tab in its workspace; a task's are its pages and the
tabs its ledger keeps unmanaged (`ledger.unmanaged`, tab id → origin).
`tabs.list`, `findTab`, `inventory` (so `finish`) and the snapshot layer's
untracked count go through it. A finished task's kept pages stay in its
ledger, unmanaged; the task goes when its last tab closes.

**`userPage` and `active` (built).** A task's `userPage` is the task's tab
a window shows (its front tab, if a window shows that one). Otherwise it's
the task's front tab, `pages.frontTab(rec)`: Ego's current Page, the tab the
user would see on opening the task, where the UI's panel Open lands.
- The front tab is whichever came last of:
  - a tab the agent made current: `pages.new`, an acting call
    (`ACTIVATING_PAGE_METHODS`, from `#afterCall`), keys and the cursor
    (the UI's `notePage`, which the service follows with `onNotePage`);
  - a task tab the user selected (`TabSelect`).
- Else it's the task's first page, else its first tab. If the front tab
  closes, the same fallback applies.
- It's kept in memory: after a restart it's the first page until one of
  those happens.
- It moves no window (I1). `pages.list`'s `active` marks the same tab
  (`pages.userTab(rec)`).

**Restart (built).** The first window starts the rebuild (or a timer, 30 s
after start, if no window comes). It waits, at most 30 s in all, for
`SessionStore.promiseAllWindowsRestored` and then every window's
`gZenWorkspaces.promiseInitialized`: until a window's tab strip is set up,
Zen's `allStoredTabs` lists only part of its tabs (a flake under load).
Then:
1. `spaces.healAgentsSpace()` sorts out the Agents Spaces Zen brought back,
   by zenius's mark (below).
2. The copies a move left behind close (`pages.closeLeftBehind`).
   - A copy closes only when its sync id is, whole, the `movedFrom` of
     another tab's task value. Whatever value the copy carries makes no
     difference. The moved tab itself never closes this way.
   - The value that names it needn't be its tab's own. A Duplicate Tab of
     the moved tab carries it too, and either way only the old tab's
     copies can have that id.
   - Every window's copy closes at once, with no animation, so a quit
     right after the rebuild can't keep one either.
   - The rest of the rebuild skips them.
3. Each tab's value puts it back in its task: under its label if it was a
   page (`pages.reattach`), else as an unmanaged tab of its origin. A tab
   marked `closing` closes, or waits if a window shows it, as §3.5's closes
   do. A value naming a task that's gone is deleted.
   - A value counts only on the tab whose sync id it names
     (`ownValue(tab, value)`). On any other tab, it's one Firefox copied
     into a tab the user made, and it's deleted: the tab is the user's.
   - A value that names no sync id, as the runtime wrote before 0.1.5,
     can't show which tab it was written for, so it's deleted too. Tasks
     running at the update to 0.1.5 end at its restart, and their tabs
     stay the user's.
4. Tasks none of whose tabs came back are removed, which frees their names.
   Their ids go into a list in `spaces.json` (the last 64). A call naming
   one fails at once with `ZEN_TASK_SPACE_NOT_FOUND`,
   `data.reason: "not_restored"`.
5. `publishAgentBrowsers()` runs, and documents restored tabs already have
   get their guards. With `zen.workspaces.continue-where-left-off`, a
   window on the Agents Space at the quit loads its selected agent page at
   start, before zenius starts at all: its scripts run with no guard, and
   its URL passes no I5 check. The rebuild notes that document
   ("Documents from before the start", below). A held secret step's tab
   among them wrote to the HTTP cache with none of its sites noted: its
   mark says overflow, so its hand back clears every site's caches, and
   every site's caches clear once that load is done. That clear comes after
   the publish, which turned the capture on, so nothing the page fetches
   before it stays.
6. `maybeRemoveAgentsSpace()` runs, then the auto-close.

`dispatch()` holds every call until the rebuild ends, in arrival order. The
rebuild reads no network and no page.

**Unloaded pages (built).** Zen restores tabs unloaded, and the user can
unload one. Before a `page.*` method runs on a page whose tab is unloaded
(`pending`, or with no browser yet), `dispatch()`'s first page gate acts
(`pages.close` isn't a `page.*` method: the tab closes unloaded):
- `page.goto`: inserts the tab's browser (`gBrowser.insertBrowser`), then
  waits for `SSTabRestoring`, Zen's sign that the tab's history is back.
  Only from then on does Zen's session restore take a load in the tab as
  the tab's restore. Earlier, it would later restore the saved page over
  the agent's. goto's own load follows.
- Any other method first checks the URL the tab shows (its current history
  entry) with the observe layer's `checkAgentLoad()`.
  - If agents can't load it (the user took the tab to `about:preferences`
    or a `file:` page), the call fails with `ZEN_URL_NOT_ALLOWED`,
    `data.reason: "unloaded"`. The tab stays unloaded.
  - Otherwise the tab loads that URL through `page.goto` (`waitUntil:
    "load"`, the call's `options.timeout`): the agent's own load. It never
    carries the system principal of a load the user typed, and never loads
    a URL the user only typed. Then the call goes on.
  - If that load fails, a method that acts in the document fails with its
    error; the others go on.

**Browsers Gecko inserts (built).** The user's view of an unloaded task
tab makes Gecko insert its browser itself, whether Zen restored it so or
the user unloaded it (Unload Tab, Unload Space, which no keep-alive holds).
The new browserId is in no published set. A `TabBrowserInserted` listener
in each window's capture phase publishes the sets first (`#onTaskBrowser`),
from the first task value the session writes on, the rebuild's included,
as with `SSTabRestoring` (I4):
it runs ahead of SessionStore's own capture listener on the tab strip,
which starts the tab's restore load. So the tab's documents get the guards
from their first script, and its requests the capture, as after
`#insertUnloaded`. A `TabBrowserDiscarded` listener drops the browserId an
unload takes, so the observers of the user's own browsing don't stay on
for a browser that's gone (I4). It drops the page's document from before
the start too (below): the one that comes back loads with the guards.

**Documents from before the start (built).** The rebuild notes a page
whose top document Zen loaded before zenius started (a tab a window showed
at the quit; `#noteBeforeStart`). One whose load hasn't put its document
in yet mostly gets it after the publish, with the guards: only its top request
went out before (a held secret step's caches clear all the same). But its
content process can make the document before the publish reaches it, and
the commit reach the parent only after the rebuild looked, which a busy
parent makes likelier. So each loaded task page the rebuild saw no document
in is asked, once one is there, whether its guards came at its own
DOMWindowCreated (`guards#fromStart`, `#checkRestored`). One whose didn't,
or that doesn't answer, is a document from before the start too: it gets
its guards then, and the gate below. The agent's first call on such a page,
a hand-off of it, and a finish that would close it ask first themselves,
and wait while its document hasn't reached the parent, since the restored
one may run already with its commit on the way. They poll up to the call's
timeout (10 s if it names none). A wait that runs out fails the call with
`ZEN_TIMEOUT`, `data.reason: "restored_unseen"`, and nothing of it runs.
`page.goto`, `pages.close` and `pages.release` don't wait for a document
still to come. One that comes meanwhile was the agent's to replace, so its
check settles it, as the gate below settles one for those methods: the
agent's next call doesn't take the agent's own load for a navigation, and
Back to that document still meets the gate. An answer counts only for the
document still there. A check that finds a document guarded from its start
empties the tab's back-forward cache: an unseen restored one, replaced
between two looks by the agent's load or the page's own, could sit there,
and Back would bring it back with no guards and no gate. The test-only
`zenius.test.rebuildBeforeCommit` makes one start's rebuild look as if the
commits hadn't come, and `zenius.test.holdRestoredUntilCall` keeps them
away, from the checks and the replacing methods' skip alike: until a call
waits (1), until a wait has run out and the next call waits (2), or until
a replacing method goes on, whose check then runs before its load (3)
(tests/core/restart-shown-late.test.mjs). The agent's first call on a page
from before the start settles it
(`#beforeStartGate`). That's the dispatcher's first page gate once the tab
is loaded, and the only gate of a method that names a page but runs no
page gate (a frame's, `pages.close`).
- If the user navigated, clicked or typed in it since the start, or the
  session put text back in a field, a load would cost them that. The page
  leaves the task and stays theirs, as a kept page they touched does at a
  reply.
  - The call fails with `ZEN_PAGE_NOT_FOUND`, `data.reason: "theirs"`,
    `data.why` (`navigated`, `clicked`, `typed`) and `data.url`, its
    address at the start. Later calls hear it was released.
  - Each frame's document says what it holds, read in its own process
    through Xrays (`guards#userInput`), since the page's scripts ran there
    unguarded. That's its user activation, which only real input gives (a
    cross-origin frame's gives the top too), and any field that shows
    other than its markup makes it. A dropdown showing its first option
    with none marked, or a value attribute its type cleans up (an email's
    spaces), is no one's change; one the page's own script made counts,
    as zenius can't tell it from the user's. A document in designMode
    counts as typed: the session saves its whole body and puts it back.
  - The agent's own text from before the quit, which the session put back,
    counts as the user's too. So does a frame that doesn't answer.
  - What zenius saw counts too. The takeover listener sees each real
    input to a task page as it enters Zen, before the page has it, and the
    core keeps `clicked` or `typed` for a page whose document is from
    before the start (`noteBeforeStartInput`, typing outweighing a click).
    The page alone can miss input: one still on its way when the page
    answers, and a click Gecko keeps from a page as too soon after its load
    (`dom.input_events.security.*`). That's a race between the gate and
    the user's input, on any build: not a Zen 1.25b change. A test's click
    just before the agent's first call lost it on the Mac's 1.25b, and on
    Linux, on both builds, with the delay set long
    (tests/core/restart-shown.test.mjs).
    The gate reads zenius's record after the page answers, so input that
    came meanwhile counts.
- Otherwise it loads again first, as an unloaded page does: the I5 check
  on its URL, then `page.goto` as the agent's load. A pause holds that
  load (the user's own, from the tasks panel, or the takeover prompt their
  input opened) while the page is theirs to use, so the gate waits it out
  and looks again, at zenius's record and for another document, before it
  loads. The load is a new document in place of the history entry: the old
  one's field values don't come with it, as a reload would bring them.
  `page.goto`, `pages.close` and `pages.release` go on as they are, since
  they replace the document or give it up. If the agent's Back brings that
  document back, the gate runs again.
- `spaces.handOff` settles its front page the same way first, so the user
  works in a guarded document. `spaces.finish` first lets each touched page
  leave, touched as the gate counts it, zenius's record included, so its
  close never costs the user their input. The idle close (`closeIdleTask`:
  the auto-close and the panel's close) does the same first, waits as a
  finish does for a restored document still to come, and closes nothing
  if that wait runs out.
- At a hand back, a page whose document from before the start the user
  replaced during the hold is settled: by their navigation, or the secret
  step's blank. One that still shows that document waits for the agent's
  first call, where a touched one stays the user's.
- Left over: from Zen's restore to zenius's start, a task tab shown at the
  quit runs as an ordinary tab, its page with all the user's own tabs'
  powers. Closing that would mean holding its load until zenius starts,
  against the bootstrap's wait (I4).

So zenius's start loads no agent page itself, which keeps I4's "nothing
until an agent connects": Zen's own load of a page shown at the quit comes
before it. The goto adds a history entry, so one `goBack()` after
it returns to the same URL.

**Crashes.** Zen restores a crashed session (`resume_from_crash`, on by
default, off in the dev profiles) from its own `zen-sessions.jsonlz4`. That
file holds what its last periodic save collected, and a save drops tabs
without history entries. Firefox collects a new tab's history late: in a
dev Zen, a tab loaded 1.5 s before still had none. So a tab opened just
before a crash doesn't come back, and a task with no tab saved yet ends as
`not_restored`. The crash test flushes the tab states before its `kill -9`,
as a later save would have them.

A clean quit has one such limit too. Zen's save keeps a blank tab
(`about:blank` and no other history) only once it has a sync id
(`ZenSessionManager`'s `#shouldCollectTab`). A task whose p1 was still
blank and had opened just before the quit sometimes didn't come back in
the ownership test, which now loads a page in each p1 first.

**The Agents Space's mark (built, 2026-11-20).** zenius knows the Agents
Space it made by a mark in the Space's own object in Zen, `zenius:
"agents-space"` (`MARK_FIELD`, `AGENTS_MARK`, `hasAgentsMark()` in
`modules/spaces.sys.mjs`), never by its name.
- **Why.** `spaces.json` records the Space's removal at once, but Zen
  writes its Space list only with a session save, and creating or removing
  a Space causes none. A kill or a crash in between brought back an Agents
  Space that `spaces.json` no longer named, and `refresh()` took it for one
  of the user's. Each such run left one more empty "Agents" on a profile
  kept between runs (the Mac's `coretest-eval`), and a crash or a
  force-quit would do the same in the daily Zen.
- **It lasts.** Zen 1.24.2b keeps a field it doesn't know through all it
  does with a Space: rename, icon and container edit the object in place,
  window sync shares the objects, `getWorkspacesForSessionStore` copies
  each one whole, restore takes them back, and the Spaces sync applier
  merges into the existing object. Sync's records name their own fields, so
  the mark never leaves the device.
- **Saved.** Once every window's Space list has the Agents Space zenius
  made, or has dropped the one it removed, zenius saves the session
  (`saveSessionWhen`, `SessionSaver.run()`), and Zen writes its own file in
  that save. Zen updates each window's list a tick after a removal, or after
  the switch away from a Space the window showed, so a save at once would
  write the old list.
- **At start** (rebuild step 1), `healAgentsSpace()`:
  - marks the recorded Agents Space if it has no mark (made before the mark
    existed);
  - with no Agents Space, adopts a marked Space that holds tabs, or that a
    window shows: restored tabs go back to their tasks there;
  - removes any other marked Space that's empty and that no window shows;
  - leaves any other one, and logs it. It renames it "<name> (old)" once,
    so the user can tell it from the Agents Space, which likely has the
    same name: that one is zenius's own.
    `browser.health`'s `strayAgentsSpaces` lists it with its `position` in
    Zen's Space switcher, so `zenius doctor` warns and the user can find it
    and remove it.
- **Never by name.** A Space without the mark is never touched: a Space the
  user named Agents stays theirs. Agents Spaces an earlier zenius made and
  no longer records have no mark either, and stay as Spaces of the user's.
  `refresh()` never registers a marked Space as the user's.
- **Sync.** If the user signs in to Sync and turns on Zen's Spaces engine
  (`services.sync.engine.spaces`, off by default), the Agents Space reaches
  their other devices as a plain Space, without the mark. Keeping it out of
  Sync's records is planned after the install.
- **Tests** (`tests/core/restart-start.test.mjs`): a kill after the finish, with
  Zen's saves stubbed out: an empty marked Space goes at the start, and a
  Space the user named Agents stays; one with a tab becomes the Agents
  Space again; zenius's own save puts the Space in Zen's file and takes it
  out. `tests/core/lib.mjs`'s `close()` removes the Spaces a file's tests
  made, and saves.

**Guards (built).** `publishAgentBrowsers()` publishes two sets of
browserIds:
- `AGENT_BROWSERS_KEY`: pages of tasks whose ownership is `agent`.
- `TASK_BROWSERS_KEY`: pages of agent tasks under any ownership.

Guard actors install in every document of a task page at DOMWindowCreated,
and check the agent-driven set per call. A tab that joins the task-page set
gets `ZeniusService.installGuards(tab)` for the documents it already has.
Actors register with `addGuardActor(name)` and answer `"installGuards"`.

**The back-forward cache (built, 2026-11-20).** A document Back or Forward
restores from the bfcache comes back with a `pageshow` (persisted), not a
DOMWindowCreated, so the guards miss it: a tab that joined a task with
pages from before would bring them back unguarded (as probes of
adoptBack and userTabBack showed). So
`publishAgentBrowsers()` empties a tab's bfcache
(`sessionHistory.evictAllDocumentViewers()`, by browserId):
- when the tab joins the task-page set (adopt, a claim, a task claimed
  again after a Stop, a page's first publish), before its documents get
  their guards;
- when it leaves it (finish's kept pages, release, the Stop):
  the documents it had in the task, the agent's code and the guards
  included, don't come back into the user's session. Back loads them
  afresh, as the user's.

The page on screen stays. A browserId moves with the page's docShell
between window copies, so a window move is neither. Within a task, Back and
Forward use the bfcache as usual: those documents were guarded when they
were made. Tests: the three bfcache tests in
`tests/core/guards.test.mjs`, on pages of their own (the fixture's are
no-store, which Gecko never caches). They check the history entry's
`isInBFCache` before each eviction: a page left during its load is never
cached, and without that check a test could pass with no eviction at
all.

**The user's history (built, 2026-11-27).** Task pages write no Places
visits (`modules/history.sys.mjs`, from `publishAgentBrowsers()`), so the
user's History and address bar suggestions hold only their own visits, and
the sign-in rules' code measure can ask whether the user visited a site
before a task began.
- A page of an agent task, under any ownership, gets
  `disableglobalhistory` on its `<browser>`, on every window's copy of its
  tab, with zenius's mark (`zenius-history-off`), and its live
  BrowsingContext gets `useGlobalHistory` false. A tab that leaves the set
  (finish's kept pages, release, the Stop) loses both, and writes the
  user's history again; one claimed back joins again.
- The attribute is what holds. Gecko derives `useGlobalHistory` from it
  each time it makes a tab's frame loader, at every process switch, and
  for the BrowsingContext a cross-site or COOP load puts in place of the
  old one. A probe showed the live context's flag alone lost at the first
  load that switches process. A copy made later gets it when its browser
  goes in (`#onTaskBrowser` publishes again), and a tab unloaded since a
  restart has it before its first load.
- Zen loads a task's tab that a window showed at the quit by itself at
  the start, before the rebuild may have marked it. That load reloads the
  tab's session-history entry, and Gecko writes no visit for a
  session-history load.
- Only zenius's own attribute goes: a browser that has one already, as
  Zen's Glance previews do, gets no mark and keeps it through adopt and
  release. Nothing listens for it (I4).
- Not covered: the address bar's open-tab results list a task's open tabs
  while they're open, as for any tab. A claimed Space of the user's keeps
  writing history for its tabs the agent doesn't drive. And a redirect in
  a session-history load writes a visit for the address it left, so in
  Zen's load at a start, one Gecko gets before the rebuild marks the tab
  writes one, as does a load the page starts itself by then. A probe of
  three one-window starts on Linux found the tab marked before Gecko got
  the redirect each time, and no visit.
- Tests: `tests/core/history.test.mjs` (loads, a link, a popup, another
  site, COOP; kept, claimed back, the Stop; a user's tab adopted and
  released; a session-history load, and a redirect in one; the marks, and
  an attribute that isn't zenius's) and two in
  `tests/core/restart-tasks.test.mjs`. Each check for no visit waits for a load
  of the user's own, made after it, to show up in Places first.

**Decisions** (2026-11-20, on this design):
1. **The Agents Space goes once it's empty and no window shows it.**
   `spaces.json` keeps its name and icon, and `ensureAgentsSpace` reapplies
   them, so a rename by the user survives removals.
2. **Claiming a user's workspace works there**, after the user approved, as
   in Ego.
3. **The user closing a task's last tab ends the task**, as the panel's Stop
   does. The `TabClose` handler sees the task's last tab go and calls
   `setOwnership(rec, "user", {source: "user"})`.

**Who changes what.**
- **The core:**
  - records with `kind`, and the session value;
  - the Agents Space's lifecycle;
  - placement and flags in `addBackgroundTab` and popups;
  - `closeTab` and its deferral;
  - the restart rebuild;
  - `userPage`/`active` and `tabs.list` per task;
  - `finish` and the auto-close per task;
  - `bringToFront` recording the front tab.
- **The UI:**
  - the per-tab task tag, which kept pages and other tabs left to the user
    don't carry;
  - the panel's grouped view and its Open;
  - the "Task finished" pill, on `tabClosing`;
  - the view keeper;
  - no more `lastSelectedWorkspaceTabs` writes;
  - the needs-you badge on the Agents Space;
  - takeover per task (its lookups already go tab → task).
- **The SDK:** the Skill's wording ("each task runs in its own Zen Space").
  No API change.
- **The input layer, the observe layer, the snapshot layer:** none expected. They address
  pages by label, and `dispatch()` loads an unloaded page before their
  methods run.
- **The Mac checks:**
  - a restart on the Mac with the daily restore setting;
  - the look of the tag and the pill, light and dark;
  - two windows showing the Space.

**Tests.** Each I1 rule gets a test with a window showing the Agents Space,
measured as a probe did: the selected tab, the active Space, the
strip's `scrollTop`, and the user's tab's place on screen.
- A new task, a page and a popup while the user views the Space: none of
  the four changes.
- `finish()` with a shown tab: the tab waits, then closes on `TabSelect`;
  the Space is never empty.
- `bringToFront` changes none of the four.
- The landing tab after the user switches away and back.
- A restart with `browser.startup.page` 3 (`ZENIUS_DEV_PREFS`): the tasks,
  labels and origins come back, unloaded. A page call loads its page as the
  agent's own load, with the guards (built).
- A crash: `kill -9` of a dev Zen with tasks open, with `resume_from_crash`
  on. They come back the same way (built).
- A task whose tabs didn't come back: the agent's next call fails at once
  with `ZEN_TASK_SPACE_NOT_FOUND` (built).
- A restored task tab the user had taken to a browser page (`about:robots`
  in the test) stays unloaded, and a page call on it is refused (built).
- A window on the Agents Space at the quit, with
  `continue-where-left-off`: its agent page loads at start and has its
  guards at the first call; a closing tab it shows waits (built).
- A start that restores no tabs ends every task, and the empty Agents
  Space goes (built).
- The user closing a task's last tab ends the task.
- The Agents Space's name and icon survive its removal and re-creation.
- The auto-close per task, with a shown tab.

## Closed groups

The rule: a document where
the agent's code can run never shares a browsing context group with a
window outside its task, during the task or after it. Gecko groups a window
with every window it opened with an opener, and code in one reaches the
others through `opener`, named lookups and message sources.

`modules/pages.sys.mjs`:
- `pages.outsideTask(space, tab)`: how many top-level windows in the tab's
  group (`group.getToplevels()`) aren't pages of the task. A top counts by
  its `browserId`, so a page's own documents in the back-forward cache
  (which Gecko keeps in their old group, with `isInBFCache`) are its own. A
  top with no embedder and nothing in the cache is a window still opening:
  it's in a tab before code could use it, so it doesn't count.
- `pages.codeRefusal(space, page)`: `{reason: "group", windows}` or null.
  Once a check finds a window outside the task, the page never runs the
  agent's code again while it's in the task (the mark is per page record,
  in memory: a restart gives every tab a group of its own). `register()`
  checks when a tab joins a task (`pages.new`, `pages.adopt`, popups).
  Every method that runs the agent's code checks before each call:
  the observe layer's `page.evaluate`, `page.waitForFunction` and `page.goto`
  to `data:` or `blob:`, and the input layer's paste with `html`. They raise
  the observe layer's `ZEN_AGENT_CODE_REFUSED`. No URL of the user's window goes
  in the reply. While the tab's document isn't in a web content process,
  there's no answer (null) and nothing is kept: an add-on's page
  (`about:compat`, any `moz-extension:` page) shares its group with the
  add-on's background page, which is no window of the user's. zenius runs no
  agent code in such a document, and a load from it to the web gets a
  group of its own.
- `pages.groupMates(space, page)`: the task's other pages in the page's
  group. `pages.release` refuses a page that has any
  (`ZEN_PAGE_GROUP_SHARED`), unless `group: true` releases them all.

Openings during a task (item 2): `popupRoute` (the `gBrowser.addTab`
wrapper, `modules/guards.sys.mjs`) makes an open with an opener
(`openWindowInfo` with `forceNoOpener` false: `window.open`, a named
target, a `rel=opener` link, a feature popup) from a page of a live task
(`spaces.isAgentTask`) a page of that task, whoever opened it: the agent,
the site's code, or the user during a hold. During a hold it opens where
and as Zen opens any popup (the user clicked), then joins the task. An
open with no opener has a group of its own and is routed as before: the
agent's while the agent drives, else a tab of user origin.

After the task (item 3): the same wrapper module replaces each browser
window's `browserDOMWindow.createContentWindowInFrame` (an own property
on its `wrappedJSObject`). `service.openRefusal(params)` refuses an open
with an opener when the opener isn't a page of a live task and its group
holds a document with the agent's code (the observe layer's
`agentCodeDocument` over `getToplevels()`; the UI's kept mark counts,
and goes by site). The wrapper then throws `NS_ERROR_ABORT`: the page's
`window.open` returns null, as for a blocked popup, and nothing opens.
Returning null instead would make Gecko open a new window. Nothing opens
in its place: the hook gets the same `params` for a form's POST as for a
GET, and a POST never becomes a GET. While `AGENT_CODE_DOCS_KEY` is empty
the check returns at once, without loading `agentcode.sys.mjs` (I4).

Popup windows (items 2 and 3 for windows, found on the Mac). A
feature popup (`window.open` with a size or position) opens as a window
under Firefox's default `browser.link.open_newwindow.restriction` (2), on
the Mac and on Linux alike, and a window never reaches the tab hooks above.
Two layers:
- The content side's `window.open` (`content/guards.sys.mjs`) drops size
  and position features, so the popup becomes a tab and meets the hooks
  above. It does so in a task's page, the user's hold included, and after
  the task in a document with the agent's code (`isAgentCodeDocument`).
- A window that opens anyway (`document.open(url, name, features)` is
  `window.open` without that wrapper) meets zenius's window creator.
  `setPopupWindowGuard` (`modules/guards.sys.mjs`) wraps the app's
  `nsIWindowCreator` (`Services.ww.setWindowCreator`, delegating to
  `Services.startup`'s) while a task is live or a document is marked.
  `service.updatePopupWindowGuard()` decides, at `publishAgentBrowsers`
  and from the observe layer's `syncHooks` as the marks change. Otherwise the
  app's creator is untouched (I4). `createChromeWindow` gets the open's
  `openWindowInfo`, but not its URL.
  - Item 3: `openRefusal({openWindowInfo})`, then
    `noteOpenRefused({browser, url: "", reopened: false})` and
    `NS_ERROR_ABORT`. The page's `window.open` (or `document.open`) gets
    null, and no window exists. Don't close a popup window in its first
    moments instead: in Gecko 160 the opener's `window.open` then never
    returns.
  - Item 2: the window is made. At its `browser-delayed-startup-finished`,
    `service.joinPopupWindow` moves its tab into the opener page's window
    with `gBrowser.adoptTab`, then labels it as `adoptPopup` does (tag,
    label, `popup` event), and the popup window closes. `adoptTab` keeps
    the browsing context, so the page's handle and `opener` still work.
    During a hold the tab comes to the front, as Zen shows a `window.open`
    it turned into a tab, unless `browser.tabs.loadDivertedInBackground`
    is set.
  - `nsIWindowWatcher` has no getter for the creator, so turning the guard
    off restores `Services.startup`'s. Nothing else in Zen sets one.

`modules/windows.sys.mjs`: `onOpenRefused(fn)` (returns a remover) and
`noteOpenRefused({browser, url, reopened})`. Item 3 calls the second for
each open it refuses, with `reopened: false`; the UI's pill listens and
says the page can't open windows until it reloads, with Reload.

Kept pages' refusals, for the UI. A page whose top document holds the
agent's code keeps the task's refusals after the task, and the UI's
handler is how
one there, right after the user's own click or key, reloads the page
quietly (`cleanLoad`); it also feeds the card of a page the agent made.
`onKeptRefused(fn)` (returns a remover) and `noteKeptRefused({browser,
kind, api, asked})`, in `modules/windows.sys.mjs`. After its task, a tab
whose top document holds the agent's code keeps the task's refusals
(`content/refusals.sys.mjs`). The service's `onContentEvent` drops
`observe.refused` from a page no live task holds, except that it passes
one from a web-content document whose tab's top document is marked
(`agentCodeDocument`) to `noteKeptRefused`. Since the event comes from the
page's own process, only a kind in `KEPT_REFUSAL_KINDS` passes, and `api`
and `asked` (the observe layer's) are cut to `KEPT_TEXT_MAX` (80) characters.
The UI checks that the user's own input came just before.

## The hand-off

The rule, on evidence since 2026-11-21, against page code capturing what
the user types after a takeover, in this order: nothing the agent's code left can reach what the
user types in the page they hold (H); H keeps its opener when it can; only
a document the agent's code left something in loads afresh, never one
that is only reachable from such a document (the rubric's rule 3). That's
the observe layer's evidence flag ("The evidence flag",
`observe/evidence.sys.mjs`) with reason `hooked`, what the agent's code
left that outlives the discard of its world, read by `evidenceOf` and
`needsCleanCopy` in `modules/handoff.sys.mjs`. A page the agent made
(`made`, a data: or blob: page it opened) comes back the same from a
reload, so it is refused to the agent or held as it is. `cleanable` is
either reason, the evidence of the agent's code that the hold's COOP, its
channel mute, its refusal of new windows and the refusal events key on.
Filling, clicking, reading and plain text are no evidence. A `listed` or
`flagged` page gets the UI's warning, never a reload or a clean copy: the
danger is the page itself, which a reload brings back. The observe layer keeps everything else away while H is held (`holdPage`
in `observe/hold.sys.mjs`). The core picks the remedy and does the loads
(`modules/handoff.sys.mjs`).

Entry points (`modules/service.sys.mjs`):
- `holdForUser(rec, browser, {source, reason})` holds H, makes it safe,
  then calls `setOwnership(rec, "agentDelegatedToUser", {reason, source,
  reloaded, carried})`. Its `spaceChanged` carries `reloaded` ("reload" or
  "get") only when H itself loaded afresh, and `carried: true` when a field
  came back filled. `spaces.handOff` calls it for the task's front page
  (`pages.userTab`) and refuses a page the agent made
  (`ZEN_HANDOFF_REFUSED`, `agentPage`). The UI's `userTakeOver(rec,
  browser)` holds that page as it is. On a page of a task that is already
  held, it holds and loads that page too, without a `spaceChanged`: its
  result says what happened. Its `evidence` maps each reloaded page's
  label to the evidence it had before its load ({reason: detail}), for
  the UI's notice.
- Held steps: every hold, the agent's hand-off and the user's Take over,
  gives H's tab the session value `zenius-held` (`HELD_TAB_KEY`), JSON
  `{task, sites, overflow?}`, on every copy, before H's quiet load, so the
  load's first request is noted (`holdForUser`). The popups in its hold get
  it once the hold begins, a popup that joins later from its opener
  (`adoptPopup`), and a tab opened from one with no opener
  (`noteOpenedTab`), each with the sites the step's tabs keep already
  (`#joinStep`), so every tab of the step keeps every site. The network
  capture follows them (`heldStepTabOf`), and each request's site,
  top-level or not, goes into every held value of the task
  (`noteSecretRequest`), up to 64. Past that, `overflow`, on every held
  tab of the task once one has it, and on a tab that joins later. They go at
  every end of the hold (`#onSpaceEvent`), with a tab's task value, and at
  the restart rebuild when their task isn't held. The sites never leave the
  runtime: no result, event or note names them.
- Secret steps: `spaces.handOff {secret: true}` marks H's tab
  (`noteSecretStep`), and the popups already in its hold: the session
  value `zenius-secret` (`SECRET_TAB_KEY`), JSON `{task, sites, by,
  overflow?}`, on every copy. `by` is `"agent"` (a mark without it, as
  0.1.8 saved them, is the agent's too) or `"user"`. Past 64 sites a mark
  says `overflow`, as held values do: the HTTP cache is held off from the
  mark on, but images still enter the image cache. A mark made during
  the step, the agent's `secret` after the user's Take over or the user's
  own, marks every tab with the step's held value as well, takes their
  `sites` and `overflow`, and clears those sites' caches at once
  (`#clearAtMark`; every site's with `overflow`), for the time until the
  hand back. The agent's mark as the hold begins clears them too: H's quiet
  load came before the cache was held off. Zen's session keeps it through a quit, a crash, an update's restart
  and window moves (`carryOver` takes it to the moved tab, `markCopies` to
  a new window's copy). The network capture follows a marked tab while
  its task waits for the user (`secretTabOf`). Each request then gets
  `INHIBIT_CACHING`, so nothing the step's tabs request enters the HTTP
  cache, where another task's page could read it. Its site goes into the
  `sites` of every marked tab of the task (`noteSecretRequest`), so a popup
  that closes itself leaves its sites behind. A popup that joins the hold later
  takes it from its marked opener (`adoptPopup`), and so does a tab opened
  from a marked one with no opener (`noteOpenedTab`), which never joins the
  hold, each with its opener's `by` and the sites the step's marks keep.
  A mark that goes with no blank clears its sites' caches as the blank
  would, its tab's history's included (`#clearUnblanked`): its tab's close
  before the hand back, the task's end (Stop), and the backstop as the
  agent gets the task (`#dropUnblanked`). It's fire and forget; the hand
  back's blank and the agent's own way back wait for one still running.
  `spaceChanged` says `secret: true,
  secretBy: "agent"` as the hold begins, and `{secret, secretBy}` at each
  later change (`spaces.secretStepChanged`), a marked tab's close among
  them, for the UI's cards, which read
  `secretStepOf(rec)` (`{secret, secretBy}`, from the marks, synchronous)
  at each draw. `spaces.list` gives a marked tab's title as `""`.
- The user's own mark: `markSecretByUser(rec, on)`, in process only, from
  the UI's toggles; no RPC method, parameter, SDK call or content message
  reaches it. It checks the task itself: held after the agent's hand-off
  or the user's Take over (`heldBy` `agent` or `user`), not ended. On
  marks the step as the agent's `secret` does, with `by: "user"`, before it
  returns; off takes back the user's marks only. It returns `{ok, why?,
  secret, secretBy}`, `ok` when the step is now as asked.
- A marked step waits for the user's Resume agent: `spaces.takeOver` and
  `spaces.claim` refuse it (`ZEN_TASK_SPACE_USER_IN_CONTROL`,
  `data.secret`), at their start, after a running blank of the user's
  Resume (`blanking(rec)`), and again right before the flip, with no await
  between that check and `setOwnership`. Between them their
  `beforeHandBack` runs through `agentHandBack(rec)`, during which
  `blankSecretSteps` skips, so a mark the user makes meanwhile refuses the
  call and the page stays theirs. So only the user's Resume blanks, through
  the UI's `beforeHandBack`, which calls `blankSecretSteps(rec)` first (the
  core's glue). Hand backs of one task share one run. It waits for a
  mark's clear, and takes the task's marked tabs round by round, until a
  look finds none: a mark made during a round gets one of its own. A
  backstop as a held task goes to the agent (`spaces.beforeAgentControl`,
  `#dropUnblanked`, in `setOwnership`'s synchronous step): a tab still
  marked leaves the task as one that won't blank does. The blank takes the
  task's own marked tabs; one the user took out of
  the task stays as it is. A tab Zen restored unloaded gets its browser
  first (`#insertUnloaded`), so a load in it is its restore and its saved
  page never loads. Then every tab's browserId, from the copy that holds
  its docShell, in one step. For each:
  - `blankTab` clears the page's user activation first
    (`forms#clearActivation`), so no beforeunload handler, the site's or
    one the agent's code left, holds the load with a leave prompt. A tab
    with only its initial document has none to clear, and Gecko loads the
    blank in that document's place: the blank's history entry tells.
  - It loads `about:blank`, waits until that entry is the history's last,
    and purges the rest, so neither back nor the back-forward cache brings
    the secret back. A blank that comes after the wait still purges.
  - A tab that won't blank leaves the task for good (`pages.leaveTask`,
    with `pageClosed`), leaving a blank tab of the agent's if it was the
    task's last, then closes as a tab of the user's would. One that won't
    close stays theirs.

  Then the network and image caches of the step's sites go
  (`Services.clearData`, per site, or every site's when a mark says
  `overflow`), the marks' and those of each tab's history, read before the
  blank: a fetch with `cache: "force-cache"`
  can't get the step's page back from them. Cookies stay. Then the
  blanks' history is collected (`TabStateFlusher.flush`), and each blank's
  state loses its `formdata` and `scroll`: a blank has neither, and the
  collecting can bring back the step page's (its URL with the query, and
  what the user typed in plain fields), since the blank moved the tab to
  another content process, whose word that they're gone can come later.
  Then each blank tab's other copies take its state (`#copyBlankState`): every copy keeps
  its own session key, so one that was live during the step still holds
  its page, and Zen's file keeps a copy that isn't blank over one that is.
  Then their marks go, and the session saves (`SessionSaver.run`, not during a quit)
  before the agent has control: a crash right after can't bring a step's
  page back from the file. The hand back's notes say `blanked` for the
  tabs that blanked. The task's end clears its tabs' marks, and so does
  any removal of a tab's task value (leaving the task, the user's own
  tab). The restart rebuild clears a mark whose task isn't held, and a
  marked tab whose task is the agent's again leaves it as the user's,
  unloaded: that hand back's save never came.
  With the UI's quiet loads off (a test switch), Resume doesn't run
  `beforeHandBack`, so nothing is blanked there.
- `cleanLoad(browser)`: the quiet load alone, for the UI's Resume. It
  resolves with `doc`, the innerWindowId of the document it made, among
  the rest.
- Landing (2), the clean loads under the isolated world, on evidence:
  - `evidenceOf(target)`, the page's evidence over its top document and
    frames (unreadable, it counts as hooked), and the observe layer's
    `urlBefore(target)` (an error counts as no URL), read through the
    service. `needsCleanCopy(target)`: hooked, and not made, since a page
    the agent made comes back the same from a reload (the input layer's guard
    drops the typing there instead).
  - `cleanOnDemand(browser)`: the input layer's typing guard calls it at the
    user's first press or key in a hooked page. Such a page loads afresh
    as H's quiet load does, staying on its site, its form carried over and
    the focus on the field the user went for (content
    `forms.noteUserTarget(field)`, which the input layer calls first). It
    resolves `{how: null}` when the page needs no clean copy, rejects when
    no new document came, and puts the page in the task's hand back notes.
    Its result's `evidence` is the page's as the press came, before any
    load, for the UI's notice.
  - It also rejects, before any replay, when the new document came in with
    evidence of the agent's code. That happens when the agent's code, in
    another window of its group (a popup on its site, or the page that
    opened it), leaves something in the copy as it comes in. The tab's
    typing stays held on that copy (the input layer's `dropUserTyping` release
    with `{failed: true, holdNow: true}`), until the page loads again. In
    probes of Take over, the replay set off the next clean copy there
    without end, when a document beside a hooked one came in marked. The error has `stillEvident` and the copy's
    `evidence`.
  - At most 5 clean copies on demand per tab in 60 s (`CLEAN_COPY_CAP`;
    tests set `service.cleanCopyCap`). Past that it rejects before loading,
    and the typing stays held.
  - The keys the user types while that load runs go into the clean copy
    (the input layer's replay): `forms#record` says whether its
    `focused` is the noteUserTarget field (`userTarget`), and when
    `forms#fill` puts the focus back on that field, `forms.userFieldBack(doc)`
    names it. The input layer's guard types the replay only into that field.
  - The task's end (`endTaskCode(rec, closing)`), once per end. finish()
    calls it before endTask, while the tabs are still the task's (endTask's
    publish drops them from `zenius:taskSpaces`, where a `{task}` discard
    looks). Stop and a task's last tab closing reach it through the
    ownership event. Every discard goes out at once: the `{task}` one, and
    `discard(browser)` for the group of each of the task's tabs, kept pages
    included. Then each tab that stays open and needs a clean copy loads
    afresh the same way, each on its own (`reloadHookedAfterTask`, which
    answers with those whose load went through). One whose load brings no
    new document keeps its evidence.
    - **`pagesReloaded`**, an in-process event (`service.emitLocal`), for
      the agent sidebar's note in the task's chat: `{space, pages: [{page,
      url}]}` once those loads settle, only when one went through. `page`
      is the task's label for it (null if it had none), `url` its address
      after the load. Never to a connection: a client subscribed with no
      space would read other tasks' addresses.
    - The ownership event stops keeping the task's pages alive in the same
      turn, so a kept page that isn't shown is a background tab before its
      discard answers, and Gecko lowers a process whose tabs are all
      background at once. So each page that stays has its content process
      held up from before its discard until its clean load ends, or until
      the discard for one with nothing to load (`holdPriority` in
      `modules/guards.sys.mjs`). The hold is `nsIRemoteTab.priorityHint`,
      the tab switcher's knob for a tab it is about to show: it raises only
      the process, and the page stays a background tab to its own code.
    - The record there gets `TASK_END_RECORD_TIMEOUT_MS` (10 s), since
      nothing waits on it; a hand-off's gets 3 s.
  - One clean load runs per page at a time: the user's press during the
    task's-end reload (`cleanOnDemand`) shares it.
  - `onOpenRefused` and `onKeptRefused` events carry `evident: true` and
    the page's `evidence` ({reason: detail}) when it has evidence of the
    agent's code (`cleanable`: hooked or made), and leave both out
    otherwise: the UI then reads the page.
  - During a hold, a load of H gets COOP when a window it would join,
    outside the hold, shows the load's site and has evidence of the
    agent's code (`cleanable`): H is never reachable from what the agent's
    code left. `openerCut` is noted when H had an opener.
- `noteReloaded(rec, browsers)` and the hand back's notes:
  `spaces.takeOver` and `spaces.waitForControl` report `reloaded` (labels)
  and `openerCut` once (`spaces.takeHandBackNotes`). A hold's start clears
  them.
- `beforeHandBack(rec)`: the UI replaces it. `spaces.takeOver` and
  `spaces.claim` of a held task await it after `checkUserQuiet`, so the
  agent's own call does what the user's Resume does first.
- Every end of a hold (an ownership change away from
  `agentDelegatedToUser`: Resume, the agent's takeOver, Stop, finish)
  releases the task's held pages (`releaseHolds`).
- `discardAgentCode(target)`: the observe layer's `discard`, the agent's
  sandboxes and the workers they started, in every process. `holdFor` calls it with `{task}` at every hand-off and Take
  over, and `#onSpaceEvent` at the task's end (its ownership becomes
  `user`: Stop, finish, its last tab closed), before `publishAgentBrowsers`
  takes the task's pages out of the list the observe layer reads.

The remedy (`holdFor`):
- A page the agent made (H's top document is `made`) is refused to the
  agent before anything is discarded, so the agent keeps its code; the
  user's Take over holds it as it is.
- Then the discard, before any load: what the agent's code left running
  can't act on H or on the loads. A process that hasn't finished in 10 s
  refuses the hand-off (`discardFailed`) and releases the hold. H's
  channels and shared-worker ports are muted with it only when a task
  page, or a window of H's group, outside its hold, shows one of H's sites
  and has evidence of the agent's code (`channelsReach`).
- The windows that could reach H (`markedReaching`): those of H's group,
  outside its hold, that show a site one of H's documents shows, top or
  frame on either side, and need a clean copy themselves. A window that is
  only reachable from a hooked one isn't hooked (the rubric's rule 3).
- Each of them loads afresh in place, one at a time, then H, if it needs
  a clean copy (`cleanLoad`, H's with `sameSite`). Before each window's
  load, the observe layer's `holdReload(window, H)` makes its new documents the
  hold's. Nothing marks a document for being beside a hooked one, so each
  copy comes in clean: H keeps its group and opener, and each history
  keeps its length.
- H never moves into a group of its own at the hand-off. The group switch
  that did (`zenius.handoff.groupSwitch`) is gone, and a profile's leftover
  pref does nothing.
- Then the check again: anything left loads afresh once more, and if even
  that leaves something, the hold is released and the hand-off refused
  (`reachable`). A load that brings no new document in 15 s is
  `reloadFailed`, with the pages already loaded afresh in
  `data.reloaded`.
- `zenius.handoff.quietReload` (default true) turns these loads off, and H
  is held as it is. Only tests of the hold's other layers set it, to keep
  code planted before a hand-off. zenius never writes it outside tests,
  and the SDK's doctor warns when a profile has it off.

The quiet load (`cleanLoad`):
- It goes to the observe layer's `urlBefore` when that isn't null: the URL the
  top document had before the agent's code last changed it in place
  (pushState, replaceState, a hash), chained over the agent's consecutive
  changes, while the page still shows the URL the agent's code set, and
  only on the page's own origin (http, https), which those calls can't
  leave. The site's own routing stays the target. Else the current URL:
- The URL again as a new GET entry in place of the current one
  (`LOAD_FLAGS_REPLACE_HISTORY`, system principal). Measured on Gecko 160: a
  plain reload restores form state, hidden inputs included, where the
  agent may have planted a payee or a redirect. A cache-bypassing reload or
  a new entry restores nothing; the new entry keeps subresources cached. A
  POST result (`nsISHEntry.postData`) loads its URL by GET, without a
  fragment, so nothing is resubmitted. A GET entry with a fragment uses
  the cache-bypassing reload, since the same URL with a fragment would only
  scroll.
- The page the user is about to hold stays on its site (eTLD+1, no
  scheme; `cleanLoad`'s `sameSite`). The site's own router can put its
  open redirect in the URL (pushState takes any same-origin URL;
  the snapshot layer's siteRouterRedirect), so a redirect response
  (`http-on-examine-response`) that leaves the site is cancelled before
  anything of the other site loads, and so is the page's own script
  sending it to another site as it loads (siteRouterJsRedirect): until
  300 ms after the fill, every document request of the tab to another site
  is cancelled before it's sent (`http-on-modify-request`). After such a
  stop the load goes once more, to the URL that brought the document: its
  channel's, after redirects (`docShell.currentDocumentChannel`, which
  `content/forms.sys.mjs`'s record returns as `loadedFrom`), which the
  site's pushState and replaceState don't change. Only on the shown URL's
  origin, without its fragment, and stopped off the site the same way; the
  fields come back from the first record. With no such URL (none, another
  origin, or the URL just stopped), or when that load is stopped too, the
  load fails (`reloadFailed`), and the old document stays unless the first
  load brought one. A fresh document that ends on
  another site anyway (a service worker's redirect, say) fails it at once.
  Later loads of the held page that its own code starts may cross sites,
  as sign-ins need;
  the UI's hold card names H's current site. The windows loaded afresh
  because they could reach H may leave the site.
- Fields come back only into a document of the recorded one's origin.
- `content/forms.sys.mjs` records the top document's visible, ordinary
  fields that differ from the page's own values, and the focused field's
  key, and clears the page's user activation (Gecko 160 puts up a
  beforeunload handler's prompt only on an activated page, and one call
  clears the frames' too; measured: the load came in 30 ms where a plain
  one waited on the prompt, and `permitUnload("unload")` first didn't
  help, since the load fires beforeunload again). It fills them back once
  the new document has loaded, and puts the
  focus back. A field is keyed by its form's index, its name or id, its
  type (and value, for a checkbox or radio), and its rank among fields with
  that key. Never carried: secrets (the input layer's `secretFields`: passwords,
  card fields), one-time codes, hidden, invisible, disabled or read-only
  fields. A field the user already changed keeps their text. Text goes in
  with `setUserInput`, as form autofill does. Each write carries the input
  layer's mark (`dispatchIn`), so the typing sense never takes it for the
  user's input.
- The input layer's `dropUserTyping(browser)` (`input/typing.sys.mjs`), when it
  exists, drops the user's typing until the form is back, and stays on
  after a failed load.
- The hold's COOP is `same-origin-allow-popups` on that one response
  (`http-on-examine-response` and its cached and merged variants), unless
  the site sends its own non-`unsafe-none` value. Gecko then replaces the
  tab's browsing context. Gecko 160 ignores `noopener-allow-popups`.

During the hold:
- `pages.codeRefusal` answers `{reason: "hold"}` for every page in a group
  with a held page (the observe layer's `HELD_PAGES_KEY`), not kept: it ends with
  the hold.
- A page of the task with evidence of the agent's code (hooked or made)
  opens no window, with an opener or without: `service.openRefusal`, on
  both the tab and the window path. `onOpenRefused` hears it with `hold:
  true`. H and the popups that joined its hold open as usual, and so does
  a page where the agent's code only ran: the hand-off discarded it.

I4: `modules/handoff.sys.mjs` loads with the first hold. Its response
observers are on only while a page is held or a quiet load runs.

Residuals:
- A page that opened H can still `close()` it: the user loses the page,
  but nothing leaks.
- A leave prompt stops a quiet load only where Gecko prompts without a
  user activation (`dom.require_user_interaction_for_beforeunload` false,
  not the default): the hand-off is then refused (`reloadFailed`), never
  handed with the old document there.
- Fields in frames, and forms a script builds after load, aren't carried.
- The agent's hooked windows that share a site with H load afresh, losing
  their state. A load during the hold that brings H onto a site where a
  window of its group ran the agent's code (a sign-in's callback to the
  agent's site) leaves H in that group unless that window has evidence of
  the agent's code: the discard ended the agent's code there, and what's
  left is the site's own.
- What evidence can't see stays: what the agent's code filled in, a
  hidden input's value too, stays in a page handed off as it is (the
  Cloudflare case).
- Page code the agent left in a hooked window may already have scripted a
  window of its site that the agent's code never wrote into; that window
  isn't loaded afresh (the rubric's rule 3).

## Spaces and tabs without preemption

- Agent tabs come from `addBackgroundTab()` in `modules/windows.sys.mjs`.
  Don't call `gBrowser.addTab({zenWorkspaceId})`: Zen marks such a tab
  `change-workspace` and switches the window to its workspace. A container
  used by exactly one workspace triggers the same switch, so the helper
  bypasses Zen's container logic for that one call and then moves the tab
  with `gZenWorkspaces.moveTabToWorkspace()`.
- `gBrowser.tabs` lists only the active workspace's tabs in Zen. Use
  `allTabs()` from `modules/windows.sys.mjs` (it reads
  `gZenWorkspaces.allStoredTabs`).
- Agent tabs are kept alive (`keepAlive()` in `modules/guards.sys.mjs`):
  `docShellIsActive = true` and `undiscardable`, so a hidden agent tab runs
  rAF at the display rate, fires timers on time, renders, reports
  `document.hidden === false`, and is never unloaded for low memory. The tab
  switcher deactivates a tab it switched away from; the guards re-activate it,
  and `ctx.resolvePage()` re-checks before every page method. An active
  browsing context also keeps the tab's content process, and its frames'
  processes, at a shown tab's priority: Gecko raises a process for one, or
  for `nsIRemoteTab.priorityHint`.
- Popups from a page the agent drives (`target=_blank`, `window.open()`, and
  `window.open()` with size features, which a content guard turns into a tab
  instead of a window) open in the background in the same space under the
  next label, with `page.opener` set. `framefocusrequested` from such a page
  is swallowed so `window.focus()` can't select it.
- Popup hook for receipts: `const w = ctx.watchPopups(space.id, page.label);
  … perform the action … const popups = w.stop();` gives `[{label,
  targetId}]` (`w.labels` lists the labels). The service also emits
  `popup` events `{space, page, tab, opener}`. Popups get labels whatever
  the page budget, as in Ego.

## Waiting for a load in the parent

Listen on `browser.addProgressListener(l, NOTIFY_STATE_NETWORK |
NOTIFY_LOCATION)` (it follows the tab across process switches), and:

- Resolve on a top-level `STATE_STOP` with `STATE_IS_NETWORK` whose
  `request.QueryInterface(Ci.nsIChannel).originalURI.spec` equals the URL you
  loaded (`Services.io.newURI(url).spec`; it survives redirects). Don't
  require a `STATE_START` first: a new tab's initial about:blank load overlaps
  its first navigation, and that navigation's START is sometimes never
  reported, while its STOP is.
- Ignore other STOPs; the initial about:blank's STOP can arrive after your
  load started.
- A document that the back/forward cache restores keeps the request of its
  first load. After a `replaceState` or `pushState`, that request's
  `originalURI` is no longer the history entry's URL, which the restore's
  START reports, which commits, and which its STOP doesn't name. Take a
  commit (`onLocationChange`) of the URL you wait for as that navigation's,
  whatever its request.
- A failed load (refused, DNS, TLS, blocked port) may report no STOP at all,
  only `onLocationChange` with `LOCATION_CHANGE_ERROR_PAGE`; the error code is
  the `e=` parameter of `browser.documentURI` (for example `deniedPortAccess`).
- `request.name` throws on these requests (`RemoteWebProgressRequest`).
- Keep a strong reference to the listener while you wait: web progress holds
  it weakly.

The observe layer's `observe/navtracker.sys.mjs` follows this rule.

## UI hooks

**The agent sidebar's start.** `agent-sidebar.uc.js` reports each window's
start to `ui.sidebarStatus` (`docs/PROTOCOL.md`) as a property of the
window, set at the end of it:

```js
window.zeniusSidebarStart = Object.freeze({ error }); // the start's exception message, or null
```

A property, not a call into zenius: the sidebar's start loads no zenius
module, which I4 counts. `ui/sidebarstatus.sys.mjs` reads it, loading with
the method modules at the first connection.

**The agent cursor.** Pointer actions show the agent's cursor before they
dispatch:

```js
import { moveCursor } from "chrome://userscripts/content/zenius/ui/cursor.sys.mjs";

const { tab, space } = ctx.resolvePage(params);
await moveCursor(tab, { x, y }, { label: options.label, kind: "click" });
// The user may have clicked during the flight: pass the gate again.
deadline += await ctx.gate();
// …then dispatch the click in content.
```

- `x`, `y`: viewport CSS px of the tab's top document, the page's `clientX`
  and `clientY`. For a target in an iframe, add the frame offsets.
- `label`: the action's `options.label`. Omit it to keep the current label;
  `""` clears it.
- `kind`: `move`, `hover`, `click`, `dblclick`, `down`, `up`, `drag`, `drop`,
  `wheel`, `type`, `focus` or `select`. Clicks get a ripple.
- Result: `{visible, animated, ms}`.
  - When nobody can see the tab (another tab or Space, minimized window), it
    records the point and resolves at once, in about 6 µs.
  - When someone can see it, it resolves when the move animation ends:
    120–380 ms, depending on distance.
  - When the user prefers reduced motion (the OS setting, or the pref
    `ui.prefersReducedMotion`), the cursor jumps, and the call resolves at
    once.
- It never rejects for display problems, and never waits for control. While
  the user controls the Space it draws nothing.
- Call it once per action. For `mouse.move` with `steps`, call it once with
  the end point.
- It also remembers the tab as the page Zen shows when the user opens the
  Space (`notePage()` in `ui/pages.sys.mjs`). Call `notePage(tab)` yourself
  after actions without a cursor, such as `goto`, so the user lands on the
  agent's page instead of an empty tab.
- A page's cursor goes once the agent's call names another page of the same
  task, a read too, since the agent works there now. The core's call context
  tells the UI of each agent call's page as it resolves it (`ctx.resolvePage`
  calls `notePageCall(tab, method)` in `ui/pages.sys.mjs`, except for `dev.*`
  methods). The cursor is forgotten, not hidden, so a hold's end doesn't
  bring it back; the agent's next action on that page draws it again.
  Closing a page (`pages.close`) takes no cursor away, and a page whose
  action is still under way (the input layer's steps, `onStep`) keeps its cursor
  until a later call.
- It hides while Take over's prompt is open on its page, and comes back with
  its label when the agent goes on (Resume agent, or the countdown after
  clicks only). A call waits before it starts while the prompt is open, but
  an action already under way may move meanwhile: that move draws nothing
  then, and the cursor comes back at its point.
- A hold hides, and a task's end forgets, the cursor on every tab the task
  drew one on, not only on its pages: finish releases a kept page from the
  task before it says the user has the task, and that tab keeps no cursor
  either. The UI records each draw's task through its cursor policy and
  finds the tabs with `cursorTabs()` (`ui/cursor.sys.mjs`).
- Then pass the control gate (`await ctx.gate()`, see "Held calls" below)
  before dispatching. The user watching may have clicked during the
  120–380 ms flight and opened the takeover prompt. Add the ms it returns to
  your deadline.

**Takeover.** `ui/takeover.sys.mjs` with the controller in
`ui/index.sys.mjs`, started when `methods/ui.sys.mjs` loads.

- **What counts.**
  - Real input in a managed page of a Space whose ownership is `agent`: a
    mouse button, a touch, a key that types or edits, or a drop.
  - Not counted: moves, wheel scrolling, browser shortcuts, Escape, F-keys.
  - It's detected by window capture listeners in the parent. Input that the
    actors synthesize in content never reaches them.
- **On the first input.**
  - The Space's `paused` flag is set synchronously, before the page sees the
    event.
  - The agent's page shows the pill "Agent paused · it resumes in 10 s"
    (after typing: "You're taking over · in 10 s", with Take over now),
    counting down, with [Take over] [Resume agent].
- **Take over** goes through the core's `service.userTakeOver(rec,
  browser)`, which holds the page, checks it, and loads it afresh first
  when the agent's code could see what the user types there, with the form
  and focus carried over. The agent stays paused meanwhile. Then ownership
  is `agentDelegatedToUser` (source `user`), the waiting action fails with
  `ZEN_TASK_SPACE_USER_IN_CONTROL`, and the
  agent's cursor hides, keeping its point and label. The page shows
  "You're in control · the agent waits until you resume it · <site>" with
  [Resume agent] (the site: see "The site" under handOff), or, on a task
  no Work chat drives, "the agent can't act", with the line on what comes
  after Resume agent (below). A page the agent made is held as it is.
  When the core loaded the page afresh (`userTakeOver`'s result `how`,
  "reload" or "get"), it says so too: `zenius-reloaded`, below.
- **A Take over that couldn't begin** (the core refused the hold:
  `ZEN_HANDOFF_REFUSED` with `data.reason`, or `ZEN_PAGE_NOT_FOUND`): the
  task stays the agent's, paused until the user picks, and the page shows
  `zenius-takeover-refused`, "Can't take over this page", with the reason
  in a line (`takeOverRefusal(error)`, `takeOverRefusedCard(refusal,
  actions)`):
  - `discardFailed`: "The agent's scripts in this task didn't stop in
    time."
  - `reloadFailed`: "The page didn't load afresh in time." If loading it
    afresh would leave its site (`data.offSite`, the other site's URL), the
    line is "Loading it afresh would take you to another site.", and
    there's no Try again: it would fail the same way.
  - `reachable`: "Another of the task's tabs on this site can still reach
    it.", and behind the '?': close those tabs, then try again.
  - No document to hold: "The page has nothing to take over yet."
  - Its buttons: [Try again] (zenius's Take over again) [Stop task] (the
    panel's Stop, safe in every case) [Resume agent] (the panel's Resume).
  - It takes no focus, is announced when its tab is in view, and goes
    after a button, when the task ends or changes hands, or with its tab.
  - Meanwhile the task needs the user: its badge state is `needs-user`
    (`badgeFor`), so its tabs, the strip and its row say so.
- **`taskBadge`**, an in-process event (`service.emitLocal`), for the agent
  sidebar's directory: `{space, state}` whenever a task's badge state
  changes (`working`, `idle`, `paused`, `needs-user`, `user`, or null once
  it's no agent task). `ZeniusUI.badgeFor(rec)` gives the whole badge.
- **`ZeniusUI.noteSidebarTask(spaceId, {running, needs})`**, the agent
  sidebar's word on a task its chat drives, so the strip says what the
  sidebar does. `running`: the chat's agent turn runs, so the task counts as
  working however long since its agent last acted (the strip's 15 s).
  `needs`: why the chat waits for the user ("permission", "question",
  "error", …) or null, so the task needs them in its badge and the strip. A
  key left out keeps what it was.
- **Resume agent** (the prompt's) lifts the pause. Clicks in the next 3 s
  don't prompt again.
- **Ignored.** Each counting input restarts a quiet timer: pref
  `zenius.ux.takeover.quietMs`, default 10000. When it fires:
  - If the user only clicked, the agent continues.
  - If they typed, pasted or dropped into the page, they keep control, as if
    they had pressed Take over.
- **Input dispatched from the parent process.** If any zenius code
  dispatches input into a page from the parent (the chrome window's
  `synthesizeMouseEvent`, a chrome `nsITextInputProcessor`), wrap the
  dispatch in `withAgentInput(() => …)` from `ui/takeover.sys.mjs`.

**Permission prompts.** `ui/permissions.sys.mjs` wraps each window's
`PopupNotifications.show()`.

- The rules follow the page's evidence and who holds the task
  (the observe layer's backstops follow the same rules):
  - While the agent drives, a managed page's prompt puts the Space in
    `agentDelegatedToUser` with Ego's reason key (`REASONS`):
    `storage_access` (an embedded sign-in frame's requestStorageAccess()
    during a login), `local_network_access` (Firefox's local-network and
    loopback-network prompts, which carry the observe layer's allowlist past
    top-level loads), `location`, `notifications`, `midi`, `serial`, or
    Ego's catch-all `permission_prompt` (persistent storage, XR). The
    notice words the prompt by its id, not its key.
  - During the user's hold the prompt is theirs, as on any site.
  - The camera, microphone, screen or speakers' prompt
    (`webRTC-shareDevices`) is cancelled while the agent drives: the agent
    never gets them. During the hold it's the user's, and the observe layer
    stops every stream in a tab that becomes the agent's again.
  - On evidence of danger in the page (the observe layer's flag, any reason),
    every prompt is cancelled without asking, held or not, and nothing is
    stored for the site.
- The observe layer's override in `Integration.contentPermission` cancels a
  prompt on evidence before it shows, and its gate denies the devices
  while the agent drives. One that shows anyway (the host's `denies`) is
  removed at once with `withoutUserResponse`, so its request is cancelled,
  and the agent gets `Zenius.refused` `{kind: "promptDenied"}` with why;
  for the location, it reads that a site taking a typed place can have
  one. The user's own tabs, and a task's that ended, keep theirs.
- Firefox keeps a background tab's prompt until the tab is shown, so the
  prompt waits for the user to open the Space. Nothing shows over the user's
  own Space. The agent's page carries "Agent paused · page asks for …", and
  the Space's badge says it needs the user.
- When the last such prompt is answered or goes away, ownership returns to
  `agent`, unless the user took over or the agent handed off meanwhile.
- Other doorhangers (saving a password, add-on installs) change nothing.
- **A page can't ask at will.** While the agent drives, a prompt or a
  passkey request is an automatic handoff. A page can withdraw its own
  request (a reload removes its prompt, an abort ends its passkey call),
  which hands the task back and lets it ask anew, so without limits it
  could pull the user in again and again. ZeniusUI's `#autoHandOffs` keeps,
  per task, the open requests, the origins that left one unanswered, and
  how many were.
  - A handoff left unanswered is spent: the user handed back before
    answering, or the page withdrew the request. Answered ones (allowed,
    blocked, a passkey completed or cancelled in the OS sheet) spend
    nothing. A prompt's answer is PopupNotifications' `withoutUserResponse`
    on removal; a passkey's is the hold ending before the user saw it, or
    the child's `outcome` ("abort").
  - An origin that spent one can't hand the task over again, by prompt or
    passkey alike. After 3 spent in a task, no page can.
  - A refused prompt is removed at once with `withoutUserResponse`. Gecko
    160's PermissionUI and WebRTCParent cancel its request then, and store
    nothing. The agent gets `Zenius.refused` `{kind: "permissionPrompt"}`,
    or for a passkey `{kind: "passkey"}`.
  - The origin is the prompt's `displayURI` (a cross-origin frame's own),
    else the tab's; for a passkey, the requesting document's principal as
    the parent knows it.
  - A prompt that replaces the browser's pending one with the same id (the
    page asking again before the user answered) is the same handoff: the
    old one's removal doesn't give control back.
  - Neither the agent's own `handOff()` nor the user's requests while they
    hold the task are limited.
  - `ZeniusUI.forgetHandOffs(rec)` clears a task's record, for tests.

**handOff.** When ownership becomes `agentDelegatedToUser` with source
`agent`:
- The agent's page shows "Agent needs you" and "<task name> on <site>" with
  [Resume agent]. Its small text is the agent's words, whole, as its own:
  "The agent says: “<state text>”." (no cap, the '?' opens what one line
  doesn't show), so the user can tell who asks. The pill follows later
  state-text changes.
- **The site** the user is on there: Zen's compact mode often hides the URL
  bar, and a sign-in may take the held page to another site on its own (a
  SAML post, an SSO redirect), which zenius lets it do. Every hold card (the
  hand-off, Take over, a permission hold) names the page's registrable
  domain after the task, as Firefox shows it (`heldSite`, from `siteName`),
  never cut: the task's name gives way first. When the buttons can't sit
  beside the title and the site, they go under the line (or under the title
  row, with no line); when even the title and the site can't share a row (a
  long site on a sliver of a page), the site takes a row of its own and
  wraps there. notices.sys.mjs `watchSite` picks the layout from the parts'
  own one-line widths, so it can't flip between them. It follows the page's
  top document (`#onHandedPageLocation`). A page with no site (data:, blob:,
  about:) names none. The pill's label and the hand-off's announcement say
  "on <site>"; a move to another site isn't announced again, since the
  page's own load speaks.
- **Dragging it.** The pill of a hand-off or a Take over (not a permission
  hold's, which the user's answer to the browser's own prompt ends) floats
  over the page, which keeps its whole height, and the user drags it off
  whatever it covers, such as a dialog's Save (issue #14). It drags from
  anywhere on it but its buttons, its box and its '?', and the pointer is
  a hand there; arrow keys move it while its Resume agent or its box has
  the keyboard's focus (the notices' `movable`, below). It keeps the
  pill's size, layout and words. Every hold opens at the bottom center, as
  `movable` is keyed by the hold (`#onOwnership` counts them): a move
  lasts for that hold, and nothing is remembered.
- **The Resume line.** Resume agent clears password, card and code fields
  (the input layer's hand-back guard) and reloads a page where one was typed and
  not sent. So once the user types one in the task's pages (the input layer's
  `onSecretTyped`, once per document, autofill included), the hold card's
  small text leads with "Resume agent clears password, card and code
  fields, so submit what you type there first.", and the agent's words wait
  behind the '?'. The line goes when the agent runs again. Without that
  event, the line shows always (`ZeniusUI.secretLineJustInTime`).
- **A secret step** (the agent's hand-off with the core's secret flag:
  spaceChanged's `secret: true`, source `agent`): the user's Resume loads
  about:blank in that tab, history and all, before the agent gets control.
  So the hold card leads with "Resume agent clears this page, so save or
  copy what you need from it first." (`SECRET_LINE`), in place of the
  Resume line, the agent's words behind the '?', and the hand-off's
  announcement says it after the task and site. The tasks panel's row says
  "Resume agent clears the page the agent handed you, so save or copy what
  you need from it first." under Resume agent. It lasts for that hold: a
  hand-off without the flag, a hold the user began, and the agent's run
  again end it.
- **The user's own secret mark** (`ZeniusUI.secretToggle`), for a step the
  agent didn't mark: a checkbox on the hand-off's pill and on the user's
  Take over's ("Shows a secret"), and on the agent sidebar's hand-off card
  ("This step shows a secret"). Take over is covered too, since a misled
  agent could ask for one instead of a hand-off.
  - **Where.** On the pill it sits with Resume agent in the row under the
    note, so the task's name stays whole. It's drawn before Resume agent
    and reached after it (`order: -1`), so the keyboard's first stop is
    still the main button.
  - **Ticking it** calls the core's in-process `markSecretByUser`, which
    checks the hold itself. The step is then a secret one, as if the agent
    had said so, and both cards say what a secret step's card says. After
    that line comes "Until then, the agent can't take it back.": the core
    refuses the agent's own ways back on a step marked secret until the
    user's Resume agent. On a ticked Take over, the tasks panel's row says
    "Resume agent clears the page you took over, so save or copy what you
    need from it first."
  - **Unticking it** takes back the user's own mark, never the agent's.
  - **The agent's mark.** When the agent marked the step, the box shows
    ticked at full strength, with "set by the agent" as a small chip after
    its label (the notices' toggle `sign`), and a click changes nothing.
    It's never dimmed or unavailable, which would read as off: a screen
    reader hears "Shows a secret set by the agent", ticked.
  - **Fixed.** The user's own box is dimmed from their Resume agent until
    that hand back is done (`#handBack`), and a tick then goes nowhere. On the agent's own
    way back after the user's quiet (the core's takeOver), the box stays
    the user's: a mark made then stops it at the core's last check.
  - **The hand back** looks at the marks first and again as its last wait
    (`beforeHandBack`'s two `blankSecretSteps`), so a mark made during its
    reloads blanks too.
  - **State.** The cards draw from the core's marks (`secretStepOf`), which
    a restart keeps, and follow spaceChanged's `secret` and `secretBy`.
  - **Who can change it.** Only the user's own click or Space reaches it:
    both boxes are chrome, an untrusted click does nothing, and so does a
    click within the pill's arm time. The focus stays on the box when the
    pill draws again, so a second Space can't land on Resume agent.
  - **Without the core's call,** there's no box and no line about taking it
    back.
- **What comes after Resume agent** (`ZeniusUI.afterResume`), on a task no
  Work chat of the agent sidebar drives (its `AgentService.drivesSpace`
  says false): its agent runs in a terminal, an IDE or a script, which
  zenius can't reach, and learns of a Resume at its next call, or from a
  wait for control it left running (`zenius wait`, or MCP's `wait`). So
  the hold card's small text ends, under whatever leads it, on a line of
  its own (the pill's `after`, below), with "If it
  doesn't go on after Resume agent, tell Claude Code in zenius-eval." (or "on
  laptop/t5x" when its caller runs in an hc terminal, "the agent" with no
  name). That holds either way, so the card says it first: an agent starts
  its wait in its next call, after its hand-off or once the user's Take
  over refuses that call. While the core's `rec.agentWaiting` says some
  client waits, following spaceChanged's `agentWaiting`, the line is "The
  agent is waiting for Resume agent. If it doesn't go on, tell Claude Code
  in zenius-eval.": a wait says a client waits, not that the agent's host
  wakes it when the wait ends (in issue #5, a Codex agent's wait ended at
  Resume agent, and nothing woke Codex). Some client waiting needn't be
  the task's own agent, so the line says no more than that. The Take over
  card's detail there is "the agent can't act", and the agent
  sidebar's hand-off card shows the same line (the task row's
  `afterResume`). A Work chat's task, a page's permission prompt, and a
  task with no sidebar to ask keep their cards as they were.
- **Button names in zenius's words.** Where zenius's own words name a
  button, the name is set like that button, so it doesn't read as more
  of the words around it. On the pills it takes the card's ink, bolder
  than the note (`.zenius-card-label`): Resume agent in the hold card's
  lines, Stop task when a Take over can't begin, Add to allowlist on a
  local address. In the tasks panel's Resume line it takes the row
  button's ink, bold, its other words dimmed (`.zenius-task-label`). The
  agent sidebar sets its own the same way (docs/agent-sidebar.md). The
  split is `text.sys.mjs`'s `labelParts`: each name whole and as its
  label writes it, never inside an isolate, so the agent's own words,
  quoted, stay as it wrote them. A screen reader reads the same text.
- **A Work chat's send as Resume agent** (`ZeniusUI.sendHandBack(rec,
  win)` and `handBackBySend(rec, win)`, which the agent sidebar's composer
  calls). It applies while the user holds the task by Take over (`heldBy`
  "user"), with no prompt open on its pages, and with the sidebar's
  window's selected tab one of the task's managed pages (`pages.forBrowser`)
  on a site its pages had at the Take over (the core's
  `spaces.takeoverSiteOf`, in "A send as Resume agent"). Then the user's
  own press on a message that goes now is Resume agent: the same path,
  awaited (`#handBack`), then `spaces.takeHandBackNotes` for the turn's
  note. Never the agent's hand-off, whose secret step Resume blanks, nor a
  permission hold. Any other tab, site or window keeps the hold.
- **Resume agent** first reloads, quietly, each page where the user typed a
  secret and that has evidence a clean copy clears (the input layer's
  `typedSecrets`, the observe layer's `evidenceOf` saying hooked or made, then
  the core's `cleanLoad`), tells the core (`noteReloaded`), then hands back.
  A page without such evidence keeps what the user typed until the input layer's
  guard empties its secret fields.
  The core's own ways back to the agent (`spaces.takeOver`, `spaces.claim`)
  await the same step through `service.beforeHandBack`, which the UI sets.
  The agent's calls wait out the reload: they're held while the task is
  paused or the user's, and the hand back comes after it.
  - The core's switch `zenius.handoff.quietReload` (default `true`) turns
    these reloads off too, for tests of the hand back's other layers
    (the input layer's hand-back tests keep the agent's own password in the
    page). Off, Resume asks nothing and reloads nothing, and hands back
    before the press returns, so the input layer's clear reaches each frame ahead
    of the agent's next call, as before the reloads.
- **A page the agent made** (the observe layer's `agentMadePage`): the hold card
  adds "The agent made this page. It might contain malicious code. Keep
  sensitive information out.", only while the page asks for a password, a
  card's details or a one-time code (the input layer's `secretFields`, through
  `content/uipage.sys.mjs`'s `secretKinds`, asked of every frame), or the
  agent flagged it.
- The Space's badge and the tasks strip show that it needs the user.
- An OS notification is off by default (I1). Pref
  `zenius.ux.handoff.systemNotification` (bool, default `false`) turns it on
  for every moment that needs the user, through the OS alerts service: a
  handOff, a page's permission or passkey request in an agent tab, and the
  claim prompt.
  - Clicking a handoff's notification opens the Space. Clicking a claim's
    raises the window the user was in last.
  - A claim's notification closes when the ask settles. A handoff's closes
    when the task stops waiting: handed back (the permission answered, too)
    or ended. Left up, it sent the user to a moment that was over.
  - None of them focuses or raises a window by itself.

**Tasks panel.** `ui/panel.sys.mjs`.
- A strip above Zen's sidebar foot buttons appears while agent tasks exist
  ("2 agents need you", "2 agents working", "1 agent task"). It's a static
  child of `#TabsToolbar`, not a CustomizableUI widget, so it changes no
  pref (I4).
- **One task waits:** the strip names it and what it waits for ("<task>
  needs a sign-in", `waitText`): the agent's hand-off reason, a page's
  permission prompt, a choice (the takeover prompt's pause, or a Take over
  that couldn't begin), or why the agent sidebar's chat waits
  (`TaskRow.waitsFor`, `noteSidebarWaiting`'s `why`). A hand-off's reason
  reads `sign_in` "needs a sign-in", `irreversible` "needs your OK",
  `human_check` "needs a human check", and any other "needs you".
  - The name comes first, and what it waits for shows whole or not at all
    (`fitNamed`, again whenever the strip's row changes width): where the
    line doesn't fit, "needs you", then the name alone, cut with an
    ellipsis only when it alone is too long. The tooltip and the
    accessible name say it all.
  - Its click goes straight there: to the task as the panel's Open goes
    (`goToTask`), or, for a chat no zenius task speaks for, to that chat in
    the agent sidebar.
  - All agent tasks (`#zenius-strip-all`), at the strip's end in the same
    row (`#zenius-strip-row`), opens the panel.
  - Where only the dot shows (a collapsed sidebar) and while watching, the
    click opens the panel, and the tooltip names the task.
  - With several waiting, the strip counts them, its tooltip has a line
    for each, and its click opens the panel.
- Clicking the strip otherwise opens a panel listing each task's Space,
  state, state text and current action ("Agent working · <state text> ·
  <action>"), and its tabs by name (four, then "+N more"; a name opens
  that tab). A task that waits for the user quotes its agent as the hold
  card does ("Agent needs you. The agent says: “<state text>”."), with no
  action: beside that state, the agent's last action would read as the
  user's to do. Under them, each agent sidebar chat
  that needs the user before a zenius task says so has a row, with what it
  waits for and Open, which shows that chat. Its rows are built as it
  opens (`actions.rows`): titles and idleness change without a badge
  event. Its buttons:
  - **Open:** watches the task (below): shows the Space, on a page that
    needs the user (a permission prompt, a handOff's), else on the task's
    front tab (the core's `pages.frontTab`: the last the agent made
    current or the user picked).
  - **Pause / Resume:** while paused, the agent's next action waits, and
    the user's own input in its pages opens no takeover prompt.
  - **Take over:** as the prompt's (the core's `userTakeOver`), then
    watches the task.
  - **Resume agent:** as the hold card's: the quiet reload of a page where
    the user typed a secret, then ownership `agent`, unpaused (a Pause from
    before the hold ends there too). The panel's Resume (after its Pause)
    waits for the same reload.
  - **Stop:** ends the task. Ownership becomes `user`: the Space and its
    tabs stay as ordinary ones (keep-alive released), and the agent's calls
    fail with `ZEN_TASK_SPACE_INACTIVE` until it claims the Space again.
- **Watching a task** (`ZeniusUI.watch(rec, win, {tab, tabId})`,
  `ui/watch.sys.mjs`). Every way the user goes to an agent's task is a
  watch: the panel's Open, Take over and tab names, a notification's click
  (`openSpace` is a watch), and the agent sidebar's live card and
  directory, which call it.
  - The panel's Open and tab names and a notification's click go to the
    task by `goToTask`: the watch, then, when one of the agent sidebar's
    Work chats drives the task (`AgentService.chatOfSpace`, by
    `drivesSpace`'s rule), that chat in the agent sidebar of the window
    that shows the task, opened if it was closed
    (`ucAgentSidebar.openChatOfSpace`). With several chats at work, the
    user answers the one that asked. A task no Work chat drives (a CLI
    agent's) opens no sidebar, and Take over leaves the sidebar as it is.
  - The window remembers where the user was: their tab, or, from an
    agent's page or Space, their own Space (`#userWorkspace`). Watching
    another task keeps that.
  - While it watches, the strip reads "Watching <task> [⌃Tab]" ("Ctrl+Tab"
    off the Mac), the key a keycap, the name cut, never the key. It's a
    hint: a click opens the panel, as before. Its tooltip and accessible name add "⌃Tab goes
    back to your tabs" and the strip's own news.
  - Where the strip can't be read (`stripSeen`: a collapsed sidebar, which
    shows only its dot, or compact mode while the sidebar is away), a chip
    in the shown page's top left corner (`#zenius-watch-pill`) says the
    same. The page is the selected tab's `<browser>`: in a split, the
    selected pane; below a toolbar Zen puts above the page in its tab (Zen
    1.27's developer toolbar on a local page). It's at most 280 px or 40 %
    of the page wide, never over the page's top middle, and every click
    goes through it to the page. It follows compact mode, the sidebar's
    hover and width, and the window's size, 300 ms after each change (Zen's
    slide), and the shown page: another of the task's tabs or panes, and
    that page's size.
  - ⌃Tab goes back: the user's own key only (trusted), caught in the
    system group at the window before Zen's tab box and ctrlTab see it, and
    the rest of that press is swallowed. Whenever the window doesn't watch,
    ⌃Tab is Zen's: the listeners are in only during a watch.
  - Zen can take ⌃Tab in recently used order
    (`browser.ctrlTab.sortByRecentlyUsed`, off by default): each window
    keeps a list of its tabs, puts every new tab second in it, and a quick
    ⌃Tab goes to the second (with only two tabs in view, to the other one).
    A tab an agent opens gives way there (`modules/ctrltab.sys.mjs`): it's
    out of the list of a window that shows another Space, and last in the
    list of one that shows its own. So it doesn't change where the user's
    next ⌃Tab goes.
    - It holds for a task's pages, the tabs its pages open, and every
      window's copy of them. A tab the user opens, or makes from one of
      these, keeps the place Zen gives it. So does one they may have opened
      from a task's page: while the task is paused or they hold it, or
      within 1 s of input of theirs on that page that pauses nothing
      (`noteUnpausedInput`): a click in the 3 s after Resume agent, or Cmd
      or Ctrl+Enter.
    - It holds until the user has been on the tab, in any window: from
      then on its places are Zen's. Until then every copy carries the
      session value `zenius-unused` (`UNUSED_KEY`). It names the tab's sync
      id, so it doesn't count on a tab the user makes from this one, which
      gets a copy of the value.
    - Zen builds the list anew, by `lastAccessed`, when the setting goes
      on, once a window's session is restored, and after each Space switch.
      The tabs the value counts on then go last again:
      `ctrlTab._initRecentlyUsedTabs` has a wrapper in each window, which
      runs Zen's own first. A Zen without `ctrlTab`, or without that method,
      keeps its own order, and agents open tabs all the same.
    - After a switch to the Agents Space, or to a Space an earlier version
      made for a task, Zen's order stands: a user who goes there by hand
      goes between its latest tabs.
    - The module loads with the first tab an agent opens, or with a window
      that registers once the method modules have loaded (I4).
  - Picking a tab outside the task, or another Space, ends the watch where
    the user went. There's no Back control.
  - The task's end doesn't end it (the user reaches for ⌃Tab right then).
    The window stays where it is: on the task's page, whose close waits
    until the user leaves it (SPEC §3.5), or on a page the task kept. The
    strip (`[watching="done"]`), or the chip (`[done]`), says "Task done,
    [⌃Tab] back to your tabs", where "back to your tabs" is cut first,
    never the key. ⌃Tab still goes back until the user presses it or picks
    another tab or Space themselves. The tab Zen picks when that page
    closes (its pill's Close, ⌘W) isn't their pick: Firefox selects it
    before it marks the page closing, so the check waits for that call to
    end, and the page the user left closes a tick later (the core's
    `closeLeft`). Another task's watch keeps the way back too. Nothing
    moves by itself.
  - A screen reader hears "Watching <task>. Control Tab goes back to your
    tabs." as a watch begins, and "Task done: <task>. Control Tab goes back
    to your tabs." as its task ends. The closing pill's announcement then
    says only "This tab closes when you leave it."
  - Where Zen's Space lock (Zen 1.27, macOS and Windows) hides the task's
    Space, a Watch waits for Zen's unlock prompt and resolves once the user
    answers it (false after a cancel). A lock during a watch suspends it:
    nothing of it shows over the lock, a task that ends meanwhile is said
    done without its name, and after the unlock the watch goes on if the
    window is back on the task's tab, else it ends.
  - `ZeniusUI.stopWatching(win, {back})` ends it (with `back`, as ⌃Tab),
    an ended task's way back included. `ZeniusUI.watching(win)` gives the
    watched task's Space id, else null. `ZeniusUI.watchingDone(win)` gives
    the ended task's while its way back stays, else null.
  - The window hears `zenius-watch` (`detail: {space, done}`) whenever its
    watch begins, moves or ends, and when its task ends. `space` is the
    watched task, else null. `done` is true while an ended task's way back
    stays. The agent sidebar's card and `data-zenius-watching` follow
    `space`.
- **A remote task's arrival.** `ZeniusUI.remoteArrival(win, {text, watch,
  stop, ms})` is what the agent sidebar calls when a remote task starts while
  it's closed in the front window. It shows a small card, `#zenius-arrival`,
  right over the strip (else over Zen's foot buttons), saying `text` ("Task
  from <address> · <label>") with Watch, Stop and ✕, in the look of the
  sidebar's own card: Working's dot, the text in up to three lines with the
  address a chip (`.zenius-arrival-addr`, the isolate's marks around it), ✕
  on top, and Watch and Stop under them on the right. It takes no focus, opens
  nothing and selects nothing (I1). It goes after `ms`, though not from under
  the pointer or the keyboard's focus, or on any of its buttons. A new
  arrival takes its place. With the sidebar open, the sidebar shows the same
  card itself.
- **Live rows.** A task keeps its row element while it's listed. An update
  changes only the text and attributes that changed, and moves a row only
  when the order does, so a button the user has focused or is pressing
  survives the agents' progress reports (rebuilding every row lost the
  focus and 8 of 10 presses). Open and Stop stay; the buttons between them
  follow who holds the task, with Pause and Resume one button relabelled,
  and focus on a button that goes moves to the first that comes. The
  buttons read their task and action when clicked. A closed panel drops
  its rows.
- **Nothing moves under a press.** Between a mousedown in the panel and its
  release, updates wait (2 s at most), and a row's tabs stay on one line,
  their names shrinking to fit. Otherwise a row that came or grew above (a
  loading tab is named by its URL) took the button from under the pointer:
  3 of 20 presses were lost that way under load.
- **Many tasks.** Past the window's height (`100vh` less 96 px), the rows
  scroll under the panel's title, which stays, and keyboard focus scrolls a
  row into view. A popup can't outgrow the screen, so rows it cut off were
  out of reach.
- **In the window.** The panel opens above the strip and grows toward the
  window's middle. It lines up with the strip's left edge when the sidebar
  is on the left, and with its right edge when it's on the right. The side
  comes from where the strip sits, so right-to-left works too.
  - A popup is a window of its own. The system keeps it on the screen, but
    not inside the browser's window.
  - On a Mac whose window didn't fill the screen, the panel ran 62 px past
    the window's right edge with the sidebar on the right. In a second
    window it ran 13 px past the left edge. Stop and Resume agent went
    with it.
  - How far it overflows depends on its margin (Zen's 8 px shadow margin on
    a Mac, none on Linux) and the window's place on the screen.
  - So `keepInWindow` measures where it landed and moves the panel in by
    the overflow with `moveToAnchor`, at most three times. It measures at
    `popuppositioned`, at `popupshown`, and 150 ms after.
  - The measure is layout's rect of the panel, as the user sees it. The
    opening animation only slides the panel up or down: a CSS transform on
    Windows and Linux, and the window's own `-moz-window-transform` on a
    Mac, which layout doesn't see. While a CSS transform runs, the vertical
    place comes from the popup's screen rect.
  - On Zen 1.24.3b (Gecko 160.0.1) on a Mac, the panel stayed where it
    opened. On Linux the screen rect has no size at `popuppositioned`, so
    layout's rect did the work there, and on 1.24.3b it still does. The
    Mac's screen rect is the likeliest break. 1.24.3b changed no popup
    code in either omni.ja, so the change is native.
  - A move that didn't take (the panel is still where it was) is made
    again with `moveTo`, at the screen point layout's rect asks for.
  - Each step goes to the dev log, with the side, the anchor, the rect and
    the move: `[zenius] panel popupshown: open before_end, anchor
    996..1272, layout 988..1342 x …, window 1280x812, off by -66,0:
    moveToAnchor -66,-4`.
  - A narrow window gets a narrower panel: `min(320px, 100vw - 48px)` up
    to `min(440px, 100vw - 48px)`.
- **Right-to-left names.** A row's name, its tabs' titles and a pill's
  detail each hold one text, marked `dir="auto"`. So a clipped right-to-left
  one loses its end to the ellipsis, not its start, and a short one still
  lines up with the rest. Lines that start with zenius's words (a row's
  detail, the Space's status pill, the cursor's label) stay left-to-right;
  their tooltips carry the whole text.
- **Idle tasks** (SPEC §3.4). A task the auto-close would take
  (`service.isIdleTask(rec)`) shows "Idle for 3 days", in days when
  `zenius.autoCloseHours` is whole days, else hours (`idleText`), and
  **Close task**: `service.closeIdleTask(rec)`, `finish({keep: []})` with
  §3.5's waiting closes.
- The panel never opens by itself.

**Ownership.** ui changes it only through Spaces (see "Ownership" above).
- **Sources.** It passes `source: "user"` for the prompt, the panel and
  Resume agent, and `source: "permission"` for permission prompts.
- **Pauses.** The panel's Pause and a takeover prompt both hold the Space
  through `setPaused`. A prompt that closes leaves a Space the user paused
  paused. The user's Resume agent ends the panel's Pause with the hold, as
  the panel's Resume does; the agent's own way back (`spaces.takeOver`)
  leaves it, for only the user ends it.
- **Events.** Badges, notices and the panel follow `spaceCreated`,
  `spaceChanged` (`source: "agent"` means the agent's own change, such as
  `handOff`) and `spaceFinished`.
- **Deleted Spaces.** A Space the user deletes in Zen sends no event, so ui
  also re-checks Spaces on Zen's `ZenWorkspacesUIUpdate`.

**Notice pills.** `ui/notices.sys.mjs`: `showNotice(tab, value, {title,
detail, until, tone, note, more, after, buttons, stacked, movable})`,
`removeNotice`, `noticeText`. A button is `{label, onClick(event), primary,
stays, icon}`; `icon: "close"` draws a ✕ whose name stays its label
("Dismiss"), and `onClick` gets the click, for an action only the user's
own click may take.
- One compact line in a chrome layer over the tab's browser, like the
  cursor: never in page DOM or content screenshots, shown only with its tab
  (I1). Bottom center.
- A pill with `movable` (the hold pills) is one the user can move
  (`watchDrag`), and only the user. A page's events, and the agent's
  input, synthesized in the page's own process (`content/input.sys.mjs`),
  never reach it, and the core refuses the agent's actions while the user
  holds the task. As a second line it takes only trusted events, which
  only the browser's own code makes. (So a test can't stand in for a
  script with chrome's events: whatever chrome dispatches is trusted.
  `tests/ux/holddrag.test.mjs` runs the page's own script instead.)
  - A press with the main button anywhere on it but a control (a button,
    the box with its label, the '?') that moves 3 px is a drag. The pill
    follows the pointer under its pointer capture until the release, with
    `cursor: grab` over it and `grabbing` while it moves. The press leaves
    the keyboard's focus where it was, such as in the page's field (the
    pill takes none), and starts no drag and drop of Gecko's own: its
    dragstart would go up through Zen's window, where the split view's
    handler for moving panes hears it.
  - A drag presses nothing, wherever it starts or ends. A press on a
    control starts none. The pill's capture phase stops the click a drag
    makes: the one its release makes, and one that comes while the drag
    is still on (its main button released while another is down). Under
    the pointer capture both go to the pill, wherever the pointer ended.
    ARM_MS still holds for its buttons and box.
  - Arrow keys move it 16 px (64 px with Shift) while one of its controls
    has the keyboard's focus. Nothing on screen shows it, and arrows do
    nothing else on a button or a checkbox.
  - It stays 8 px inside its layer: the content area, below Zen 1.27's
    developer toolbar, and one pane of a split. Its place (`at`, the top
    left in the layer's px, as it showed after the user's last move) is
    drawn as a `translate` from where the layer puts it, so it keeps the
    size and layout the layer gives it. A ResizeObserver on the layer and
    its pills (`watchLayer`) draws it again when the layer shrinks, which
    brings it back inside, or grows, which gives the user's place back,
    and when a pill under it comes, goes or changes size.
  - Shown again with another `movable` value (another hold's), it opens
    where the layer puts it. A pill moved to another window's copy of its
    tab opens there anew.
- `detail` may hold `{s}`, the whole seconds left until `until`.
- Buttons act on the first click, also right after the window gains focus.
  Clicks in the first 400 ms after a pill appears are ignored, so a double
  click can't land on the pill that replaces it.
- Firefox's notification bar isn't used: it ignores the first click after
  every window focus.
- Each pill is a `role=group` named by its title, detail, note and `after`, not a
  live region (see "Accessibility" below). A countdown renames it as its
  text changes, so a screen reader hears the time left now.
- A pill with a `note` shows it as one line of small text, 7 px under the
  title row, cut off with a '?': a 14 px circle holding an SVG question
  mark, not focusable and hidden from screen readers, which have the whole
  text in the pill's name. A click on it opens the rest; keyboard focus in
  the pill opens it too. `more` is text that waits behind the '?' at any
  width, so the '?' always shows. A ResizeObserver sets `note-cut` when the
  line runs over.
- A pill's `after` is zenius's own last line, under the note on a line of
  its own, or in its place with no note: the hold card's line after Resume
  agent, which the user must read before the press that closes the pill.
  So it shows whole, up to two lines: a task's source names its agent and
  its terminal or folder in up to 80 characters each, and past two lines
  the rest waits behind the '?' (`after-cut`), which opens it whole.
- Its buttons sit beside the title, or under the note, at its end, when the
  card is `stacked`: one with three buttons always is, and on a page
  narrower than 480 px (a split view's half, a small window) every pill with
  a note and buttons is. The stacked row wraps if it must. So no button
  leaves the pill (`cards.test.mjs` measures every card, at the page's
  width and at 420 px).
- A pill that goes while it holds the user's focus hands it back to where
  it came from (`focusin`'s `relatedTarget`), else to its tab's page if
  that's on screen. An update keeps the focus on the same button.

**Dialogs the agent held.** The observe layer intercepts JS dialogs on pages the
agent drives (see "Navigation and observation"). A page whose dialog it holds
looks frozen to anyone else.
- When a page stops being agent-driven (takeover, handOff, a permission
  prompt, Stop, finish), ui calls `releaseDialog(browser)`. Firefox then
  shows the dialog in its own prompt UI, and the user answers it there.
- ui does that only for a page a window shows; other pages get theirs on
  `TabSelect`. Releasing a `beforeunload` dialog selects its tab, which
  mustn't move the user's view (I1).
- If the agent has control again before the user looks, the dialog stays
  the agent's.

**The Space's clipboard.** `clipboard/` (the UI), started by
`methods/ui.sys.mjs`. Agent copy, cut and paste never touch the system
clipboard, which is the user's.
- **Store.** `SpaceClipboard` from `clipboard/store.sys.mjs`, parent only, in
  memory:
  - `read(spaceId)` returns a copy of the Space's ClipData, or null: for the
    agent's own paste.
  - `write(spaceId, data, origin)` stores a copy, with the origin of the
    document that wrote it (null when unknown); null or `{}` empties it.
  - `readFor(spaceId, origin)` is what a page may read: `{data}` for the
    origin that wrote the contents (an empty clipboard reads as empty),
    else null. `originOf(spaceId)` names the writer.
  - `clear(spaceId)` empties it.
  - ClipData is the input layer's: MIME type → data, most preferred first; text
    types are strings, others `Uint8Array`. `toClipData` and `fromClipData`
    in `content/input.sys.mjs` convert to and from `{text, html}`.
  - Emptied when the Space's task finishes or the Space is deleted.
  - The input layer's chords (`clipboardOf` and `noteClipboard` in
    `methods/actions.sys.mjs`) and the page guards below share it: a page's
    own "Copy" button and the agent's Ctrl/Cmd+V meet here.
- **Who may read it.** A page's `readText()` and `read()` answer from the
  Space's clipboard only to the origin that wrote its contents. Without
  that, what the agent copied on one site, any other site in the task would
  read on the agent's next click, with no paste prompt.
  - The writer is the document of a page write or copy event, or for the
    agent's chords the frame they copied in (`clipboardOrigin` in
    the input layer's key result, `content/actions.sys.mjs`). The parent keeps a
    chord's origin only if the call's process hosts a document of that
    origin in the tab (`hostedOrigin` in `store.sys.mjs`), else none, which
    no page can read.
  - Another origin gets NotAllowedError, "Clipboard read operation is not
    allowed." (Gecko's words for a refused read), and the agent a
    `Zenius.refused` `{kind: "clipboardRead"}` naming the writer.
  - The agent's own Ctrl/Cmd+V pastes into any page: its choice, as a
    user's paste is.
- **The parent trusts no message.** Only an agent task's documents run the
  guards, so the parent ignores messages from other tabs. Each message's
  shape is checked: only `text/plain` and `text/html` strings, each up to 4
  Mi UTF-16 units (more fails the page's write with NotAllowedError), and a
  call time from the last 5 s, no later than now. So the user's copy reaches
  the system clipboard only from a task page they hold, or use now.
- **Page guards.** The `ZeniusClipboard` actor installs them in every
  document, in every frame, of an agent task's tabs (`isAgentTaskPage`),
  also in one the user loads while holding the task. Each call checks
  `isAgentDriven`, so a tab the user holds behaves natively, and a page they
  loaded meanwhile is guarded once they hand it back.
  - The core publishes both sets of browserIds in `publishAgentBrowsers()`:
    `zenius:agentBrowserIds` (the agent drives the tab now) and
    `zenius:taskBrowserIds` (any page of an agent task, whoever holds it).
    Both helpers are in `content/guards.sys.mjs`.
- **Only in a task's documents** (the core's I4 finding, and the single
  entry agreed with the core). Neither UI actor listens to
  DOMWindowCreated.
  - The core's Zenius actor makes them in a task's new documents, top and
    frames, at its own DOMWindowCreated, before the page's scripts. It
    calls their `installGuards()`, for the names `addGuardActor` publishes.
  - The "installGuards" message does the same for the documents a tab
    already had.
  - Their helpers load on first use, and both run in web content processes
    only (`remoteTypes`, as the Zenius actor).
  - So a user's document never makes them, and nothing of the UI loads in
    the user's tabs (`tests/ux/actors.test.mjs`).
  - Copy and cut events (`execCommand("copy")`, a page's copy handler): a
    system-group listener on the tab's chrome event handler runs after
    every page listener. It takes what Gecko would write, empties and
    cancels the event, and does a cut's deletion through the editor (undo
    restores it). An event the input layer's `interceptCopyCut` already took (the
    agent's chords) arrives cancelled and empty, and is left alone.
  - `navigator.clipboard.writeText()`, `write()`, `readText()` and
    `read()` are wrapped before the page's scripts run. They need a user
    gesture, as natively. Only text and HTML go into the Space's clipboard:
    a page writing just an image empties it.
  - `document.execCommand("paste")` from a page returns false in Gecko 160
    and reads nothing, so it needs no guard.
- **Whose copy it is.** The parent decides per call, by the time the page
  acted (`ZeniusUI.isUserUsing(browser, at)`):
  - It's the user's while the takeover prompt is open (from the input that
    opened it), while they paused the Space, and for 1 s after their own
    keystroke in the page (a Cmd+C opens no prompt). Their copy goes to
    their clipboard: text and HTML for copy and cut events; the native
    method itself for `navigator.clipboard`, so every type works.
  - Otherwise it's the agent's, and goes to the Space's clipboard.
  - In a tab the user controls, and in their own tabs, nothing is caught.
- **Not covered (Linux only).** Gecko's autocopy (`clipboard.autocopy`)
  puts a select-all or a mouse selection, the agent's too, into the X11
  primary selection. macOS has no primary selection.

**OS UI from agent pages.** `ui/systemui/` (the UI), started by
`methods/ui.sys.mjs`. The `ZeniusSystemUi` actor guards page APIs that would
open the operating system's UI over the user's view. Its guards install in
every document of an agent task's tabs, once per document, and decide per
call (`isAgentDriven`). Like the clipboard's actor, it's made only in a
task's documents, by the Zenius actor or the core's `installGuards` request
("Only in a task's documents" above).
- **Notifications.** `new Notification()` and
  `registration.showNotification()` from the page, with the permission
  already granted.
  - Nothing is shown.
  - The page gets a Notification of its own: its fields, `on*` handlers,
    `close()`, and a `show` event as a shown one would fire. `instanceof`,
    `Notification.permission` and `requestPermission()` are untouched: the
    constructor is a Proxy of the native one.
  - The agent gets `Zenius.notification {title, body, tag, url}` in
    `page.events()`.
  - A service worker's own calls (push) run outside any page and aren't
    covered.
  - Asking for the permission is denied, as every prompt but two is (see
    "Permission prompts").
- **Passkeys.** `navigator.credentials.create()` and `get()` with
  `publicKey` and without `mediation: "conditional"`.
  - On the Mac, macOS would show its passkey sheet on the window. The call
    waits instead.
  - `ZeniusUI.holdForUser(browser, "permission_prompt", key, "for a passkey",
    origin)` hands the Space over as a permission prompt does. The pill
    says "Agent paused · page asks for a passkey". It returns false when
    the page may not hand the task over (see "A page can't ask at will"):
    the request is refused at once, without a hold.
  - The native call runs once the user holds the Space and sees the tab
    (`isTabVisible`, checked every 150 ms), so the sheet opens in front of
    them.
  - When the request settles, `releaseForUser(browser, key)` returns the
    Space to the agent, unless the user took it meanwhile.
  - Handing back first, the task ending, or the page going away refuses the
    request with NotAllowedError, as a user's Cancel would. The page's
    `signal` aborts it with its own reason.
  - Passkey autofill (conditional mediation) needs the user's own focus on a
    field and passes through.
- **The parent trusts no message.** Only an agent task's pages run the
  guards, so the parent ignores messages from other tabs: a passkey
  request from one is the page's own. It checks each message's fields (a
  passkey's id is a string; a notification's fields count only as
  strings), and a notification's URL is the parent's record of the
  document. `observe/events.sys.mjs` caps the event's text.
- The quiet Notification's Proxy handler has no prototype, so the page's
  `Object.prototype` can't add traps to it or reach its `construct`.
- ZeniusUI takes a task's ownership from its record, not from a
  `spaceChanged` event's params, and only the core's sources (`agent`,
  `user`, `permission`).
- **For tests.** `systemUiStats` in `ZeniusSystemUiParent.sys.mjs` counts
  `notifications`, `passkeyHeld`, `passkeyGo` and `passkeyRefused`.
- **Other UI guards.** `holdForUser(browser, reason, key, what, origin)`
  and `releaseForUser(browser, key)` are the permission-prompt path for any
  request a guard holds for the user, under the same limits.
  `releaseForUser(browser, key, false)` says the request was left
  unanswered.
- **Not `ownerGlobal`.** zenius's module scope doesn't see `ownerGlobal`
  on a `<browser>`. Use `browser.ownerDocument.defaultView` for its
  window.

**Muted agent tabs.** `ui/muted.sys.mjs` and `zenius-ux.css` show
the observe layer's mute (`observe/audio.sys.mjs`). A tab with
`zenius-muted-sound` gets a muted-speaker badge on its icon (also with the
sidebar collapsed) and a tooltip line (`MUTED_TOOLTIP`, through a wrapped
`gBrowser.getTabTooltip`). Both go when the observe layer clears the attribute,
once the user sees the tab. The badge isn't clickable: the tab's own speaker
button would make the tab the user's.

**The view keeper.** `ui/viewkeeper.sys.mjs` (the UI) is a leaf module that
the core's tab code imports.
- `keepView(fn)` runs `fn`, an agent change to tab strips: a tab added,
  moved or closed. It then scrolls each window's strip back by however far
  its anchor tab moved. The anchor is the selected tab if it's in view,
  else the topmost tab in view.
  - `fn` may return a promise; the view is put back once it settles, and
    also when `fn` throws.
  - The scroll is instant: the strip's scrollbox otherwise slides
    (arrowscrollbox's smoothscroll).
- Zen's strip has no scroll anchoring, measured on the Linux server: inserts and moves
  across the shown tab move it 40 px in any strip. Firefox's close code
  scrolls back for a tab closed above, except at the strip's top.
- `stripCanScroll(win)` says whether keepView can help in that window. In a
  strip shorter than its box, a change above the shown tab moves it a row,
  so a new task's first tab goes at the Agents Space's bottom.
- Wrap the whole of `addBackgroundTab`: `addTab` first puts the tab in the
  window's active Space, then `moveTabToWorkspace` moves it.
- The core reaches both through `service.pages.keepView` and
  `service.pages.stripCanScroll`, which `methods/ui.sys.mjs` sets.

**Task tags.** `ui/tasktags.sys.mjs` and `zenius-ux.css`, on the core's
`zenius-task=<task id>`, which marks task pages.
- The UI adds two attributes, from the state `badgeFor` gives the Space
  badge and the panel row:
  - `zenius-task-state` on the tab: working, idle, paused, needs-user or
    user;
  - the task's name as `zenius-task-name` on the tab's `.tab-content`,
    because CSS `attr()` reads the pseudo-element's own element.
- A MutationObserver applies them to tabs tagged later, in every window.
  Tags are found through the DOM, because Zen's `gBrowser.tabs` lists only
  the active Space's tabs.
- The look:
  - With the sidebar expanded, the tag is a chip at the row's end: the
    state's dot and the name, within a third of the row.
  - Zen keeps the close button laid out but hidden until hover. On these
    tabs it gives the chip its place and takes it back on hover.
  - Collapsed to icons, the tag is a dot on the icon.
  - Only paused and needs-user pulse.
- The tooltip adds "Task: <name> · <state>".

**Status with tasks in the Agents Space.**
- Each task's state comes from `badgeFor(rec)` and is kept per task id. The
  panel rows, the strip's counts and the tags read it there. A workspace's
  badge can't stand for the tasks that share it.
- The Agents Space's switcher badge and header status show only while a
  task there needs the user (SPEC §3.8):
  - one task: "Agent needs you <task>, <its state text>";
  - several: "Agent needs you 2 tasks: <names>".
  The end of one task recomputes them for the others.
- **The header status** is a line of its own under the Space's header
  (`zen-workspace > .zenius-space-status`, after the header), starting
  where the header's content does. The header's row has a fixed height,
  and in it the status had shared the width with the name and Zen's
  actions button: at the sidebar's default width it showed "Agent nee…".
  - Its state words ("Agent needs you", "Agent paused") show in the pill's
    color, then a space and the rest in gray, with commas only between the
    rest's own parts. They always show whole, even at Zen's narrowest
    sidebar. Only what follows them clips, with an ellipsis
    (`.zenius-space-status-words`, then `-more`, in a grid whose second
    column has no minimum).
  - The rest shows only with at least 5em of room, or whole. With less it
    hides (`[short]`), and the status's title keeps the whole text. On a
    Mac's narrower system font, Zen's narrowest sidebar leaves it a few
    pixels: "Agent needs you ·…".
    - `fitStatus` measures it when the text changes.
    - A ResizeObserver on each `zen-workspace` refits it when the
      sidebar's width changes. The status's own width follows its text,
      so it wouldn't grow back.
  - The header's own layout is the same with the status as without it.
  - A collapsed sidebar shows only the status's dot, centered under the
    icon.
- A `workspace` record (a user's workspace, claimed or not) keeps its own
  badge.
- **The landing tab.** An agent's action never changes a Space's landing
  tab (`lastSelectedWorkspaceTabs`): in the Agents Space it is the user's
  own last pick (SPEC §3.5), and a user's claimed workspace stays theirs.
  - `ui/pages.sys.mjs`'s `notePage` only tells the controller which page
    the agent acts on.
  - The panel's Open lands on the task's page through `landOn(tab)`.

**The pill on a waiting close.** An agent's close of a tab a window shows
waits for the user to leave it (the core, SPEC §3.5). On the core's
in-process `tabClosing {space, tab}`, ZeniusUI:
- forgets the tab's cursor: its page has ended for the agent, and the core
  takes the tag away;
- once the call that closed it is over (`setTimeout 0`: a `finish()`
  drops its record in the same call), shows the pill `zenius-task-finished`:
  - "Task finished" and "<task>, closes when you leave this tab" when the
    task ended (its record gone, or the user's);
  - "Agent closed this page" and "<task>, closes when you leave this tab" for
    a `pages.close` while the task goes on, and without the task's name
    when the event names no task;
- offers **Keep tab** (`service.keepDeferred(tab)`: the tab stays as the
  user's, nothing moves or is selected) and **Close now**
  (`service.closeDeferred(tab)`: now). Leaving the tab closes it, the pill
  with it. It says nothing of the agent's code.
- The buttons are chrome, so only the user's own clicks reach them, and
  they arm after 400 ms like every pill's.
- A close that waited across a restart waits again: the core's rebuild
  closes the tab again and sends `tabClosing` with `space: null`, after
  `SessionStore.promiseAllWindowsRestored`, which may come before or after
  a window's UI is up. So ZeniusUI also shows the pill at a window's start
  on any tab `service.pages.isDeferred(tab)` holds.

**Pages a task leaves open.** The agent's code runs in a sandbox of its
own (the observe layer's isolated world), which ends with the task, so a page
the task leaves open (kept at the finish, left by the panel's Stop, kept
from a waiting close) holds none of it, and shows nothing: no mark, no
reminder, no card.
- **Pages with evidence** (the observe layer's evidence flag, per document:
  `evidenceOf(browser)` gives `{reason: detail}` over the page's top
  document and frames). What reloads keys on the evidence a clean copy
  clears, hooked and made: a page on a list, or that the agent flagged, is
  dangerous itself, so it gets the page warning below instead. Such a page
  keeps an agent tab's limits until its document is replaced: the observe layer
  and the core refuse what it asks for, and its window group can't open
  windows with an opener. When the user's own click or key there came just
  before (5 s, the window's capture listener, real input only), a refusal
  loads the page afresh, quietly, through the core's `cleanLoad`, with the
  form carried over, so their next try works:
  - `ZeniusUI.keptRefused({browser, kind, asked, evident})`, the core's
    `onKeptRefused`: a device, location or notification request;
  - `ZeniusUI.openRefused({browser, url, reopened, hold, evident})`,
    the core's `noteOpenRefused`: a window it couldn't open. If this page
    has no such evidence, the pages of its window group that do load afresh
    instead. One a plain tab opened instead (`reopened`) or one refused
    during a hold changes nothing;
  - `ZeniusUI.userLoadRefused` for a local address the page chose.
  The events say `evident: true` when the page has it and leave it out
  otherwise; without it, the UI reads `evidenceOf`. Without the observe layer's
  module, or when it fails, a page counts as evident (`unknown`), so these
  act as they did before rather than not at all.
- **The page warning** (`zenius-page-warning`,
  `pageWarningCard(evidence)`). A page on a phishing or malware list
  (the observe layer's `listed`, from Safe Browsing) or that the agent flagged
  (`flagged`) says "This page is on a phishing or malware list", or "The
  agent flagged this page" with the agent's reason (one line of at most 200
  characters, isolated, as text), and "Be careful what you enter here.";
  both: the list first, and "The agent flagged it too:
  <reason>." behind the '?'. It shows while the user is on the page: their
  hold, the agent paused, after the task, or a page no task has; not while
  an agent drives it. It comes as the observe layer's mark does (`onEvident`,
  through `ZeniusUI.evidenceAdded({browser, reason})`), as who holds the
  task changes, and goes with the agent's run or the document. It only
  informs: its one button is ✕, which keeps it away for that document; it
  takes no focus; a screen reader hears it as it comes up, when the tab is
  in view. Window sync moves it with the docShell.
- **Before the user acts.** From the user's first press or key anywhere in a
  page with evidence a clean copy clears (hooked or made), the input layer's guard
  holds their presses and keys there and has the core load it afresh
  (`cleanOnDemand`), in a live task's page or a kept one; the UI only watches
  (`onUserTyping`). If no new document comes in 15 s, the tab says "This page
  couldn't reload", "Clicks and typing here stay off until it does.", with
  [Reload] (the core's `cleanLoad` again; the pill stays while it tries) and ✕.
  It goes with the tab's next document. When the new document came in with
  evidence too (the core's `stillEvident`: a popup or other window on the site
  shares its group and holds the agent's code), Reload alone can't help until
  that window closes. Then the note reads "Clicks and typing here stay off.
  Close the popup or other window on this site, then reload.", and a screen
  reader hears it.
- **A page that loaded afresh at the user's press or for a hold**
  (`zenius-reloaded`, `reloadedCard({clickLost})`; a form there may be back
  at its defaults while it looks filled in, where a press submits them): when
  `cleanOnDemand`'s result has a `how` (null: nothing to clean); at a Take over
  whose `userTakeOver` result has one (also on the task's other pages in its
  `reloaded`); and at the agent's hand-off whose `spaceChanged` has `reloaded`
  (on the page handed off, the `pages.userTab` the core held), and on each page
  the core noted for that hold (the record's `handBackReloaded`, by label, which
  the hold's start clears). The input layer's form tests found the hand-off's gap: a
  press there submitted the form's defaults with no word of the reload. The
  title is "Your click didn't go through", with "the page reloaded", when the
  press went nowhere (the input layer's `field` is false), else "This page reloaded".
  It says why (`reloadReason`), from the evidence
  the core acted on (`cleanOnDemand`'s `evidence`, `userTakeOver`'s by label) or
  else the page's own as the press came: "the agent's code had changed it", with
  what it left behind the '?', or "the agent made it". The line: "A form here
  may be back to its defaults: check it before you submit.", and behind the '?'
  "It reloaded without the agent's changes." the core's `carried` doesn't change
  it: a framework's state and custom widgets don't come back. It only informs:
  its one button is ✕, it takes no focus, a screen reader hears it when the tab
  is in view, and it goes with ✕ or the tab's next document. At a hand-off it
  comes after the hold's card, and is heard after it.
- **Pages the agent made** (data:, blob:, a popup its code filled;
  the observe layer's `agentMadePage`) can't be cleaned by a reload. As the user
  goes to type there (a field has the keyboard after their click, key or
  Tab, or when they switch to the tab), the pill `zenius-kept-code` says
  "The agent made this page", "It might contain malicious code. Keep
  sensitive information out.", with ✕, once per document. A refusal there
  says what it took: "Camera blocked", "The agent made this page, and it
  might contain malicious code, so it can't use your camera." (likewise
  microphone, screen, location, notifications, windows). Typing stays on.
  A pill comes up on the page's live copy only, announced, with no focus
  taken; ✕ hides it for that document.
- **The note.** When the task ends (finish or the panel's Stop) and when
  the agent closes a page the user views, the UI notes the pages the agent
  made (`agentMadePage`, while the observe layer's record of the task exists),
  for their pill. One the user kept from the agent's close while the task
  went on joins the kept pages when it ends. `ZeniusUI.madePage(target)`
  returns `{task, kept}` for such a page's current top document, or null.
  A new top document has none, and a claim after a Stop lifts the
  end-of-task notes. A page the agent's code only ran in gets no note: the
  evidence flag covers it. (`keptAgentCode` and `ui/agentmark.sys.mjs`,
  which stood in for that flag, went once the world tracked writes.)

**The hand-off and Take over.** The user always types in the agent's own
tab; zenius makes that safe itself, so nothing in the UI asks the user to
decide anything about safety. There is no own tab.
- **Take over** and the core's `spaces.handOff` load the handed page afresh
  first when the agent's code could see what the user types there, and the
  pages of its group the sandbox wrote into, in place (the user's
  decision). Each page that loaded afresh says so (`zenius-reloaded`,
  above).
- **A tab that joins the task** while the user holds it (opened from the
  agent's page) says "Agent's tab · <task>", "You opened it from the
  agent's page, so it's part of the task: the agent can use it once you
  resume it.", with [Resume agent].

**The local-network notice.** The observe layer refuses a load the user starts
to a private address or a `.local` name in an agent's tab, and tells
the UI (`onUserLoadRefused`, `{browser, url, origin, reason, typed, scope,
evident}`).
- **In a task's tab** (the user's hold included), the pill
  `zenius-localnet` says "Network access denied · <host>" (a host over 40
  characters shows its end), "The current network policy doesn't allow
  agents to access <host>.", and behind its '?' that the address is on the
  local network and what the buttons do.
- **Open it yourself**, the main button: the address the user typed, or the
  home page of the site the page chose, in a new tab of the user's own
  Space, selected (they asked), in the agent tab's container, with no
  opener, marked the user's own (`pages.markUserOwn`).
- **Add to allowlist**, only for an address the user typed: the UI appends
  that exact host to `zenius.agentTabs.allowPrivateNetworks`, then the
  address loads in the agent's tab (the write is the UI's).
  - Only the user's own click writes it: a trusted click on that button, in
    that tab's card. The card is chrome, which page code can't reach, and
    the agent's synthesized clicks and keys never leave its content
    (`tests/ux/localnet.test.mjs` presses it every way the agent can: a
    click where it shows, Tab, Enter, Space, and its own code).
  - The format is the observe layer's (their reader, `parseAllowList`, runs at
    each request): `, <host>` appended, the host as `nsIURI.host` gives it,
    lowercased (IPv6 without brackets), never a port or a `/bits` range,
    and nothing when an entry already equals it.
  - zenius writes the list nowhere else. Removing an entry stays in
    about:config.
- **An address the page chose** (a link, a subresource) gets [Open it
  yourself] and ✕ only: allowing it from there would let a page reach a
  device. Its '?' says "It's on your local network, and this page tried to
  reach it; opening it yourself opens its home page in a tab of yours."
- **In a kept page** with the agent's writes, a refused load the page chose
  makes it load afresh, quietly, when the user acted just before; no pill.
- **When it goes:** with the tab's next document, on ✕, or after a button.
  It's announced when its tab is in view, and takes no focus.

**The page-code card** (`ui/pagecode.sys.mjs`; the input layer's glue). With
`zenius.agentTabs.pageCode` at "ask", the observe layer holds the agent's page
code on a site the user hasn't allowed and asks once per task and site
(`onPageCodeAsk`, `{space, browser, site}`; `space` is the task's record).
The tab of `browser` shows the pill `zenius-pagecode:<site>`, one per site
per task: "Allow the agent's code on
<site>?" (the host for https, else the whole site, never cut) with [Allow on
this site] and [Not now].
- **Allow on this site** calls the observe layer's `allowPageCodeSite(site, event,
  card)`, only on a trusted click on that button in that card
  (`#allowLocal`'s check), which writes the exact site to
  `zenius.agentTabs.pageCodeSites` once. Every card asking for that site
  goes. The card stays when the write didn't happen.
- **Not now** calls `declinePageCode(space, site)` and writes nothing; the
  task isn't asked again for that site.
- **When it goes:** after a button, when its task ends (`spaceFinished`, or
  a Stop or finish that leaves its tabs), or with its tab. Not with a new
  document: the ask isn't made again. It's announced when its tab is in
  view, and takes no focus.
- Its title wraps, and the buttons go under it when they don't fit beside
  it (`zenius-ux.css`, for this pill only).
- For others: `pageCodeCard(site, actions)` gives the pill's opts (the Mac
  look test), `siteLabel(site)` the site as the card names it, and
  `PAGE_CODE_NOTICE` the notice's prefix.

**The claim prompt.** When an agent claims a user's Space or an ended
task, the core's gate asks the user:
- The core sends `claimAsked {id, space, name, client, until}` in process
  (`emitLocal`). There's one pending ask per Space. `client` is the label
  the claim call gave, which the core sanitizes, or null. `until` is the
  call's timeout, Ego's 10 minutes by default.
- ZeniusUI shows "Agent request · denied in {t}", with zenius's own words
  first, "An agent asks to work in your Space “<name>”.", and only then
  the client's label, "It calls itself “<label>”.", in the same plain
  text. A steered agent mustn't pose as zenius or the browser. **Allow**
  (primary) and **Deny** go on the selected tab of every window. The
  prompt moves with the selection, takes no focus and selects nothing. Its
  buttons are chrome: only real clicks reach them, and they arm after 400
  ms.
- Both names are cleaned again here, as the core's runtime does
  (`plainText`): no Unicode Cc or Cf characters (an RLO would reverse the
  rest of the line, a zero-width one hides), no line or paragraph
  separators, whitespace collapsed, at most 40 and 60 code points. The
  Space's name is cleaned too: an ended task's name was the agent's, or
  its chat's title, which its agent gives too.
- A click calls `service.spaces.answerClaim(id, allow)`, and every
  window's prompt goes. The core's `claimSettled {id, verdict}` (allow,
  deny, timeout, gone) removes it too, and so does a second past `until`
  without either: nothing answers for the user.
- A window that opens while an ask waits shows it, from
  `service.spaces.pendingClaims()`.
- Notices count down in minutes from a minute up (`{t}` in the detail).

**Accessibility.**
- **Announcements.** Only the moments that need the user are announced.
  They go through Firefox's own `A11yUtils.announce({raw})`: an ARIA alert
  in the window the user was in last, since Firefox notes that JAWS ignores
  aria-live in its chrome. Nothing moves focus.
  - "Agent needs you in <task>, on <site>. The agent says: “<state text>”."
  - A permission or passkey handoff: "Agent paused in <task>, on <site>:
    page asks …"
  - The local-network pill, when its tab is in view: its title, host and
    whole small text.
  - A kept page the agent made, as the user goes to type there or after a
    refusal there, and "This page couldn't reload": the pill's text.
  - The claim prompt: "Agent request." and its sentence.
  - A task that finished on the tab the user is viewing: "Task finished:
    <task>. This tab closes when you leave it."
  - Never routine agent actions, an agent's close of one page, or a pill
    shown again for a new window or after a restart.
  - Moments that come together are heard together. The announcer keeps one
    label, which each announcement replaces, so announcements within
    `ANNOUNCE_MS` (300 ms) of the first go out as one, each in the order it
    came and a repeat dropped (four came within 27 ms). One that comes
    alone goes out that much later.
- **Pills** are groups named by their text, which a screen reader reads as
  the user Tabs to their buttons. As live regions they would be read
  twice.
  - VoiceOver reads a focused button's own name, not its group's. So each
    button is described by the pill's text (`aria-describedby`), countdown
    included. VoiceOver reads it after the button, as the button's hint.
    The button keeps its short name, for Voice Control.
  - The description is a hidden copy of the pill's name
    (`.zenius-card-desc`). It follows the countdown while the focus is
    elsewhere, so it's current when the user Tabs to a button.
  - While a button has the focus, the description changes at most every
    30 s (`DESC_FOCUSED_MS`), and catches up when the focus leaves. Gecko
    fires a description change on the focused button at each change, which
    a screen reader may read: every second of the takeover prompt's
    countdown.
  - Gecko computes it so (`a11y.test.mjs`, with the accessibility service
    on for that test only).
- **Keyboard.** A pill's buttons come after the page in the Tab order: Tab
  past the page's last element, or Shift+Tab from the address bar (F6 or
  Cmd/Ctrl+L first). This holds with macOS's default tab focus too
  (Keyboard navigation off). Enter and Space press them once they arm. The
  ✕ is a button named Dismiss. Focus in a pill opens its small text, '?'
  part included. The strip is in the sidebar's Tab order, and Enter opens
  the panel.
- **The panel's rows** are groups named after their tasks, so Open, Resume
  agent and Stop say which task they're for. For VoiceOver, each button and
  tab in a row is also described by the row, the Resume line under its
  buttons included (once a secret was typed: "Resume clears …" after the
  panel's Pause, "Resume agent clears …" in the user's hold). Close task
  keeps its title as its description, which says what it closes.
- **Right-to-left names.** Every name zenius puts into a string goes
  through `ui/text.sys.mjs`'s `isolate()`: task, Space and client names,
  state text and action labels, page titles and hosts.
  - `isolate()` wraps the name in FSI…PDI, as Fluent does. It first removes
    the name's own embeddings, overrides and isolates, and turns control
    characters into spaces.
  - Each part is isolated before the parts are joined.
  - The tag, a pseudo-element, uses `unicode-bidi: plaintext`.
- **Contrast.**
  - Muted pill text is 70 % ink: AA over a white or a black page, in both
    themes. The header status pill's inks are AA on their tints.
  - Under `prefers-contrast: more` (macOS's Increase contrast), pills are
    opaque with full-ink text and solid edges, and buttons and tags get
    edges.
  - Under `forced-colors` (Windows High Contrast only, untested here),
    edges take system colors and the state dots keep theirs.
- **Reduced motion**, as before: the cursor jumps, pills fade in, and
  nothing pulses.
- **Layouts** (`tests/ux/layouts.test.mjs`): single toolbar, multiple
  toolbars, collapsed, the sidebar on the right, compact mode, two windows
  and split view. 1.24 has no horizontal tabs.
  - Known gap: compact mode hides the sidebar, and the strip and the badge
    with it. A user there learns of a moment that needs them only from the
    OS notification, if they turned it on.
  - The sidebar never flashes: that would draw over the user's page
    (I1).

**Two windows** (`tests/ux/windows.test.mjs`; the core's "Windows: a page
is its sync id"). What the UI shows on a tab stays on the copy that holds
its page, the one the user sees:
- **On the core's `pageMoved`**, the pill, the cursor (`moveCursorTab`)
  and the takeover prompt (`Takeover.movePage`) move to `to`. The pill is
  drawn again there, so its buttons act in that window. The focus stays
  where it was (`removeNotice(…, {refocus: false})`).
- **Tabs that aren't pages** follow Zen's swap themselves: on
  `EndSwapDocShells`, which fires on both browsers, after a microtask. The
  pill of a close that waits for the user (`moveNotice`) goes to the copy
  Zen marks visible.
- **Claim prompts** stay per window, on each window's selected tab, so two
  copies of one tab each get one. An answer in any window removes them
  all.
- **The user's window.**
  - The tasks panel's Open, Take over and tab buttons watch the task in the
    panel's window, on its copy (`watch(rec, win, {tabId})`).
  - Zen then gives that copy the page, and no other window's view moves.
    A notification's click still opens the window that has the page.
- A kept page's pill shows on its live copy only (`liveCopy`).
- The takeover's record of the user's last key is keyed by the page's
  `browserId`. So `isUserUsing`, the clipboard's test for a copy the user
  made, follows the page too.

**Held calls.** The core, the SDK and the UI share these rules:

- **Which calls wait.**
  - The core's dispatcher passes the I3 gate before every gated call.
  - Mutating calls wait while the Space is paused (takeover prompt, the
    panel's Pause).
  - Reads (snapshot, info, url, `waitFor*`, events, `pages.list`) never
    wait. Like Ego, they still fail while the user has control.
- **Mid-action.** `ctx.gate()` passes the gate again for the call's own Space
  and returns the ms held. Pointer actions call it after `moveCursor()` and
  add the ms to their deadline.
- **Frames while held.** The runtime sends
  `{"id": N, "held": true, "reason": "paused"}`, then `{"id": N, "held":
  false}` on release, or just the final result or error. Every hold, the
  mid-action one included, sends its own pair.
  - Frames go only to requests whose frame has `"progress": true`. The SDK
    sets it. A client that takes the first frame with its `id` as the
    answer would otherwise carry on while the action is still held.
    Without the flag, the call is held silently.
- **Timeouts.**
  - Held time is left out of the method's timing: its clock starts at
    release.
  - The SDK stops that call's safety timer on `held: true` and restarts it
    in full on `held: false`. It ignores progress frames it doesn't know.
- **Connection closes while a call is held.** The call is dropped without
  running. It hasn't started, so "a disconnect cancels nothing that already
  started" still holds.
- **Control leaves the agent during the hold.**
  - Take over fails the call with `ZEN_TASK_SPACE_USER_IN_CONTROL` (`data:
    {space, reason}`).
  - Stop in the panel, or `finish`, fails it with `ZEN_TASK_SPACE_INACTIVE`.
  - A Space that's gone gives `ZEN_TASK_SPACE_NOT_FOUND`.

## Refs and locators

The input layer resolves `@N` targets and `loc=` locators through these
modules, so their exports stay stable.

**Refs, in the parent.** One registry per tab:

```js
import { Refs } from "chrome://userscripts/content/zenius/snapshot/refs.sys.mjs";

Refs.parse("@21");           // → 21; also "ref=21" and "21", as Ego's parseRef; anything else → null
Refs.resolve(browser, 21);   // → {refId, browsingContext, innerWindowId, localId, role, name}
Refs.markStale(browser, 21); // after content reported the node gone
```

- `resolve` throws `ZEN_REF_NOT_FOUND` ("Unknown ref: 21; take a new
  snapshot") for a number this tab never printed or has evicted, and
  `ZEN_REF_STALE` ("Stale ref: @21; take a new snapshot") once the ref is
  stale.
- A ref turns stale when its document goes away (navigation, reload, a
  replaced iframe) or the tab stops showing it (a page kept in the bfcache
  still has its document), when a `full_page` snapshot doesn't print it, or
  through `markStale`. A later snapshot that prints the same node revives it under
  the same number. Nothing re-matches by role and name.
- `browsingContext` is the ref's own frame, possibly an out-of-process
  iframe. Call `ctx.content(browsingContext, …)` with `{refId,
  innerWindowId, localId}` in the args.
- Numbers only grow within a tab. The registry keeps at most 10,000 stale
  refs per tab and goes away with the tab.

**Refs, in content.** In the ref's own frame:

```js
import { resolveRef } from "chrome://userscripts/content/zenius/content/snapshot/registry.sys.mjs";

const el = resolveRef(actor, { refId, innerWindowId, localId }); // Element (Xray view)
```

It throws `ZEN_REF_STALE` with the message above when the frame's document
changed or the node is gone: garbage-collected, out of the document, or
moved into another document (a frame's, another window's, a windowless
one). Call `Refs.markStale(browser, refId)` in the parent when it does.

`resolveRef(actor, ref, { detached: true })` also returns a node the page
took out of its document and may put back, as Ego's refs do (input-gaps
11). Only element actions and `dragAndDrop` pass it (`resolveTarget` in
`content/actions.sys.mjs`): they check `isConnected` themselves and retry
"element is not connected" until the node is back. A node moved into
another document is stale either way. A snapshot's `rootRef` and
`waitForSelector`'s probe keep the strict resolve.

A ref can resolve inside a UA widget: the `spinbutton` fields of a date or
time input (`<span class="datetime-edit-field">` in Gecko's datetimebox),
and a media element's controls (`<button id="playButton">`,
`<input type="range" id="volumeControl">`, … in its videocontrols). Their
`getRootNode()` is the host's UA shadow root. Hit testing there finds the
host (`<input>`, `<video>`), as page content would; `page.click` on a
media control plays, pauses and unmutes.

**Locators, roles and names, in content.** A small module, without the
snapshot walker:

```js
import { parseLocator, queryLocator, ariaRole, accessibleName } from
  "chrome://userscripts/content/zenius/content/snapshot/aria.sys.mjs";

parseLocator('role:button[name*="save"]');
// → {kind: "role", role: "button", name: "save", nameMode: "substring"}
//   {kind: "css", selector} | {kind: "href", href}; null if it isn't a locator
queryLocator(document, 'role:button[name="Save"]'); // → Element[] (string or parsed form)
ariaRole(element);       // → "button" | "link" | … | null
accessibleName(element); // → "Save"
```

- `queryLocator` searches one document and its open shadow roots, in Ego's
  order: the document's matches, then each open shadow root's, depth first.
  It doesn't cross frames: run it in each frame and add up the counts. It
  reaches what Ego's resolver reaches, so a locator that a snapshot printed
  matches exactly its node. An invalid selector throws
  `ZEN_INVALID_ARGUMENT`.
- Cost on the GitHub repository page (2,400 elements): `css:` 2–3 ms,
  `href:` 3–5 ms, `role:` 9–30 ms (accessible names dominate). The first
  call in a document also loads the scripts, about 10–20 ms.
- The locator text is what follows `loc=`:
  - `css:<selector>` is `querySelectorAll`. Hidden elements match; closed
    shadow roots don't.
  - `href:<value>` matches an `a[href]` whose resolved `pathname + search +
    hash`, or whose full `href`, equals the value.
  - `role:<role>[name="…"]` and `role:<role>[name*="…"]`. The name is a JSON
    string, a single-quoted string or bare text, as in Ego's
    `parseLocatorName`. Role matching follows Ego's accessibility-tree
    lookup:
    - Elements hidden from the accessibility tree never match.
    - Roles compare lower-cased, with `img` equal to `image`.
    - `name=` compares the accessible name exactly.
    - `name*=` matches a case-insensitive substring after collapsing
      whitespace on both sides.
- `ariaRole` gives the ARIA role, explicit or implicit (Playwright's
  `getAriaRole`). `accessibleName` follows accname 1.2 with Chromium's
  choices where browsers differ (Playwright's `getElementAccessibleName`),
  whitespace collapsed and trimmed.

## Navigation and observation

The observe layer's parent-side modules live in
`runtime/JS/zenius/observe/`.

**What runs with no task (I4).** `observe/setup.sys.mjs` installs
the observe layer's hooks once. The observers that also see the user's own
browsing run only while they have something of the agent's to watch
(`syncHooks`):

- `observe/network.sys.mjs`'s six HTTP topics and the downloads module's
  `blocked-automatic-download` run while a task has pages
  (`TASK_BROWSERS_KEY` isn't empty). The core's `publishAgentBrowsers`
  emits the local event `taskBrowsers` after each change, before a new
  page's first load. Turning the network observers off forgets the
  requests in flight, whose ends won't be seen, so a tab that joins a
  later task doesn't wait on them for network idle.
- `observe/dnsprefetch.sys.mjs`'s three `http-on-examine-*response`
  observers run while a task has pages. They add `X-DNS-Prefetch-Control:
  off` to each document and frame response that `requestScope` places in
  a task ("task" scope), fresh or from cache. A document fixes whether it
  prefetches when it's created, and a page can't read its document's
  response headers. `docShell.allowDNSPrefetch` can't do this: turning it
  off leaves the live document prefetching, and a cross-site load gets a
  new docShell with it on (measured 2026-11-20).
- `observe/navguard.sys.mjs`'s content policy (category `content-policy`,
  `@zenius/navguard-policy;1`) is registered under the same rule as the
  local network's observers below: while a task has pages or a page keeps
  the agent's code. It sees every document load in the browser.
- `observe/localnet.sys.mjs`'s `http-on-opening-request` and
  `http-on-modify-request`, and `observe/swbypass.sys.mjs`'s
  `http-on-opening-request`, also run while a page keeps the agent's code
  after its task (`hasAgentCodeMarks()`). `observe/agentcode.sys.mjs`
  drops a mark when its document is destroyed (`window-global-destroyed`,
  heard only while a mark exists) or its tab is gone, and tells the setup.
- `observe/audio.sys.mjs`'s `browsing-context-attached` runs while zenius
  keeps a page muted.
- `hookState()` reports these flags, for tests
  (`tests/observe/hooks.test.mjs`). In content,
  `content/refusals.sys.mjs` loads its text cap and media guard only
  when a task's page first needs them.

**The page gate.** `methods/navigation.sys.mjs` exports `pageGates =
[pageReadyGate, webContentGate]`. The core's dispatcher runs them after the
ownership gate for every `page.*` method. Each is a plain function: it
returns nothing when the page is ready, and a promise only when it must
wait. `webContentGate` is I5's (below).

- Methods it never holds or fails: `page.goto`, `page.reload`,
  `page.events`, `page.waitForURL`, `page.waitForLoadState`,
  `page.waitForEvent`, `page.acceptDialog` and `page.dismissDialog`.
  Waiters among them must be armed before the next frame's action runs.
- `page.url`, `page.title` and `page.info` wait for a pending navigation
  like the rest, but an open dialog doesn't fail them.
- While a JavaScript dialog is open in the tab, it throws
  `ZEN_PAGE_DIALOG_OPENED` at once, with Ego's message and the dialog in
  `data.dialog`. Not for `page.mouse.*` and `page.keyboard.*`: Ego drops
  raw input silently while a dialog is open, so their handler should check
  `currentDialog(browser)` and return without sending.
- While a top-level navigation is pending (started, not yet committed), it
  waits for that navigation to commit or end, for at most
  `params.responseTimeout` ms (the SDK sends Ego's
  `EGO_BROWSER_RESPONSE_TIMEOUT_MS`; default 15000). Then it stops the
  navigation and throws `ZEN_PAGE_UNRESPONSIVE` with Ego's message and
  `data: {stopped: true, currentUrl, method, waitedMs}`; for
  `page.evaluate`, `ZEN_PAGE_EVALUATION_TIMED_OUT` with `data.stopped`.
  Gecko keeps the old document responsive meanwhile, so without this wait a
  call would act on a document that is about to go away.
- `page.waitForFunction` and `page.waitForSelector` don't wait for a pending
  navigation: they poll whatever document the tab shows, and follow it
  through the commit, within their own timeout.
  - waitForFunction's poll treats a throw as not yet in two places. The
    content loop does while `document.readyState` is `"loading"`. The parent
    does while the tracker has a navigation pending. That covers a results
    page that has no body yet.
  - After a navigation, the next document's first poll waits `polling` ms
    (`delayMs`), the same cadence as Ego.

**Dialogs, for action receipts.** Dialogs in agent tabs never show UI: no
tab-modal dialog, no focus change, no tab switch. The page stays blocked in
`alert()`, `confirm()` or `prompt()` until the agent answers. The exception
is a dialog of a document that isn't web content (`notWebContent`, such as
an add-on's frame), which is never the agent's. While the user can't see
the tab (`isBrowserVisible`), `takeOver` dismisses it unseen. When they
can, it goes to Firefox's own UI for the user, and `currentDialog` never
reports it.

Firefox's own questions about what a page did come the same way, as a
`confirmEx` no page can open (an insecure form submission, a form sent
again on a reload). `takeOver` answers them Cancel at once in a tab the
agent drives and reports `browserConfirmation` with Firefox's text
(`reportRefused`, so an action's receipt has it). A navigation that waits
for a commit also wakes on it (`watchRefusals(browser).first(kind)`), since
a reload the question stopped never starts.

```js
import { watchDialogs, currentDialog } from "chrome://userscripts/content/zenius/observe/dialogs.sys.mjs";

const w = watchDialogs(browser);           // before the action
const call = ctx.content(bc, "actions#click", args);
call.catch(() => {});                      // it may settle long after
try {
  await Promise.race([call, w.opened]);    // a dialog ends the action early
} finally {
  const dialog = w.stop();                 // {type, message, defaultPrompt?, url} or null
  if (dialog) receipt.dialog = dialog;
}
currentDialog(browser);                    // the open dialog, or null
```

- `type` is `alert`, `confirm`, `prompt` or `beforeunload`; `defaultPrompt`
  is there for `prompt` only; `url` is the document that opened it. This is
  Ego's dialog object.
- A content call that opened a dialog doesn't return until the agent
  answers it, so race it against `w.opened` rather than awaiting it.
- `answerDialog(browser, accept, promptText?)` answers it (what
  `page.acceptDialog` and `page.dismissDialog` call); false when none is
  open.
- **For the UI, at takeover:** `releaseDialog(browser)` hands the open
  dialog to Firefox's own prompt UI, so the user who takes over sees it
  instead of a page that looks frozen. It returns false when none is open;
  the agent no longer sees the dialog afterwards. Firefox flags the tab for
  attention, and a `beforeunload` prompt also selects its tab
  (tabbrowser's `DOMWillOpenModalDialog` rule). Dialogs that open once the
  user has control aren't intercepted at all.

**Navigation state, in the parent.**

```js
import { trackerFor } from "chrome://userscripts/content/zenius/observe/navtracker.sys.mjs";

const nav = trackerFor(browser);
nav.pending;                  // null, or {url, startedAt, ours} while a navigation hasn't committed
nav.listen(event => {});      // {type: "start" | "commit" | "sameDocument" | "stop", ...}; returns an unsubscribe
await nav.waitUntilSettled(ms); // true once nothing is pending
```

Actions that may navigate, like a click on a link, don't need to wait: the
gate holds the next call until the new document has committed.

A goto to the URL the tab shows with another fragment, or the same one
again, stays in the document, as in Chromium. Gecko reports only
`sameDocument` for it, and that ends the navigation goto marked pending
(`nav.markPending(url, {reload})`), so the next call doesn't wait for a
commit. A data: page's reload loads its URL the same way, so with a
fragment it scrolls and doesn't load the page again.

A tracker belongs to the page, not to a `<browser>`: `trackerFor` and
`peekTracker` key it by `browser.browserId`. When Zen's window sync moves
the page's docShell to another window's copy of its tab, the browserId,
the BrowsingContext and its web progress go too. So the same tracker goes
on hearing the page, and `nav.browser` is the copy that holds the page
now. Pass any copy's `<browser>` that holds the page (`pages.tabFor`).
`page.goto(url, {waitUntil: "commit"})` also waits, at most 250 ms, for the
first chunk to be parsed, as Chromium hands it over with the commit. Gecko
doesn't parse a document whose charset isn't declared before 1024 bytes or
its end.

**Downloads.** A download started from an agent tab is staged in zenius's
own folder, with no downloads panel, no toolbar animation and nothing in
`~/Downloads` or history. Once finished, it moves into the working folder
(below). `page.waitForEvent("download")` returns it, and `download.path`
names the moved file.

- **The staging folder is under the profile:** `<profile>/zenius-downloads`,
  0700, with each download in a folder of its own inside (`d<random>`,
  0700).
  - The browser writes downloads outside any agent's sandbox, so the whole
    path must be out of the agent's reach until the file is finished and
    checked.
  - The temp folder isn't. A sandboxed CLI may write it (Codex's
    workspace-write can), and a link put in place of a folder there has the
    browser write a site's bytes wherever the link points. A link there
    also has the move take a file from outside into the working folder, or
    the cleanup delete outside (the snapshot layer's
    `tests/snapshot/tools/staging-probe.mjs`).
  - No sandboxed CLI writes the profile. The input layer's uploads live beside
    the downloads, in `<profile>/zenius-uploads`.
- **Each start makes the folder afresh** (`remakeDownloadRoot`): the last
  run's folder goes whole, then the new one is made exclusively
  (`ignoreExisting: false`).
- **Every top context of an agent tab gets the folder.** `prepareBrowser`
  sets `downloadFolderOverride` at each gated call.
  - A cross-site load can replace the tab's top BrowsingContext (Gecko
    160's `fission.bfcacheInParent`), and the new one starts with no
    override: `CanonicalBrowsingContext::ReplacedBy` doesn't carry it.
  - A download the new page started by itself (an interstitial, a meta
    refresh) then had Gecko's temporary file in its default folder, the
    user's Downloads.
  - So `contextAttached` sets the override as an agent tab's new top
    context attaches, before its first load. It does the same for a new
    tab an agent tab opened. It listens to `browsing-context-attached`
    only while a task has pages (I4), and `prepareBrowser` records the
    tab's browserId for a replacement it can't yet see as an agent tab.
  - The prompt fails closed for anything that misses. When the launcher's
    file (Gecko's temporary one) isn't directly in the root, the download
    is refused before Gecko moves that file or writes on through it. The
    file is removed, the tab gets the override again, and the agent is
    told "the browser began it outside the folder zenius keeps downloads
    in".
- **Every remove unlinks a link and never follows one.** `IOUtils.remove`
  is `nsIFile::Remove`, which looks at each entry with lstat, inside a
  recursive remove too. `discard` removes only a folder directly in the
  root, and only while the root is still zenius's own (`removeOwnFolder`).
  `deleteDownload` removes that, and the moved file in the working folder,
  not recursively: a link in its place is unlinked, and a folder there
  stays.
- **Old roots in the temp folder** (`zenius-downloads-<profile hash>`, `-1`,
  …, from before 2026-11-21) stay there, for install.sh's uninstall (its
  `rm -rf` doesn't follow links) and the system's temp cleanup. zenius never
  removes or moves them.
  - Removing one, in place or after moving it into the profile, recurses
    through folders that an agent which writes the temp folder, or is
    already inside one, can still change. `nsLocalFile::Remove` checks a
    folder with lstat, then opens it by path, so a folder swapped for a link
    in between has the link's target emptied.
  - Removing only their plain files has the same flaw: each is reached
    through a folder that can be swapped.
  - `sweepDownloadLeftovers` touches only the root: it removes what no
    download holds. Tests and the snapshot layer's staging-probe call it.
- **Backstop checks:** a folder or file is zenius's own when lstat finds no
  link in its place and the path resolves to the one zenius made
  (`notOwn`), so a link above it fails too. The checks run at four points:
  - `targetFile`, just before the browser gets the path: the root, the new
    folder (made exclusively), and nothing yet where the file or its
    `.part` goes;
  - `register`, when Gecko's transfer joins;
  - when the download succeeds;
  - just before the move, through `finishedFile(entry)`.

  A failed check refuses the download (`download` refusal kind, "the folder
  it keeps downloads in had changed …") and removes what zenius can without
  following a link.
  - When the root itself was swapped, Gecko's own temporary file has
    already been made in the link's target. It is made exclusively under a
    random name, and Gecko's cancel keeps it once the response has ended,
    so the refusal removes it by the launcher's `targetFile`.
  - These checks only narrow a race: a path can't be checked and used in
    one step. The profile's placement is the fix.

**The working folder** (`modules/workingfolder.sys.mjs`): where finished
downloads go, and where the agent's scripts read, write and delete files.
The installers set it, and the sandboxed launcher grants it read-write.

- **Where it comes from,** read once per start (`loadWorkingFolder`; tests
  on a dev profile call `reloadWorkingFolder`):
  - on a dev profile, pref `zenius.dev.workingFolder`, which
    `scripts/zen-dev.sh` sets (and passes to Zen as `ZENIUS_WORKING_DIR`),
    never the config, so no dev or test run reaches the user's folder. It
    keeps the config line's rule below, a `..` part included: zen-dev.sh
    refuses a working folder that doesn't, the runtime such a pref, and the
    plain CLI a `ZENIUS_WORKING_DIR` with a `..` part;
  - else `<zenius home>/config.json`, by the shell's line rule
    (`configuredFolder`): exactly one `"workingFolder": "<absolute path>"`
    line, with no double quote, backslash or control character in the
    path, no `..` part, and an optional comma. A file that doesn't match is
    refused, never read another way. After a link, `..` leads to the
    target's parent for the kernel but drops the link's name for
    `path.resolve`, so the readers would name two folders: the launcher,
    the runtime and the SDK refuse one, and the installers refuse one
    given or stored (`wf_dotdot`). The installers store the path resolved
    (`wf_tidy`), as the SDK spells the paths it returns: one slash between
    parts, no `.` part, and none at the end, which never changes the
    folder;
  - with no config file, `~/zenius-files`, but only while the zenius home
    is `~/.zenius` by real path. A zenius home moved elsewhere has no
    default.

  `workingFolder()` is null until `loadWorkingFolder` has read it, and
  `{error}` when there's none to use. Then every download is refused with
  that reason (`noFolderRefusal`), and the sidebar shows it.
- **The rules** are `scripts/working-folder.sh`'s (`whyNot`), with Zen's own
  profile and app among the folders it may neither hold nor be inside, and
  `/run/user/<uid>`. `tests/fixtures/working-folder.json` holds the cases
  every reader runs: the installers' suites, the launcher's
  (`tests/security`) and the runtime's (`tests/core/workingfolder.test.mjs`).
  - A `.git` counts as git takes it (`gitFound`). An empty folder there (a
    real one, not a link, that can be listed) is no repository, and the
    walk above goes on past it; Codex's sandbox on Linux makes one in each
    folder its commands may write. Anything else at `.git` counts.
  - A missing folder is fine while its parent is there: the first move
    makes it, 0700.
- **The move** (`moveFinished`). Gecko marks a finished file (its mode, and
  on macOS its quarantine and where it came from) in `downloadDone`, just
  after the change that says it succeeded. So the move waits for
  `whenSucceeded`, 5 s at most. (`holdMoves` holds every move until a
  promise settles, for tests.) Then:
  - `finishedFile(entry)` checks the staged file is still zenius's own;
  - `makeWorkingFolder` makes the folder if it's missing, and checks it's
    still a folder that resolves where it did at the start;
  - the file gets mode 0600, and its name is Gecko's unique one for that
    folder (`DownloadPaths.createNiceUniqueFile`, made exclusively), so
    nothing there is replaced;
  - `renameTo` replaces only that empty file, keeps the file's mode and
    marks, and never follows a link put in its place;
  - on another volume, where `renameTo` fails with
    `NS_ERROR_FILE_ACCESS_DENIED`, the empty file goes and the copy is made
    exclusively in its place (`PR_EXCL`), so a link put there fails it
    rather than being written through. On macOS it gets the quarantine and
    where-from marks (`copyMarks`); a copy without them is removed, a link
    in its place unlinked;
  - the staging folder goes.

  A move that fails fails the download (`entry.refusal`: "zenius couldn't
  move the download … into the working folder (…), so it removed the
  file") and reports a `download` refusal.
- **Forgetting keeps the file.** `forgetDownload` runs when the download's
  connection closes (`claimDownload`), its task finishes
  (`deleteTaskDownloads` at `spaceFinished`), or its tab is gone
  (`sweepDownloads`). It cancels one still running and removes its staging
  folder. A finished one stays in the working folder: it's the user's.
  `download.delete` (`deleteDownload`) deletes it there.
- **What a client hears.** `onDownloadEvent` gives each download's start
  (`register`) and its one end: `finished` once `moveFinished` has put the
  file in the working folder, or `failed` with `failureOf`'s text (Gecko's
  failure or cancel, from the download's `onchange`; a refusal of a running
  one, `refused` with its entry; or a failed move), or with `deleted` when
  `deleteDownload` came before the move. `entry.told` keeps it to one end.
  A refusal at the start, which has no entry, is told as a failure with an
  id of its own (`refused-<n>`). `observe/setup.sys.mjs` emits each one in
  a task's page as the service's `download` event.
- **The user's downloads.** A download that starts while its tab shows a
  sign-in result is the user's, as that page is (setup's `isUsers`). It's
  decided once, as it starts (`entry.users`), since by its end the tab may
  show another page. Nothing tells the agent of it: no `page.waitForEvent`
  wait, `Page.downloadWillBegin`, `Zenius.refused`, receipt or event. Its
  file still lands in the working folder.

**Download caps.** `observe/downloads.sys.mjs` counts a task's live
downloads and their `currentBytes` (`taskDownloads(spaceId)`). It checks a
new download when it joins (`register`: refused, it is discarded and never
announced) and every change while it runs (refused, it stays with
`entry.refusal`, which `failureOf` reports). `discard` cancels and finalizes
with `removePartialData`, then removes the download's own folder in the
root, nothing else (`removeOwnFolder`). `deleteTaskDownloads(spaceId)` runs at
`spaceFinished`. Firefox's `blocked-automatic-download` is observed after the
downloads module's own observer is registered (ours goes in only once the
list exists, while a task has pages), so ours runs first; it marks
the next `DownloadSpamProtection.update()` for that window and site to be
skipped, so an agent tab's blocked download never opens the user's panel.

**Event buffers.** `observe/events.sys.mjs` keeps each agent page's
`page.events()`: `pushEvent(browserId, method, params)` copies `params`
through `capText` (`observe/textcap.sys.mjs`, usable in content too). That
cuts the text and marks the event `truncated`. The buffer holds 10000 events
and 1 MiB, oldest out first. `sweepEvents(keep)` runs at `pageClosed` and
`spaceFinished` and keeps only tabs zenius still manages, and
`bufferedEvents(browserId)` reports a buffer's size. Content modules that
forward page text (the console, refusals) cut it before it leaves the
page's process. `cut()` copies what it keeps: a SpiderMonkey `slice()` of a
long string keeps the whole string alive.

**The agent's JavaScript and control (I3).** A method that runs agent
JavaScript in a page gates as `mutate`, so a pause holds it. While it runs,
`watchControl(rec)` from `observe/control.sys.mjs` resolves `lost` when the
agent loses the Space: `{paused: true}`, or `{error}` with the gate's error.
`stoppedError(lost, rec, method)` turns either into the error to throw.
`page.waitForFunction` cancels its content poll (`evaluate#cancelWait`) and
holds; `page.evaluate` fails and stops a script still running.

**Stopping the page's own script.** `methods/observe.sys.mjs`'s
`stopUntilAnswered(ctx, browser)` stops a busy tab's script with Gecko's
stop for a navigation (`maybeCancelContentJSExecution`, which
`stopPageScript` sends once). It sends the stop again every 1 ms until the
page answers, for at most 5 s.

- Gecko acts on a stop only when the interrupt it asks for finds the page's
  own code running. Chrome code or a sandbox passes it over and leaves it
  waiting. Such code includes zenius's guards, where a page that makes
  frames in a loop spends most of its time.
- So zenius's code mustn't run last before the page's own goes on. Gecko
  makes a src-less frame's first document inside the call that made the
  frame, and fires its load and pageshow there: a zenius listener on them
  leaves the loop's page code no time of its own after it. The media guard's
  bfcache catch-up was one, on every document, and under load no stop in
  5 s ended such a loop (`tests/observe/pagestop.test.mjs` checks for
  listeners there).
- Once the page answers, one more stop, with epoch 0, takes the place of any
  stop still waiting. The page never acts on that one. A stop left waiting
  would end whatever script of the page's the next interrupt finds, even on
  a page the tab shows later, since zenius's epochs are above every
  navigation's.
- `page.evaluate`'s recovery waits 500 ms for the page to answer. A
  Space's lost control doesn't wait. The stops go on either way.
- A content process keeps one waiting stop. While zenius's stops go on, one
  can replace a stop Gecko sent for another tab of the same process, where
  the user is leaving a busy page. A task's tab can share a process with the
  user's own tabs of its site. Each stop names its tab, so zenius's never
  ends another tab's script. The user's navigation then waits as it would
  without Gecko's stop, until the page's script yields or the user stops it
  from Gecko's slow-script notice. Their next navigation after zenius's
  stops end gets its stop as usual.

**Agents stay in web content (SPEC §3.9 I5).** `observe/webcontent.sys.mjs`
holds the rules; use it rather than your own checks:

- An agent's load: `checkAgentLoad(uri, method)` throws
  `ZEN_URL_NOT_ALLOWED` unless the URL is `http:`, `https:`, `data:`,
  `blob:` or `about:blank`; then load with `agentLoadOptions(uri, browser)`
  (`{triggeringPrincipal, loadFlags}`), never the system principal.
  The observe layer's `navigate()` does both; the core's restore of a tab
  (resolvePage) is the next caller.
- The page's document: `webContentGate` refuses every method that the
  dispatch gives the page gates, unless its declared I5 class (`ctx.i5`) is
  `outside` (goto, reload, url, info, events and the navigation and event
  waits). It refuses with `ZEN_PAGE_NOT_WEB_CONTENT`, by principal, URL and
  process (`notWebContent(wgp)`), before the handler runs. A ctx without a
  class goes by `OUTSIDE_DOCUMENT`, the same names.
- Frames: the core's `ctx.content` calls `checkContentCall(method, bc, i5)`
  first, with the method's declared class. Every class but `outside` and
  `dev` is checked, unknown ones included, so a document method's call to an
  add-on's or error page's frame rejects with the same code
  (`data.frame: true`). Without a class it goes by `actsInDocument(method)`.
  Content code that walks into a same-process frame's document itself
  skips it unless `isWebDocument(doc)`: the snapshot layer's `frameContent` and
  the input layer's `contextsFrom` do. Do the same in any new frame walk.
- Screenshots: `checkPaintable(method, browser, label)` refuses a page
  that holds the browser's own frame, shown or hidden. It returns the
  outermost add-on frames. `paintPage` (methods/observe.sys.mjs), which takes
  the picture for `page.screenshot` and `page.look`, refuses it when there
  are any, unless `setAddonPaintOver(true)`, off until the first update: then
  it paints over them in gray.
  - It asks the control gate again right before each paint, and once it's
    painted (I3): when the user takes over while the call runs, the call ends
    with `ZEN_TASK_SPACE_USER_IN_CONTROL`, and no picture shows their turn.
  - Content's `nav#frameBoxes({border, content})` gives each frame's box in
    the document that holds it, with that document's viewport size and
    scroll. A content box comes with the part of the frame that shows there
    (`shown`), to which `page.look` cuts an element in it.
  - `addonAreas` maps an add-on frame's border box up through the frames
    that hold it, by offset and scale; a rotated, skewed or flipped frame
    gives its whole box. Screen coordinates can't do it: in a cross-site
    frame's process, `mozInnerScreenX` and `toScreenRect` leave out the
    frame's offset in the page (headless, Gecko 160).
  - The frames are placed before, during and after the paint. A shot counts
    only when all three agree; otherwise it tries again, three times in
    all, then refuses. With no add-on frame there is no extra call.
- Files: no method takes a path or writes or reads a file an agent names.
  Send and return bytes (base64), and let the SDK write them.
- Doctor: `i5Status(service.i5Hooks())` computes `browser.health`'s `i5`.
  `loads` comes from `LOADABLE`, and `pageGate` checks that
  `webContentGate` is among the service's page gates. For `contentGate`,
  `ctx.content` (as `page.click` gets it) must refuse the browser window's
  own document before sending anything. For `refuses`, `checkAgentLoad`
  must refuse `about:config` and `file:///`, and `notWebContent` the
  browser window's document. A new I5 check belongs in it too.

**Refused surfaces.** Firefox UI an agent page may not open (over the
user's view, outside the browser, or into the OS) is refused, and the agent
is told: a `Zenius.refused` event `{kind, message, url}` in `page.events()`,
and `refused: [{kind, message}]` in the receipt of the action that caused
it. PROTOCOL.md lists the kinds, and the I1/I4 sweep
(`tests/observe/vectors/sweep.mjs`) tries every surface. Where each refusal
lives:

- `observe/refusals.sys.mjs`, in the parent: print, HTTP sign-in, external
  apps, `.xpi` installs (amContentHandler), the pop-up-blocked bar
  (PopupAndRedirectBlockingParent), `registerProtocolHandler`
  (WebProtocolHandlerRegistrar), and backstops in the DOMFullscreen and
  PointerLock parent actors.
- `content/refusals.sys.mjs`, in each agent document before its scripts
  (the core's `installPageGuards` calls `installRefusalGuards`): fullscreen,
  pointer lock, wake lock, speech, share. The page sees native-looking
  functions that check per call, so a tab handed to the user works as
  usual. A tab that becomes the agent's with its page already loaded
  (adopted, or handed back) gets them in every frame then, through the core's
  `installGuards`. Content refusals reach the parent as the `observe.refused`
  content event. The sound notice hears media start from the media guard
  (`content/media.sys.mjs`), which also hears elements in shadow trees and
  elements never put in the document (`new Audio()`).
  - The site's storage (`serviceWorker`, `cacheStorage`) is refused in
    every document of a task's page, whoever holds it (`isAgentTaskPage`,
    not `isAgentDriven`).
  - It also covers a popup a task's page opens, from its first document,
    before the parent routes it. `isTaskPopup(bc)` keeps the popup's
    opener as it was then, and the core's actor calls
    `installRefusalGuards` for such a popup's documents at
    `DOMWindowCreated`.
  - Workers: once per content process, an `nsIWorkerDebuggerManager`
    listener holds each new worker a task's page starts (dedicated, nested
    or shared) with `setDebuggerReady(false)`. It runs
    `content/workerguard.js` in the worker's debugger global, which puts
    the same refusals in the worker's realm through the Debugger API and
    reports each one through a breakpoint. Then it lets the worker run. A
    worker whose guard fails stays held.
    - A dedicated worker the agent's world starts makes its page written
      (`noteWorkerStart`). The listener hears of a worker while its
      constructor runs, so the nearest content frame on the stack shows
      whose code called it. The world's own Worker counts the write
      itself, but the native hook never sees a DOM constructor that runs
      through an Xray, so this also covers a native constructor the
      world's code got past ours. A worker the page's own code starts is
      the page's, even from a handler the agent's click ran.
  - Shared workers: in a task's page, the SharedWorker constructor adds
    `#zenius-agent` to the script URL, so Gecko starts a worker of the
    task's own, never one the user's tabs share. The marked URL is how the
    listener knows the worker. The constructor's trap is chrome code: it
    reads the URL once, in chrome (`asString`), and hands that one string
    to both the check and the native, so an object whose text the check
    can't read as a URL can't reach the native unmarked.
  - BroadcastChannel: `guardBroadcastChannels`, in the same guards, makes
    the constructor a Proxy with a chrome trap, as for SharedWorker. It
    appends `\0zenius-<scope>` to the channel's name, and a getter made in
    chrome gives the page and the agent's worlds their own names back.
    - The scope (`channelScope`) is `task-<space id>` for a task's page,
      its frames and a popup on its way: the first top in its opener chain
      that `TASK_SPACES_KEY` lists. A document that keeps the agent's code
      after its task gets `agent`.
    - `TASK_SPACES_KEY` is a Map, browserId → space id. observe/setup.sys.mjs
      publishes it on each `taskBrowsers` event, right after the core
      flushes `TASK_BROWSERS_KEY`, so it's there before a new page's first
      load.
    - The prototype's `name` getter strips the suffix, and
      `prototype.constructor` is the wrapper.
    - Workers: `guardWorker` posts the wrapper's source and the owner's
      scope to workerguard.js right after `initialize`. The debugger global
      installs it in the worker's realm before it reports ready, so a
      worker stays held until its channels are scoped. A shared worker
      gets `agent`, since pages of several tasks may share it.
  - The user's devices and location (`deviceAccess`): `guardDevices`, in
    the same guards, in every page of the task (`isAgentTaskPage`). It
    reads two rules at each call:
    - `devices`: the agent drives the page (or, for a popup not yet the
      task's, its opener), or the page shows evidence.
    - `prompts`: evidence.

    `devices` covers MediaDevices' getUserMedia, getDisplayMedia,
    selectAudioOutput and enumerateDevices, Navigator's mozGetUserMedia
    and SpeechRecognition's start. `prompts` covers Navigator's
    requestMIDIAccess and Geolocation's getCurrentPosition and
    watchPosition. All are replaced before the page's scripts, so a
    refused request reaches neither MediaManager nor the geolocation
    service. The parent's permission UI would be too late: when a site has
    a grant, WebRTCParent's `checkOSPermission` asks macOS before any
    prompt of Firefox's. A refusal's message says why: the agent drives,
    or the evidence, by its first reason (`evidenceWords`). `tests/observe-vectors/devices.test.mjs` counts
    WebRTCParent's `webrtc:Request` messages and the network provider's
    `watch()` calls. Each report also carries `api` and `asked` (PROTOCOL),
    for the UI's card in a kept page.
  - Notifications (`notification`): `guardNotifications`, on evidence.
    The Notification constructor becomes a Proxy with a chrome trap, as
    for SharedWorker, which gives a fake made in chrome
    (`fakeNotification`) that fires `error`.
    `ServiceWorkerRegistration.prototype.showNotification` rejects.
    workerguard.js has a fake of its own for workers (`FAKE_NOTIFICATION`),
    and a test compares the two fakes' fields. In workers it holds for the task's whole life: a worker
    can't read the hold or the evidence (a known residual). The UI's guard
    (`ui/systemui/ZeniusSystemUiChild.sys.mjs`) installs after it at
    DOMWindowCreated and wraps it: while the agent
    drives a page with the site's grant, theirs answers first.
  - WebRTC (`localNetwork`): `guardPeerConnections` makes RTCPeerConnection
    a Proxy whose construct throws NotAllowedError by the `devices` rule
    (Zen has no moz- or webkit- alias). WebRTC's own list of the browser's peer connections
    (`WebrtcGlobalInformation.getStatsHistoryPcIds`) is the test's counter.
  - The four constructor guards (Notification, RTCPeerConnection,
    SharedWorker and BroadcastChannel) are made in chrome as the document
    is created (`wrapInPage`): the page's own Proxy over the native, a
    handler made with the page's `Object.create(null)`, and an exported
    chrome function as its construct trap. A trap gets the caller's realm
    (`caller`): its TypeError through the Xray, and the native's
    construction from chrome on the waived target, so the native's errors
    are the page's own. No realm the page reaches holds anything a trap
    looks up. The agent's worlds get the same, made from each world's own
    Proxy and Object before any of its code runs (`guardedIn`,
    `mirrorTrap`), with a `caller` that constructs from the world's realm
    (`callerIn`): an error made in chrome reaches a world as an
    InvalidStateError, and one made in the page's realm with a message the
    world can't read.
  - Failing closed (`failClosed`). A page can spend its stack and then make
    a same-origin frame, whose guards install inside its `appendChild`.
    Chrome gets more of the stack than the page's own code, so where the
    page can still make a frame, the install goes in. An install can still
    fail, with an error, or when Gecko stops it in a content process that
    is shutting down.
    - When a guard's install fails, or anything before it, the constructor
      refuses instead. It's the page's own Proxy over the
      native, built in chrome with no script, whose construct trap throws
      the error a blocked call gives, and `prototype.constructor` is set to
      it. The agent's worlds get the same (`mirrorRefusal`).
    - If even that can't go in, the install's end takes the document out
      of reach before the page's call returns. A frame's element is removed
      through an Xray, on chrome's stack limit; a popup is closed. A tab's
      own document keeps the native.
    - Each failure is logged with its cause (the page's stack, Gecko
      stopping the script, or the error) and sent as `observe.guardFailed`.
      The parent logs it and keeps the last 32 (`noteGuardFailure`,
      `recentGuardFailures` in `observe/refusals.sys.mjs`).
    - The integer preferences `zenius.test.failPageGuard.<name>` make a
      guard fail, for `tests/observe/guardfailclosed.test.mjs`.
  - The agent's worlds take a new document's guards in steps of zenius's
    own (`adopt` in `content/agentworld.sys.mjs`, run through
    `asOwnStep`). The world's native hook ends only the agent's code
    (`ownStep`), so a page whose one turn runs past the world's limit for
    code outside a call (`IDLE_LIMIT_MS`, 1 s) can't cut a new frame's
    guards short. The adopter's descriptors have no prototype, so the
    agent's code can't break them by changing the world's built-ins.
    Neither do the Proxy handlers the world makes, nor the page guards'
    (made in chrome with `Object.create(null)`, in the page and in each
    world), nor the worker guard's in a worker's realm. A handler with a
    prototype inherits each trap it lacks from the realm's
    Object.prototype, and the engine hands a trap the native behind the
    guard. The agent's code can put a trap there in its world, and a
    worker's own script in its realm.
    The
    actor hands a new document to the worlds last, after every page-side
    guard (`adoptLast` in `actors/ZeniusChild.sys.mjs`), so a step of
    theirs cut short could cost only the worlds' view of it. The test-only
    `zenius.test.cutOwnSteps` brings the hook's cut back to show that.
- **The local network.** `observe/localnet.sys.mjs` cancels a task page's
  requests to private and link-local addresses and `.local` names, unless
  the host is in `zenius.agentTabs.allowPrivateNetworks`
  (`refusedReason(host, list)`).
  - It runs at `http-on-opening-request`, before the channel looks the
    host up or connects, and at `http-on-modify-request` for a redirect's
    next channel, which the first topic skips. The status is
    `NS_ERROR_LOCAL_NETWORK_ACCESS_DENIED`.
  - A request is the task's when its browsing context's tab is in the
    task set (`TASK_BROWSERS_KEY`), or a popup's whose opener chain
    (`opener`, `crossGroupOpener`) reaches one.
  - A request with no browsing context is the task's when it carries a
    task worker's mark (`taskWorkerMark(channel)`). The mark sits in the
    fragment of its loading principal's URL, which Gecko makes from the
    worker's URL. A worker script load carries it in its own URL.
    `requestScope` then gives `{browser: null, scope, mark}`. Such
    requests come from a task's shared worker (`content/refusals.sys.mjs`
    marks its URL) and from the workers it starts from a URL
    (`content/workerguard.js` marks theirs). Their refusal is told on a
    tab that `browserOfMark(mark)` finds (observe/setup.sys.mjs: the
    task's space in `TASK_SPACES_KEY`, or the hold in `HELD_PAGES_KEY`),
    or not told when none is open.
  - A blob worker's request names no tab and carries no mark: Gecko gives a
    blob worker its origin's principal, with no path, whichever code made
    the blob (`blobWorkerSite(channel)`; measured for the page's code, the
    agent's world and a worker). While a task's tab, or a tab whose top
    document holds the agent's code, has a document of that origin
    (setup's `taskTabShowing`), such a request is the task's for this
    refusal, told on that tab as "A blob shared worker of this site tried
    to reach …".
    - **The I4 cost** (accepted on 2026-11-21): meanwhile the
      user's own blob shared workers on that site lose the local network
      too. A public site's blob shared worker asking for a private address
      is rare and suspect.
    - A task's `data:` shared worker is refused in the page
      (`guardSharedWorkers`, SecurityError, `localNetwork`). Its origin is
      opaque, so its requests name no tab, mark or site.
  - Hosts are read as nsIURI writes them: IPv4 normalized to dotted quad
    and IPv6 in lower case. IPv4-mapped IPv6 counts as its IPv4.
  - `agentLoadRefusal(uri)` is page.goto's check before loading.
  - After a task, `requestScope(channel, {isTask, isAgentCode})` also
    counts a tab whose top document ran the agent's code ("agentCode",
    `agentCodeDocument`). There a top-level load with the system principal
    (the user's address bar, `typedTopLoad(channel)`) goes through.
  - **The site's service worker.** `observe/swbypass.sys.mjs` sets
    `LOAD_BYPASS_SERVICE_WORKER` at `http-on-opening-request` on every
    request `requestScope` places, but not on the user's typed load in an
    agentCode tab. That includes requests with no tab that carry
    `content/refusals.sys.mjs`'s mark (`zenius-agent`, `zenius-task-…`,
    `zenius-held-…`; `taskWorkerMark` above). For the script load of a
    task page's shared worker, the mark is in its URL's fragment. For
    every later request of that worker, or of a worker under it, the mark
    is in the fragment of the loading principal's URL, which Gecko makes
    from the worker's URL (measured on 160:
    `http://…/shared-nest.js#zenius-task-2`). So such a
    worker starts uncontrolled, and its requests skip the site's worker
    even after a claim. `content/workerguard.js` puts the mark in the URL
    of each worker such a worker starts from a URL (`workerMark`, sent
    with the channel scope), and the bypass also reads the mark from a
    worker script's own URL. The wrapper reads the worker's URL only when
    the worker starts another: read before the worker's script has
    loaded, `location` is empty, and stays empty (measured). A blob:
    worker's principal is the origin's and carries no mark. A blob worker
    started by such a worker after a claim inherits the site's worker,
    and nothing places its requests, which is where the bypass stops.
    So the worker the site registered from the user's tabs sees none of
    a task's requests, navigations included, even after its
    `clients.claim()`. `content/refusals.sys.mjs`'s
    `guardServiceWorkerAccess` hides it from the page (no registration, a
    `ready` that never settles, no controller, a dropped
    `ServiceWorker.postMessage`) and reports `serviceWorker` once per
    document. Its listener drops the site worker's messages too
    (`message` and `messageerror`, trusted only), closes their ports and
    reports once per document. The listener is capturing and the
    document's first, so it runs before the page's listeners,
    `onmessage` and the agent's worlds'. Gecko 160 runs capturing
    listeners first at the target (measured), so only a capturing
    listener that a claimed tab's document added before adoption runs
    earlier. `content/workerguard.js` gives the workers a task's page
    starts the same answers and drops the site worker's messages the
    same way, with natives taken before the worker's code runs. (In
    Gecko 160, dedicated and shared workers have
    `navigator.serviceWorker`; an earlier probe that found none ran on a
    `data:` page.) Each worker reports `serviceWorker` once for a reach
    and once for a dropped message, apart from a refused registration.
  - `onUserLoadRefused(fn)` tells the UI's in-tab notice of a refused
    top-level load the user started: the system principal, or a gesture
    while the agent doesn't drive the tab. Its `scope` is the rule that
    refused it: "task" (the tab, or a popup's opener, is a task's) or
    "agentCode" (its document, or the opener's, ran the agent's code).
- **The navigation guard** (`observe/navguard.sys.mjs`), the closed groups'
  second layer. Its content policy's `shouldLoad` takes document and frame
  loads of any scheme, before `http-on-opening-request`.
  - The source is the top of `WindowGlobalParent.getByInnerWindowId(
    loadInfo.triggeringWindowId)`; the target the top of
    `loadInfo.browsingContextID`. Only a source whose top document is
    marked (`agentCodeDocument`) is checked.
  - The target is outside unless it's the source's tab, a page of the
    source's live task (`taskOf`: the task set and the page record's
    `spaceId`), or a window that still shows its initial about:blank
    (`isInitialDocument`, or no window global yet): a window being opened,
    whose opening the core decides (a kept marked page's
    `noopener` tab opens). The opener doesn't count: a
    `window.open(url, name)` on an existing window makes the caller its
    opener before the load is checked. After the task every other tab
    that has shown a page is outside.
  - An outside target gets `REJECT_REQUEST` and the source a refused line
    (`userTabNavigation`). It fails open on an exception, logged.
  - Measured in Gecko 160 (2026-11-20): from a same-site popup each way
    (location, replace, named open, link and form targets, the opener's
    frame, `blob:`, `about:blank`) arrives with the popup as source. From
    a cross-site popup Gecko itself starts no load into the opener, and a
    named open doesn't find the user's tab, so it opens a new window.
- **The hand-off**: while the user types in the page H, nothing of the
  agent's reaches it. The core decides what loads afresh, from the evidence
  flag (`evidenceOf` and `needsCleanCopy` in `modules/handoff.sys.mjs`);
  this side guards the hold.
  - `agentSitesNear(rec, browser)` (`observe/agentcode.sys.mjs`): the sites
    (`siteOriginNoSuffix`) of the documents, frames' too, in the other
    windows of H's group (`top.group.getToplevels()`, less the hold's own
    popups) that may hold the agent's code. A window may hold it when its
    top document is marked, or, while the task lives (`rec`), one of its
    documents shows a site where the agent's code ran. The site rule also
    covers what the code left that isn't a write (a form value). The site
    rule skips fresh documents: a clean load's (the core's `cleanLoad`
    calls `noteCleanLoad`) until the agent's code runs in their group
    again; a window's that the core reloaded for the hold (`holdReload`),
    until the hold ends; and those a tab of another hold in the group got
    since that hold began (a task may hold several pages, the core's
    `holdFor`). A document that comes in beside a written one of its group
    is flagged written itself (`flagIfExposed`), which marks it.
    - Site, not origin: in Gecko 160 `dom.origin_agent_cluster.default` is
      false and `window.originAgentCluster` false (measured), so
      `document.domain` still joins a site's origins.
  - The hold (`observe/hold.sys.mjs`): the core calls `holdPage(browser)`
    before its quiet reload, and `releasePage(browser)` at Resume or any
    other end. `held` maps each held tab's browserId to the hold's (H's),
    published as `HELD_PAGES_KEY`. `before` keeps each held tab's
    documents (`innerWindowId`) from the start of its hold, for that site
    rule.
    - `holdPage` empties H's back-forward cache
      (`sessionHistory.evictAllDocumentViewers()`, as the core does when a
      tab joins a task).
    - A window whose opener is a held tab joins its hold at
      `browsing-context-attached`, observed only while a page is held (I4).
    - The navigation guard refuses a load whose target top is held and
      whose source top isn't in the same hold (`heldPageNavigation`,
      reported when the source is a task page or marked). Loads with no
      source document (the user's, zenius's reload) go.
    - `channelScope` gives a held tab's documents `held-<hold>` before the
      task's scope, and their shared workers get `#zenius-held-<hold>`, so
      the documents made in H during the hold share a channel or a worker
      with nothing else. Every task document's shared worker carries its
      scope the same way (`#zenius-task-<space>`, `#zenius-agent` after
      the task), so two tasks never share one.
    - The guard also refuses, whoever starts them, a session history load
      (`sessionHistory.requestedIndex` set) of a `data:` or `blob:` entry
      into H or its frames, and a frame in H of a site in
      `agentSitesNear(rec, H)`: the sites of the documents in the windows
      of H's group, outside the hold, that may hold the agent's code.
      The UI hears these and the other-document refusals through
      `onHoldRefusal(fn)`: `{browser, kind: "history" | "agentSite" |
      "navigation", url}`. Each refusal is told once in two seconds:
      Gecko may ask the policy more than once for one load.
    - `holdNeedsCoop(rec, browser, uri)`: the core asks it at the final
      response of a load into H's top document; true when `uri`'s site is
      in `agentSitesNear`. The core then sets COOP on the response, so H
      leaves the group as it loads.
    - `holdReload(browser, heldBrowser)`: the core calls it right before it
      reloads a window that reaches H, to keep H's opener. That tab's
      documents from then on count as fresh, so `agentSitesNear` skips
      them by site, until the hold ends; it doesn't join the hold.
    - Measured in Gecko 160 (2026-11-20): the browser's Back and Forward
      skip entries the user never interacted with
      (`browser.navigation.requireUserInteraction`), so they rarely reach
      the agent's `data:` page; the page's own `history.back()` does.
      After the guard refuses a history load, `requestedIndex` stays at
      the refused entry until the next load commits, and `stop()` doesn't
      clear it.
- **Refusals after the task** (`observe/agentcode.sys.mjs`).
  - `noteAgentCode` (page.evaluate, page.waitForFunction) marks the tab's
    top document (`innerWindowId`) before the code runs. `page.goto` and
    `page.reload` mark the document a `data:` or `blob:` load commits,
    whose page is the agent's own code (`pages.new` with a `url` goes
    through `page.goto`), and the input layer's paste with `html` marks the
    page too. It publishes the
    set to content as `AGENT_CODE_DOCS_KEY`
    (`content/refusals.sys.mjs`), so nothing is unmarked when the task's
    tabs leave `TASK_BROWSERS_KEY`.
  - A mark of the agent's world code lasts only while its world does: a
    group holds the agent's code only while a page in it has a live world
    or is written. The parent's `discard` ends it
    (`forgetWorldMarks`) unless the page is written, and a written document
    marks its tab's top for good (`onWritten`). The marks of a page the
    agent made and of its html paste last while the tab lives. Back to a
    marked document finds it.
  - In content, `isAgentCodeDocument(bc)` reads `bc.top`'s current
    WindowContext. `isTaskDocument` and `isTaskPopup` count it, so the
    task-long refusals apply. `needsRefusals(bc)` is what the core's actor
    asks at DOMWindowCreated outside task pages, so frames and popups made
    after the task get the guards from their first document.
- **Per-tab network.** `observe/network.sys.mjs` follows every channel of
  an agent tab, its frames' too, keyed by browserId.
  - `page.events`' `Network.*` events (`observe/setup.sys.mjs`'s
    `networkEvent`) come only while the agent drives the tab (the
    `AGENT_BROWSERS_KEY` set): a tab the user holds records none. Their
    headers (`headersOf`) give `<redacted>` for the values of `cookie`,
    `set-cookie`, `authorization` and `proxy-authorization`, and so do
    `page.fetch`'s result headers (`redactCredentialHeaders`). The decision
    is the request's, made at its start: one the user starts during their
    hold gives no response or end after the hand back either.
  - `inflight(browserId)` lists the counted requests in flight.
  - `waitForNetworkIdle(browserId, {idleMs, timeoutMs})` waits for
    `networkidle`.
  - `networkQuietMs(browserId)` (the input layer's missing-target fail-fast)
    is 0 while a counted request is in flight. Otherwise it is the ms
    since the last counted start or end, and Infinity before the tab has
    a record.
- `observe/audio.sys.mjs`: the mute. `syncAudio(browser)` mutes an agent
  tab the user can't see (`ui/visibility.sys.mjs`) through its
  MediaController, and unmutes it when they can. `syncAll()` runs on
  TabSelect, TabSwitchDone, split view, window visibility and agent list
  changes. A manual mute or unmute (TabAttrModified `muted`) makes the tab
  the user's. The content guards send `observe.sound` when playback
  starts, and `noteSound` reports `audio`. For the UI's indicator, the tab
  has the attribute `zenius-muted` while zenius keeps it muted, and
  `zenius-muted-sound` once a page has played sound in that time. It also
  publishes the browserIds it keeps muted in `sharedData`
  (`MEDIA_HIDDEN_KEY`) for the media guard.
  - Its record goes by browserId, so the mute follows the page into
    another window's copy of its tab. The marks go on the copy that holds
    the page, and they all come off when the mute ends.
  - A process switch can replace the page's top BrowsingContext, for
    example from about:blank to a site. The new one has an unmuted
    MediaController of its own, so `browsing-context-attached` mutes it
    at once.
- `observe/agentcode.sys.mjs`: the record of the agent's own code, for
  the UI's "Use your own tab", by site, per task, for the task's life.
  Code the agent ran on a site can
  outlive its document: in a same-site popup or frame it wrote to, a
  `blob:` page it navigated to, the site's storage, or a page that later
  navigates to the site.
  - Closed groups: before that, `page.evaluate`
    (`runEvaluation`) and each poll of `page.waitForFunction` ask the core's
    `pages.codeRefusal(space, page)`, and `navigate()` asks before a
    `data:` or `blob:` load or one of another site (`sameSite`: the target's
    `siteOriginNoSuffix` against the document principal's, an opaque one's
    precursor's, or `currentURI`'s, so a reload or an error page's own URL
    passes). A refusal throws `msg.agentCodeRefused` (`ZEN_AGENT_CODE_REFUSED`)
    and marks nothing. The input layer's paste with html asks the same. They ask
    only while the document runs in a web content process
    (`webcontent.sys.mjs` `inWebProcess`): an add-on's pages share its
    group with its background page, which the check would count, and its
    answer sticks; a top-level load from an add-on's, the browser's, a
    privileged about: or a file page to the web lands in a new group
    (measured 2026-11-20), and I5 refuses the agent's methods there.
  - `page.evaluate` and `page.waitForFunction` call `noteAgentCode(rec,
    bc)` right before their content call, and `page.goto` and `page.reload`
    right after a `data:` or `blob:` load commits. It records the document's site
    (`siteOriginNoSuffix`: scheme and eTLD+1, no port) under the task.
    `blob:` and about:blank documents go by their principal's site.
  - An opaque document (a null principal: a sandboxed or `data:` frame,
    what a sandboxed frame writes into its popup) goes by its precursor's
    site, the site that made it. One with no site behind it at all counts
    as the agent's, record or not. In practice that is the agent's own
    top-level `data:` page, since content can't navigate a top level to
    `data:`, and a site's `data:` and sandboxed frames have the site as
    precursor.
  - `agentCodeOnSite(rec, site)` takes a principal or a site. It answers
    whether the agent's code ran on that site in the task, in any document.
  - `agentCodeInPage(rec, browser)` answers whether the page shows such a
    site: its top document or any frame. The UI asks at a handOff or a
    takeover, and again at each of the page's navigations while the user
    holds the task. Pass the `<browser>` that holds the page
    (`pages.tabFor`), whether or not the tab is still one of the task's
    pages.
  - `agentMadePage(rec, browser)` answers whether the page's top document
    may be the agent's own rather than a page a website served. That is
    when its address is about:blank, about:srcdoc, `data:` or `blob:`,
    and either it has no site behind it or its site is one where the
    agent's code ran in the task. The UI's pill then says the agent made
    the page, with no own tab.
    - A page served over http(s) never counts.
    - Neither does a popup another document filled with `document.write`:
      Gecko gives it the writer's URL, as the HTML spec says.
    - `agentCodeInPage` covers both.
    - Nor does the document a tab of the user's showed when the agent
      adopted it, such as their blank New Tab, even after the agent's code
      ran there. The core's `pages.adopt` calls `noteAdopted(browser,
      openedBy)` for it (a tab the agent opened is skipped). A document
      the tab loads later follows the rule above.
  - The spaceFinished sweep drops a finished task's record.
- `content/media.sys.mjs`: the media guard, installed with the refusal
  guards in every document of an agent tab, frames included. While its tab
  is in `MEDIA_HIDDEN_KEY`, it pauses each playing video that holds the
  display's wake lock by Gecko's rule (a video track, and an audio track or
  a MediaStream source), through its Xray, after the page's `play()`
  promise has resolved. It resumes what it paused when the tab leaves the
  list. It hears media through system-group listeners on the window, on
  each shadow root the page attaches (`attachShadow`), and on each element
  outside the document's tree that the page plays (`new Audio()`). The
  page's `pause()` takes an element off zenius's list, and so does a new
  source (`emptied`). It sends `observe.media` `{action, count, url}`, which
  `observe/setup.sys.mjs` turns into `Zenius.mediaPaused` or
  `Zenius.mediaResumed`. A document in the bfcache when the list changes
  catches up once it's shown again, through a pageshow listener added only
  then (one on every document would cost the page stop its chance in pages
  that make frames).

```js
import { reportRefused, watchRefusals } from "chrome://userscripts/content/zenius/observe/refusals.sys.mjs";

reportRefused(browser, "fullscreen", "The page asked for fullscreen …");  // a surface you refuse
const r = watchRefusals(browser);        // before an action
// … the action …  (r.seen: what was refused so far)
const refused = r.stop();                // [{kind, message}]; put it in the receipt when not empty
```

### Parent backstops

`modules/backstops.sys.mjs`.
The parent refuses a task's pages again where their code can't reach: the
second line behind the page refusals and the world's mirror of them.

- **In only while a task has pages (I4).** The core's service calls
  `setBackstops(service, on)` from publishAgentBrowsers: in with a live
  task's first page, out after its last, when Gecko's own functions are
  back (tests/core/backstops.test.mjs checks both).
- **Devices.** `WebRTCParent.prototype.receiveMessage` is wrapped:
  `webrtc:Request` from a task's page or its frame goes to `denyRequest`
  before `prompt()` while the agent drives the tab (`AGENT_BROWSERS_KEY`)
  or the tab shows evidence (`deviceRule`; during the hold the request
  goes on). That is before the doorhanger, which grants a stored
  permission as it shows, and before macOS's own check
  (`checkOSPermission`). When webrtcUI has no peer blocker API, the
  wrapper also denies `rtcpeer:Request`.
- **The startup check fails closed.** The patch goes in only if Gecko's
  source still has `receiveMessage` handling `"webrtc:Request"` and
  `denyRequest` sending `"webrtc:Deny"`. If not (a new Zen), the process
  actor `ZeniusDeviceBackstop` (`content/devicebackstop.sys.mjs`, on
  `getUserMedia:request`) refuses, in its content process, a request from
  a tab the agent drives or a task's tab with evidence. It needs `safeForUntrustedWebProcess: true`, or web processes
  don't load it. WebRTCChild still sends the parent a copy then: a
  doorhanger may show, and its Allow reaches nothing; the UI cancels
  webRTC doorhangers in a task's page as its own second line.
  `backstopState()` says which is in (`devices`: `"parent"`, `"content"`
  or `"off"`, with `devicesProblem`).
- **Peer connections.** `webrtcUI.addPeerConnectionBlocker`, mapping the
  request's innerWindowID to its tab, by the devices' rule. Gecko lets an
  offer through when a blocker throws, so the blocker catches everything
  and denies.
- **Prompts.** An `Integration.contentPermission` override cancels a
  task page's prompt of any type before PermissionUI shows it when the
  tab shows evidence (`promptRule`), the user's hold included. So the UI's
  hand-off, which starts when a doorhanger shows, never opens for it. A
  stored geolocation grant is covered: PermissionUI reads it inside the
  prompt the override replaces. Every other prompt of a task's page goes
  on to PermissionUI (`backstopState().kept` counts them): the UI's
  hand-off while the agent drives, the user's answer during the hold.
- **Streams stop when the agent has the tab again.**
  `observe/capture.sys.mjs`'s `stopCapture(browser)` runs from setup's
  `watchAgentTabs` for each tab newly in `AGENT_BROWSERS_KEY` (Resume, a
  claim, an adoption).
  - It calls `webrtcUI.forgetActivePermissionsFromBrowser` first, as
    Firefox's own stop does, so WebRTCParent allows no grace period.
  - It then sends `webrtc:StopSharing` to each capturing document of the
    tab (`webrtcUI._streams`), with a `screen:` id too for a shared
    screen.
  - It makes one `deviceAccess` report, `api: "stopSharing"`.
  - Stored grants stay: the device gate refuses before they could apply.
  - Fake devices count as capturing only with
    `media.navigator.permission.fake` (tests/core/backstops.test.mjs).
- **An error refuses.** A check that throws counts in
  `backstopState().errors` and refuses, the user's own tab's request
  included, while a task is live.
- **What has no parent hook** (the snapshot layer's backstops-probe in zenius
  mode). The page refusals, the world's mirror of them and the UI's quiet
  notification remain the only gate for:
  - service worker registration (`serviceWorker`);
  - a notification the site has the user's grant for: content reads the
    stored grant itself, so `requestPermission()` answers `"granted"`
    with no prompt, and showing one asks the parent nothing;
  - MIDI the site has the user's grant for, which content answers;
  - a local-network reach with a stored grant, which Gecko answers (the
    type is kept anyway).
- Each refusal tells the agent once per document and API, through
  observe/refusals.sys.mjs's `reportRefused`: `deviceAccess` (with `api:
  "stopSharing"` for a stopped stream), `localNetwork` with `api:
  "RTCPeerConnection"`, `promptDenied`.

### Remote tasks

The `sidebar.*` methods are described in PROTOCOL's "Remote tasks: the
sidebar". They're cross-owner: the observe layer's code in the UI's sidebar.
- `agent-sidebar/remote.sys.mjs` keeps `conv.remote`: `{address, label,
  requestId, startedAt, endsAt, endedAt, final}`. It reads a task's state
  from the sidebar's own (`taskInfo`). AgentService imports it at the
  sidebar's start, so it imports nothing of zenius's (I4).
- AgentService calls its hooks from these places:
  - the instructions: the remote rules go after `WORK_INSTRUCTIONS`, which
    don't name `search_chats` and `read_chat`, since a remote task's agent
    may not look earlier chats up (`lookBack`);
  - the tasks file: `conv.remote` is saved with the task, and a task that
    was running when Zen quit ends as `zen_quit`;
  - `cancel`: the user's Stop, from the panel or the arrival card, whether
    a turn runs or not;
  - a turn that ends in an error;
  - `removeTask`: a tombstone that holds no text and lasts until Zen quits;
  - `pruneTasks`: a remote task stays until 24 h after it ended;
  - `refreshTask`: it moves `updatedAt`.
- `final` freezes the status when the task ends. No later turn goes back
  to the caller, not even one the user starts in the chat.
- `methods/sidebar.sys.mjs`:
  - checks the params and holds the limits;
  - arms each task's time limit with a timer, and checks it again at each
    call in case Zen slept past it;
  - watches the off pref only while a remote task is active.
- The methods module sets `conv.source = "remote"` and `conv.remote` before
  the first `send`. That send's `addTask` shows the UI's arrival card. Each
  of the caller's messages is marked `source: "remote"`.
- No log line carries a request's text.

### The evidence flag

The defenses act only on evidence of phishing or danger. It replaces
written as their trigger. Written stays until no defense reads it.
- Each document (innerWindowId) may have reasons, each with a detail of one
  line, at most 200 characters:
  - `hooked`: the agent's code left something that outlives the discard of
    its world, set by the world and by the input layer's paste;
  - `made`: a data: or blob: top document the agent opened, set by
    `noteMade`;
  - `listed`: Gecko's phishing or malware lists name it (the core);
  - `flagged`: the agent flagged it (the core's tool).
- The flags are only ever added, and they're per document, so a reload or
  a new load starts clean. `EVIDENCE_DOCS_KEY` (`content/worldkeys.sys.mjs`)
  is the sharedData copy: a Map of innerWindowId → `{reason: detail}`.
- Parent, `observe/evidence.sys.mjs`:
  - `markEvident(target, reason, detail)` marks the document now in a
    BrowsingContext, a WindowGlobalParent, or a `<browser>`'s top document.
  - `isEvident(target)` and `evidenceOf(target)` read the page: its top
    document and frames.
  - `onEvident(fn)` hears each new reason once per document.
- Content, `content/evidence.sys.mjs`, synchronous:
  - `isEvident`, `evidenceOf`, and `evidenceFlag` (pageFlag's contract:
    `"drop"` for a made top document, `"clean"` for a hooked one). Listed
    and flagged pages get the UI's warning, not a clean copy: a reload
    brings the danger back;
  - `markHooked(target, detail)` marks the window's document and the other
    documents of its group in that process, at once and through the
    `zenius:evident` message. It answers the detail as recorded, or null
    when the document was hooked already: the world's report of the call
    then carries it, and the call's final frame says `hooked` (PROTOCOL);
  - `hookedMarkup(node)`: the check of inserted markup that the world and
    the input layer's paste share.
- The parent takes `zenius:evident` only for the sending process's own
  documents, and only as hooked.
- How the agent world finds hooked (`content/agentworld.sys.mjs`):
  - Its routes into the page's own JavaScript run instead of being refused,
    and mark the page. They are a script element, the page's `eval` and
    `Function` (the compile hook), a string timer, another window's timer or
    location setter (the native hook can't see their URL), and a
    `javascript:` URL through `window.location` or `window.open`.
  - From the world's first write in a run, a MutationObserver watches its
    group's documents, and their shadow roots once its code has read into
    one. The run ends when its oldest frame of the world's pops (a return,
    a throw, an await), and the watch stops then.
  - Records are taken at each built-in the world calls. Only those a write
    made count, checked by `hookedRecord`. An action's records are the
    page's own doing: a click whose handler adds a form isn't the agent's.
  - Style rules, a font face (`document.fonts.add`), `attachShadow` (also
    through `content/media.sys.mjs`'s shim) and `document.write`/`open`
    leave no record. They mark the page by their built-in. A face added
    under a family the page's own CSS uses loads its URL for each
    character the page then shows in that family, the user's typing
    included, so it counts as a style rule does.
  - A mark takes only the document the agent's code wrote into: the
    defenses act on evidence. A same-site window of its group that page
    code left there could reach isn't hooked, a known gap with no reported
    use.
  - Limits: a shadow root that appears during a run isn't watched until the
    next run. When page code dispatches an event synchronously to a
    listener the world left, a change the page makes after that listener
    can count as the world's.

## Input

### Upload staging

A file chooser's answer reaches the page as files on disk, since Firefox's
picker hands over nsIFiles. So `filechooser.setFiles` writes the client's
bytes to files of the runtime's own (`input/filechooser.sys.mjs`,
`writeUploadFiles`). `page.setInputFiles` makes DOM files in memory and
writes nothing.

- **Where.** `<profile>/zenius-uploads/upload-<n>/<i>/<name>`.
  - Each answer gets a fresh `upload-<n>` (`IOUtils.createUniqueDirectory`).
  - Each file gets a folder of its own, since two files may share a name.
  - The root and every folder are 0700, the files 0600.
- **Out of the agent's reach.** The whole path is under the profile, which
  no sandboxed CLI writes.
  - Until 2026-11-21 these files went in the system temp folder, which a
    sandboxed CLI can write (Codex's `workspace-write` can). The snapshot layer's
    `tests/snapshot/tools/staging-probe.mjs` showed that an agent there
    could plant or swap links and have its bytes written outside.
  - Checks at creation alone can't stop a folder being swapped after it's
    made. The location is the fix, and the checks below are a backstop.
- **Backstops.**
  - The root must be a folder, not a link.
  - Every folder below it is made with `ignoreExisting: false`, and every
    file with `mode: "create"`, so nothing already there is used.
  - Before each folder and each file, and again after the last write, no
    entry from the root down may be a link, and each file must resolve
    inside the root.
  - A failed check removes the answer's folder and fails the call with
    `ZEN_INTERNAL`. The chooser stays open.
  - Removal touches only folders directly in the root, and only while the
    root is a folder of zenius's own, not a link. That covers a closed tab,
    quit, a failed check and the start-up sweep.
  - **Known limits.** Each needs write access to the profile, which is
    outside the threat model.
    - `setPermissions` and `setModificationTime` run by path after the
      exclusive write. A link swapped in at the file's place in between
      would have them follow it; the check after the last write then fails
      the answer.
    - The page reads the files lazily, after every check, so only the
      location keeps a link swapped in later from being read.
- **Cleanup.**
  - An answer's folder goes when its tab closes or Zen quits, and at most
    20 are kept.
  - A start removes the root's leftovers.
  - Removal unlinks a link and never follows it.
  - The `zenius-upload-<hash>` folders that earlier versions left in the
    temp folder stay there, for the system's temp cleanup.
    - Removing one, in place or after a rename into the profile, recurses
      through folders that an agent may still change. That covers an
      agent that writes the temp folder, and one already inside such a
      folder under a sandbox that grants the temp folder by mount.
    - `nsLocalFile::Remove` checks a folder, then opens it by path. So a
      folder swapped for a link in between has the link's target emptied.
    - Removing only their plain files has the same flaw: each file is
      reached through a folder that can be swapped.
    - The version that first renamed them into the profile had this race.
- **Tests.** `tests/input/uploads.test.mjs` plays each race through
  `uploadTestHooks` (`making`, `made`), at the moments a racing agent would
  act.

### Attachment uploads

A Work task's script uploads the files the user attached to the task's
questions by their names (`input/attachupload.sys.mjs`; PROTOCOL
"Attachments a Work task uploads"). The bytes never cross the socket,
never sit where a sandboxed CLI reaches, and go into a page only at the
user's click on the sidebar's card.

- **The store** is the sidebar's (`agent-sidebar/attached.sys.mjs`):
  `<profile>/zenius-attachments`, 0700, each file 0600 under a random
  name, made with `mode: "create"` and written in 4 MB pieces. At most
  50 MB a file, the panel's own limit for an attachment. It keeps a file's
  owner (the chat's uid), name, type and time, in memory. Removal touches
  only files directly in the root, and only while the root is a folder
  of zenius's own, not a link (`rootState`): a task's end
  (`dropOwner`), Zen's quit (`quit-application`), and the start-up sweep
  (`sweepKept`), which every keep waits for.
- **The seam.** The input layer asks the sidebar only through
  `AgentService`'s methods, for the Work chat that drives the task
  (`chatOfSpace`; not a remote task's, or another program's):
  `uploadableFiles(conv, names)` (the task's own kept files by name, or
  `ZEN_ATTACHMENT_NOT_FOUND`), `openUpload(conv)`, `askUpload(conv,
  {files, host, frameOf, perform, onSettle})` (the card), `settleUpload`,
  `uploadHeard` and `keptFileExists`. The card calls `perform()` at the
  user's Upload and `onSettle(result)` once it's answered or settled; the
  input layer never answers a card, and the sidebar never touches a page.
- **The ask.** The call resolves its target once (the content's
  `askFiles`: the input, kept in that window by a one-time token; or the
  chooser) and records its document (`innerWindowId`) and frame. It
  watches until the card settles: `window-global-created` for another
  document in that frame or the tab's top (a navigation may keep the old
  one alive in the back-forward cache, in a BrowsingContext of its own),
  `window-global-destroyed` for its own, the core's `pageClosed` and
  `pageMoved`, and the chooser's end (`watchChooser`). The card holds its
  chooser (`holdForCard`), so the end of the script that took it doesn't
  cancel it, and a card that settles with nothing uploaded cancels it, so
  the page hears `cancel` rather than keep a chooser nobody answers. Each
  call that waits for the answer (the ask's own, `uploads.wait`) holds a
  waiter on it (`waitFor`) until the card settles, its time runs out, or
  the call stops: its `unlessStopped` cleanup takes the waiter away. The
  waiters tell whether the agent heard the answer (`settled`), and an
  answer nobody heard gives the chat its turn.
- **The click** (`perform`, `putIn`) checks again that the tab shows that
  document (`shows`: the frame's BrowsingContext is under the browser's
  current top and still holds it), that the page is still the task's,
  that the agent's code hasn't run there (`agentCodeTop`), and that the
  chooser is still open. It copies the kept files into a fresh staging
  folder (`copyUploadFiles`, under `zenius-uploads`, with Upload
  staging's rules), makes DOM files of them (`File.createFromNsIFile`, the
  name and type the user's file had), checks the document once more, and
  hands them over: the content's `setAskedFiles` by the token, which
  checks the input is still connected, enabled and in that window, or the
  chooser's own answer (`setChooserFiles`).
- **Steps.** The ask is the call's own step ("Ask to upload 1 attached
  file to <field>", ok while its card waits: `ctx.step.card`; an ask
  refused because another card is open showed none, and its step ends
  with `ZEN_UPLOAD_PENDING`); the click adds one
  (`noteUploadStep`, method `uploads.upload`: "Upload 1 attached file to
  <host>", ok or the reason).
- **Tests.** `tests/ux/uploads.test.mjs` (the card),
  `tests/ux/uploads-flow.test.mjs` (the calls, bytes checked in the page
  by SHA-256) and `tests/ux/uploads-mcp.test.mjs` (a script's upload
  through Work's own zenius server, and the wait for it).

### Folder uploads

A payload's `relativePath` makes a folder upload.

- **Checks.** `folderPlan` refuses a bad path before anything is decoded or
  written (PROTOCOL lists the refusals), so every path stays inside the
  folder it names.
- **Writing.** `writeUploadFolder` writes
  `<profile>/zenius-uploads/upload-<n>/<relativePath>`, by the staging rules
  above.
  - Folders are made parent first, each exclusively. Each file is written
    with `mode: "create"`.
  - The link checks run before each folder and file, and after the last
    write.
  - The tree must then hold exactly the files sent.
  - A name that lands on one already written fails the call with
    `ZEN_INVALID_ARGUMENT` (APFS folds letter case and Unicode forms).
- **Delivery.** A content process may read a folder only once Gecko's
  picker parent has granted it that folder (`FileSystemSecurity`).
  `HTMLInputElement.mozSetDirectory` without that grant has the parent kill
  the content process. So both routes go through the input's folder chooser:
  - `filechooser.setFiles` answers the page's own chooser with the folder
    (`setChooserFolder` sets the picker's `file`, which `FilePickerParent`
    reads in folder mode).
  - `page.setInputFiles` has the content side open the input's chooser
    itself (`setInputFolder`): `notifyUserGestureActivation()`, then
    `showPicker()`, then `consumeTransientUserGestureActivation()` at once.
    - `openOwnChooser` keeps an action's chooser guard from counting it.
    - The parent answers it through `claimFolderChooser`, before any waiter
      sees it.

  Gecko then walks the folder and fires `input` and `change`, after the
  answer. `awaitFileInput` waits for that `input` event at the window and
  at the input that opened the chooser.
  - An input the page never attached sends it only to itself.
  - Gecko names that input as its chooser opens: it notifies
    `file-input-picker-opening` right after the picker's `init`, for
    WebDriver BiDi. zenius's content picker hands the input over with the
    answer.
  - So the call returns once the input holds the whole folder. The 10 s
    cap is only a backstop.
- **Firefox's folder question.** Gecko asks before any folder pick reaches
  a page (`nsIPromptCollection.confirmFolderUpload`, Bug 1338637). In an
  agent tab, the observe layer's handler answers Cancel.
  `content/filepicker.sys.mjs` puts a prompt collection in front of
  Firefox's in each content process that holds a task page:
  - The parent arms a token on its own actor message, for one frame and the
    folder it staged (`expectOwnFolder`, from `awaitFileInput` and
    `setInputFolder`).
  - zenius's content picker takes the token as it hands that frame its
    answer. During that delivery, one ask for that folder's name in that
    frame gets yes, once.
  - The token lapses when the delivery ends, or after 5 s.
  - Every other ask, the user's tabs in the same process included, goes to
    Firefox's service. An error there is never a yes.
  - The picker reports whether zenius answered yes. If it didn't (the token
    lapsed), nothing was attached: the call fails with `ZEN_INTERNAL`, and
    the staged folder goes.
- **Activation.** Gecko grants the page transient activation for every
  pick (`nsFilePickerShownCallback::Done`), before its folder question.
  Every folder delivered to an agent tab is the runtime's, not a person's.
  So that activation is spent before the input's events, whatever the
  answer, just as `setInputFiles` with files grants none.
- **Known limit.** A claim is per tab, since Gecko's picker doesn't say
  which input opened it. A page that opens another folder chooser in the
  same tab during the call, with an activation of its own, can get the
  folder on that input instead. The files still reach only that page.
- **Tests.** `tests/input/folders.test.mjs` covers:
  - both routes, and each refusal;
  - a chooser opened by an input the page never attached, timed;
  - a planted link, and cleanup;
  - the folder question in every case above;
  - the Mac's name collisions.

### The typing guard and the paste, on evidence

The guard acts only on evidence against a page, the observe layer's evidence
flag, and of its reasons only on hooked. Written doesn't count.

- **The guard.** `content/typing.sys.mjs` holds the user's first press or
  key in a page that has hooked evidence, in its top document or a frame
  (content's `evidenceOf`). Their input stays held there until the top
  document is replaced, and the core is asked for a clean copy. The guard
  never holds:
  - a page the agent's code only filled, clicked or wrote text into;
  - a listed or flagged page: the danger there is the page itself, which a
    clean copy can't remove, so the UI warns instead;
  - a page the agent made (`evidenceFlag` "drop"), hooked or not;
  - the replay's own keys, whatever the flag says.
- **Arming.** `input/capture.sys.mjs` arms a content process while any of
  these lives there:
  - a task page;
  - a held tab;
  - a hooked document in `EVIDENCE_DOCS_KEY`. Such a page keeps its process
    armed after its task, too.
- **The paste.** Content's paste op runs the observe layer's `hookedMarkup`
  over the agent's html (`hookedPaste` in `content/input.sys.mjs`). It reads
  the markup as the agent sent it, not as the sanitizer lets it through,
  parsed whole by the page's DOMParser through its Xray. When it finds
  something, the document is marked hooked (`markHooked`, detail "a paste
  with …") before the paste goes in. This holds for page.keyboard's paste
  and for the Space clipboard's.
- **Until written retires**, every html paste still does what it did:
  - it counts as the agent's code and as written (`markPastedHtml`, and
    `noteWrittenWindow` in content);
  - it's refused in a closed group.
- **Tests.**
  - `tests/input/typing.test.mjs` covers:
    - hooked against listed and flagged;
    - a page the agent's code wrote into without hooking it;
    - a plain paste beside one with a form.
  - `tests/input/zenius-clipboard.test.mjs` runs the paste's markup cases.

### Each task's steps

Every zenius task shows in the sidebar, whoever drives it. Its view lists
the agent's steps from `input/steps.sys.mjs`.

- **Recording.** The core's dispatcher calls `beginCall` as a client's call
  begins and `endCall` as it ends. A handler's own calls (`ctx.call`)
  aren't steps, and neither are queries (`page.url`, `pages.list`) or the
  runtime's own methods.
  - A step shows while its call runs, with outcome "running".
  - When the call ends, the step gets its outcome ("ok" or the error's
    code), its run time without held time, and the name the action found.
    A call that failed once its client canceled it, or its connection
    closed, gets "stopped" ("Dispatch", "Stopped requests").
  - A script of zenius mcp's script tool is a step of its own, method
    "script". The script's connection begins it with `script.begin` as the
    script starts, or once the script starts the server's task, and ends
    it with `script.end` (`methods/script.sys.mjs`). It ends "ok", with a
    zenius error code, or "failed"; a connection that closes first ends it
    "stopped". While it runs, each step of that connection's calls in the
    task carries `within`, its id.
- **Reading.** The UI reads the steps beside the core's task feed. The feed
  carries a task's life only.
  - `stepsOf(spaceId)` gives the task's last 50 steps,
    `{id, at, ms, method, text, outcome, page, within?}`, in the order their
    calls began. Past 50 the oldest that have ended go first: a running
    step stays while it runs, such as a script's own step under the steps
    of its calls, so its end is still told.
  - `onStep(fn)` calls `fn({space, step})` when a step begins and again
    when it ends, with the same `id`.
  - `stopScript(id)`, the sidebar's Stop for a running script step: the
    step ends "stopped", and its connection gets a `scriptStopped` event,
    then ends, which stops its waits and page code ("Dispatch", "Stopped
    requests") and runs none of its later calls. It ends with the
    connection's `end()` (modules/server.sys.mjs), which lets the frames
    already sent reach the client: `close()` drops what the socket thread
    hasn't copied out yet. It returns whether that script
    was running. So the user's Stop stops the script whatever the agent's
    client does with the call.
  - A task's steps stay after it ends. The 32 most recently active tasks
    keep theirs.
- **What a step may show.** Steps last, so these rules hold (the snapshot layer's
  points):
  - nothing typed, pasted, chosen or run, and no value or file name;
  - a key only when it types no text;
  - a navigation as its origin only (`originNoSuffix`), never its path,
    query or userinfo;
  - an element's name from the page, put on one line, stripped of invisible
    and control characters, capped at 60 characters, and quoted. Quote
    marks inside it become apostrophes;
  - a script's title, `Run a script: "<purpose>"`: the tool's purpose, the
    agent's own words, made a line as an element's name is. It reads as the
    agent's claim, and the steps under it as what happened.
- **Names.** Content's `stepName` (`content/actions.sys.mjs`) reads the name
  before the action, without layout. It tries, in order: aria-label,
  aria-labelledby, a field's label, a button's value, placeholder, alt,
  title, then the element's text. It never reads a field's value or an
  editable area's text.
- **`ctx.step`.** A handler sets it when it learns something for its step:
  - page actions set `{target}`, the name `stepName` found;
  - `filechooser.setFiles` sets `{space, page}`, since its call names a
    chooser, not a page.
- **Tests.** `tests/input/steps.test.mjs`.

### The agent's pointer

zenius's mouse events carry pointer id 32767 (`AGENT_POINTER_ID`,
`content/capture.sys.mjs`), not the real mouse's 0.

- **Why.** Gecko keeps a page's pointer capture per pointer id, in the
  page's process and in the parent. The parent sends the captured id's
  input to that process until it hears the capture is gone. With the real
  mouse's id, a page that captured the pointer at the agent's press
  (sliders, drag handles, drawing canvases) took the user's mouse from
  their own tab. The guard dropped what came: the user lost their first
  event and up to a click, and the agent's drag ended at the user's first
  move. With an id of its own, the parent never sends the user's mouse
  there, and the agent's drag goes on.
- **The id.** It stays clear of Gecko's own pen (1) and touch (2) ids and of
  the small ids that real touches get.
- **The tell.** A page can read the id (`PointerEvent.pointerId`), and no
  real Firefox mouse shows one other than 0. It is one more property a page
  can check. Pages could already tell zenius's input apart by:
  - several `pointermove`s in one frame;
  - moves that don't wait for a frame;
  - `document.hasFocus()` false during a click in a background task,
    unless the task emulates focus ("Focus emulation");
  - a click that holds its button 2 ms.
- **The switch.** `zenius.input.agentPointerId`, an integer pref, read at
  each mouse event. If a site breaks on the agent's id, set it to 0. A
  page's pointer capture of the agent's press then takes the user's mouse
  again, and the guard drops what comes, as before. A negative value, or
  Gecko's pen or touch id (1 or 2), means the default.
- **No hold after a release at the agent's id.** At 0, each release holds
  the user's input in its document until the parent has heard that the
  capture is gone (`holdUntilParentHears`: the parent's answer, the input
  queue, two frames, capped at 1 s). At the agent's own id, nothing comes
  there by a capture of the agent's press, and Gecko's mouse capture ends
  with the release in its own process. So there's no hold, and the user's
  moves and clicks in a task page they're looking at reach it at once.
  Their press there goes through the guard as any user press does: a Take
  over while the agent drives.
- **The rest of a dropped press.** At 0, the parent sends a press's whole
  gesture where it sent the press, so its moves and its release can come
  after the hold that dropped the press, as under load. The guard drops
  them too, and the release's click, until that release, a move with the
  button up, a press of that button the page hears, or 30 s of quiet
  (`USER_PRESS_STALE_MS`).
- **Still per process, whatever the pointer:** Gecko's mouse capture (a
  selection drag, and a press on a scrollbar, a range input or a list box,
  which keeps it), the IME, the wheel transaction and the last point. The
  guard still covers them.
- **Tests.** `tests/input/zenius-held-press.test.mjs`: the agent's drag on
  a page that captures its pointer, with the user's click in their own tab,
  in another process and in the same one. `tests/input/zenius-page-actions.test.mjs`:
  the agent's mouse events carry its id, the held move of a drag between
  frames included; the pref at 1 or 2 keeps it, and at 0 they carry the real
  mouse's. The guard's routing cases (`tests/input/zenius-held-press.test.mjs`,
  `tests/input/zenius-shared-input.test.mjs`) run with the pref at 0.

### The pointer settles before a press

A press waits until 750 ms after zenius's pointer last came into a document
of its tab (`SETTLE_MS`, `content/capture.sys.mjs`).

- **Why.** A person's pointer comes to rest before it presses, and some
  pages turn away a press that comes sooner. The page in issue #4 takes a
  trusted mouse `pointerover` that comes from nowhere, or from a frame,
  while the pointer was outside, as the pointer's arrival. It rejects a
  press under 700 ms after that, or 400 ms if the press is more than 64 px
  away, and the rejected press disarms its button for another 700 ms.
  zenius's first press in a document came 2 ms after the arrival. The wait
  is 50 ms over 700, so event times clamped to 100 ms still read 700 apart.
- **When the pointer comes in:**
  - the tab's first event;
  - an event in a document that replaced the last one;
  - a crossing of a frame's edge.

  `dispatchPointer` sees a move dispatched in another document than the
  last one's. The guard sees a zenius `pointerover` that comes from a frame,
  or lands in a frame's document from its parent's point
  (`noteFrameEntry`). Coming back from parking isn't an entry, since the
  page hears nothing of it.
- **Which presses.** Every press waits in `untilFree(win, deadline,
  "press")`:
  - clicks and double clicks;
  - `mouse.down` and `mouse.click`;
  - a drag's start;
  - the click with which `fill` wakes an editor that ignored its text;
  - the raw step sequences, so the MCP tools too.

  A `mouse.down` with no move in its document since the document loaded
  first moves the pointer in, where it presses.
- **The cost.** On a headless Linux dev Zen, over 12 fresh pages each, a
  first click took a median of 799 ms, against 41 ms before. A later click
  in the same document took 31 ms, as before. The wait runs past an
  action's deadline if need be, as `delay` does.
- **During the wait** no event goes out, so nothing gives user activation,
  and the user's own input is never held. If the tab goes to the user in
  the meantime, nothing is pressed, and the call fails with
  `ZEN_TASK_SPACE_USER_IN_CONTROL`.
- **After the wait** each press checks its target again, since the page had
  the wait to lay something over the point: a click's target
  (`assertClickTarget`), a drag's source, the source a drag between frames
  staged in its frame (`assertPressTarget`), and the editor `fill` clicks:
  no button or link would take the click, and it's enabled
  (`assertEditorClick`). A failed check presses nothing, and the action
  tries again until its timeout, as for any target that isn't ready.
  `mouse.down` and the raw steps press at the point they're given.
- **Grant pages wait too.** A second click already passes such a guard, so
  skipping the wait there would protect nothing.
- **Tests.** `tests/input/settle.test.mjs`: an arrival guard takes each kind
  of press on a fresh page, a later click doesn't wait, a pointer that
  crosses a frame's edge waits in the document it came into, a press still
  waiting when the user takes the page never reaches it, and a button the
  page lays over the point during the wait takes no press, hidden and
  watched, from a frame too.

### Links with modifiers

An agent's click on a link with modifiers held opens the link as a page of
its task (`input/links.sys.mjs`).

- **Why.** The modifiers pick where Firefox or Zen opens the link, and from
  a task's tab in the background each place reached the user. Firefox's
  ClickHandler opens a tab for Ctrl (Cmd on the Mac), raising its window
  first (openLinkIn's `w.focus()`, even for a tab in the background), and a
  window for Shift. Zen's handler opens, by its prefs, a Glance over the
  window's selected tab, a split view that selects a new tab in the user's
  Space, or a little window (1.25b: `zen.glance.activation-modifiers` shift,
  `zen.splitView.link-activation-method` alt,
  `zen.little-window.link-activation-method` accel+alt); 1.24.x has the
  Glance alone, on Alt. A new window or a little window becomes the active
  window, with the keyboard in the link's page. Zen's Escape, from any tab,
  closes the Glance open in its window.
- **The guards.** Each wraps a parent actor's `receiveMessage`, installed
  with the first connection, as the autofill guards are:
  `ZenContentHandlerParent` (Zen 1.25b), `ZenGlanceParent` (1.24.x) and
  Firefox's `ClickHandlerParent`. From a tab the agent drives, a message
  that opens a link (Zen's `OpenGlance`, `OpenSplit` and
  `OpenLittleWindow`, and a `Content:Click` that `whereToOpenLink` sends
  anywhere but `"current"`) opens it with `openLinksInTask`, as the middle
  click does: the same window's `addTab`, in the background, with the
  document's principals and the link's referrer, its `openerBrowser` so the
  tab joins the task as a popup, and no focus. Every other message from
  such a tab is dropped, an unknown name included, so one a later Zen adds
  goes nowhere. A plain click's `Content:Click` goes on: the page follows
  its link itself. While the user holds the tab, it's all Firefox's and
  Zen's own.
- **The pin.** `tests/input/links.test.mjs` reads the actors' sources from
  the build: the build has one of Zen's two handlers, its parent class has
  a `receiveMessage` of its own, the names its switch handles and its child
  sends are `LINK_ACTORS`'s, and `ClickHandlerParent` still opens links
  through `whereToOpenLink` and `openLinkIn`. A Zen that changes any of
  that fails there before `TESTED_ZEN` moves. One that replaces the handler
  with an actor of another name logs an error at the first connection, and
  that actor's messages go unguarded until `LINK_ACTORS` has it.
  `browser.health`'s `links` names the handlers the guards found, and
  `zenius doctor` warns when Zen's or Firefox's isn't among them, naming
  what an agent's click with a modifier held may then open.
- **Tests.** `tests/input/links.test.mjs`: each modifier path (Shift, Alt,
  accel+Alt, Shift+Alt, accel, Shift+accel) opens one page of the task,
  listed in `popups`, with the user's windows, tabs, Glance and focus
  unchanged and no `focus()` call; the agent's Escape leaves the user's
  open Glance; an unknown name from the agent's tab goes nowhere; and from
  the user's own tab, and during their hold, Zen's messages reach it.

## Focus emulation

A task tab is never the selected tab of the active window, so Gecko's focus
manager answers `document.hasFocus()` false there, and some pages keep a
control disabled until they have focus (issue #4). Gecko keeps one active
tab and one focused frame per content process, set from the window's real
activation, so nothing in that path can be set per tab. zenius answers in
the page instead, while the task turns it on
(`spaces.emulateFocus`, PROTOCOL.md, "Focus emulation") and the agent drives
the tab.

- **The switch** is the task record's `focusEmulation`, kept across a
  restart. `setOwnership` turns it off at every hold and at the task's end,
  and sets `focusEmulationOff`, which the hand back reports once
  (`takeHandBackNotes`). Nothing else turns it on: not a click on a disabled
  control, not a hand back. `publishAgentBrowsers` publishes the tabs that
  emulate (`FOCUS_EMULATION_KEY`) and sends `focus#stop` to each tab that
  left that set, whether its task's switch went off or the page left the
  task, after the flush, so the content process has the switch first and
  the shield lets the blur by. `spaces.emulateFocus` off returns once those
  blurs went.
- **Content** (`content/focus.sys.mjs`, installed with the page guards in
  every document of a task's tab at `DOMWindowCreated`):
  - `Document.prototype.hasFocus` is an exported function in every realm,
    mirrored into the agent's worlds (`mirrorMethod`). It answers
    Playwright's rule when emulation applies, and calls the native
    otherwise, brand check included.
  - A top document gets one trusted focus (document, then window) from a
    runnable after its `DOMContentLoaded`, so the page's own
    `DOMContentLoaded` listeners can hear it, and again after each restore
    from the cache (a persisted `pageshow`), where a page may disarm.
    `focus#start` sends one to the tab's top document as the task turns
    emulation on. A listener added later, as an `evaluate()` after the
    load does, hears none; `hasFocus()` answers all along.
  - `focus#stop` sends one trusted blur (document, then window) to the
    tab's top document as emulation ends for it: a page that armed on the
    focus would otherwise stay armed while `hasFocus()` answers false,
    which no browser makes. None where the document has the real focus
    (the native `hasFocus()`, through the Xray: the user looks at the tab),
    on a grant page, which never had the emulated one, or where emulation
    applies again by then.
  - The shield: capture listeners on each document's window, added before
    the page's, stop the trusted blur and `visibilitychange` to hidden aimed
    at the window or the document. Blurs at elements pass: zenius's own
    focus changes are those.
  - It applies (`appliesTo`) when `FOCUS_EMULATION_KEY` holds the tab, the
    agent drives it, its top document is in this process, the top document
    is no grant page, and the document is no challenge frame.
- **Grant pages (G1)** are decided once per top document, at its
  `DOMWindowCreated` (`grantOf`): a `client_id` in its URL, a page the
  sign-in rules list, a device sign-in path or host, or an origin the tab's
  marks hold. `observe/grantpages.sys.mjs` marks the origin of each task
  tab's top-level request with a `client_id`, redirect hops included, from
  the network observer's request event (so only while a task has pages,
  I4), and publishes `GRANT_MARKS_KEY` at the request, before the response:
  the content process has the marks before the document is made. A commit
  on another origin clears the tab's marks (the navigation tracker's commit
  event; a stale one and `about:blank` don't count).
- **The hidden flip.** When the user shows a task tab and then another, the
  tab switcher unloads the first and turns its docShell inactive, so its page
  hears `visibilitychange` and reads `hidden` until `keepAlive` turns it on
  again. `modules/focus.sys.mjs` adds the emulating tabs to the switcher's
  own exemption, `AsyncTabSwitcher.prototype.shouldDeactivateDocShell`
  (print preview, split view, Picture-in-Picture, Zen's glance), while some
  task emulates, and puts the original back after.
- **Not stealth.** The engine's own checks stay real (WebAuthn's, which
  answers only the active tab of the active window, fullscreen, pointer
  lock, a service worker's `WindowClient.focused`), CSS `:focus` doesn't
  match, and a focus that no input came before can be told. A passkey
  request still hands the task to the user (the UI's passkey guard), and
  the hold has the real answer.
- **Tests.** `tests/observe/focus.test.mjs`: the gate fixture with and
  without the switch, both worlds, a fresh realm's borrowed function,
  frames, each kind of grant page and the marks' end, the hold and the hand
  back's note, the user's glance, the shield's stop of a trusted blur, a
  restore from the cache, a passkey request's hand-off (from a fresh frame's
  own get() too), WebAuthn's own check against a virtual authenticator, the
  challenge hosts, and nothing left after the task (the switcher's original
  back, the key empty).

## Why a control is disabled

The agent sees that a control is disabled, and why, in the snapshot and in
the error (issue #4), without the page's words ever reading as zenius's.

- **The snapshot** (`content/snapshot/walker.js`): a ref'd control that
  `aria.getAriaDisabled` calls disabled (its own `disabled`, a disabled
  `fieldset` or `optgroup`, an inherited `aria-disabled="true"`) prints
  `disabled` after its name. It prints `disabled: "<description>"` when
  `getElementAccessibleDescription` finds one (`aria-describedby`'s text,
  `aria-description`, `title`), through `cleanText` and `quoted` as a name.
- **The error.** Every disabled path in content attaches `disabledData(el)`:
  `actionability.sys.mjs`'s blocker, and `actions.sys.mjs`'s click, fill
  and selectOption checks. It holds the page's description as it is
  (`pageDescription`, at most 1,000 characters) and `focusHint` from
  `content/focus.sys.mjs`'s `focusHintFor`. That's `"handOff"` on a grant
  page, `"emulateFocus"` where the tab's switch is off and the document has
  no focus, and none in a challenge frame or a frame whose top document is
  elsewhere. `reasonOf` has read zenius's own text by then. At the
  deadline, `methods/actions.sys.mjs`'s `timedOutError` adds the hint's
  sentence (`data.hint`). Then, last, it adds the description behind
  `The page's own words for it:` (`data.description`), cleaned by
  `steps.sys.mjs`'s `pageWords`: one line, no invisible characters, quote
  marks as apostrophes, 120 characters.
- **The SDK** picks the next step from the message without that end
  (`error-guide.ts`'s `zeniusText`), so the page's words can neither drop
  one nor add one. Step lines show only the error's code.
- **Tests.** `tests/observe/reasons.test.mjs`: the marks, the hint by state,
  the step line, and the words with a line break, U+2028, bidi and
  zero-width characters, quotes, zenius's own blocker words and 300
  characters. `sdk/test/errors.test.ts`: the next step.
  `sdk/test/integration/mcp.it.ts`: the issue's flow through the MCP tools,
  on an invitation with both its guards (the snapshot's reason, the hint,
  emulation and a first click accepted; the hand-off hint behind a
  `client_id` URL; emulated again back at the site; the user's view
  unchanged).

## Testing

- `scripts/zen-dev.sh <name> start|stop|restart|log|reset` runs your own
  headless dev Zen with this checkout's `runtime/` copied in at each start.
  `quit` exits through the app, so Zen saves its session (`stop` kills it).
  Test runners prepare their profile with `fresh`: removed on Linux, kept
  on the Mac unless `ZENIUS_FRESH=1`, because a first start there relaunches
  Zen and takes about 13 s. On a kept profile, use unique space names and
  finish your spaces.
- `node scripts/zen-rpc.mjs --instance <name> <method> '<json>'` calls any
  method. `--bench N` repeats it and prints round-trip percentiles.
- Experiments without writing a method:
  - `dev.evalChrome {code}`: chrome JS in the parent. The browser window's
    globals (`gBrowser`, `gZenWorkspaces`, `Services`) plus `ctx`, `service`
    and `win` are in scope.
  - `dev.evalContent {space, page, code, privileged?}`: JS in the page. By
    default it runs in the page's own world; `privileged: true` runs chrome
    JS in the content process with `actor` bound.
  - `code` is an expression, or a function body if it doesn't parse as one
    (so `return` works). Promises are awaited.
- `dev.viewState` returns every window's selected tab, active workspace and
  focused element; compare before and after your operations to check I1.
- `node scripts/smoke.mjs --instance <name>` runs the smoke checks against a
  running instance; `scripts/test-smoke.sh` starts one first.
  `scripts/test-all.sh` (smoke, every `tests/<area>/run.sh`, the SDK suites)
  is the merge check.
- `tests/core/` holds the core's runtime tests (ownership, I3, pages,
  frames). Its `lib.mjs` has helpers you can copy: a user Space that was
  never claimed, the takeover prompt opening (`setPaused`), the user taking
  over, a clean restart, and an I1 check that the user's view is unchanged
  after the whole file.
- `scripts/lib/rpc.mjs` is a dependency-free NDJSON client for your own Node
  tests: `const c = await connect("the input layer", {callTimeout: 30000});
  await c.call("…", {…})`. It sends `progress: true`, so a held call's timer
  pauses (`c.onProgress(f => …)` sees the frames), and it decodes
  `unserializable` results.

## zenius feedback

A problem report about zenius itself, which the user sends, copies or
discards in the agent sidebar's card (PROTOCOL, "Problem reports").

- `modules/feedbacktext.sys.mjs` renders the report and checks what a
  client sends. It has no imports, so Node's unit tests load it too
  (`tests/unit/feedback-text.test.mjs`), and the CLI's draft
  (`sdk/src/feedback.ts`) has the same sections. Both follow the issue
  template, `.github/ISSUE_TEMPLATE/zenius-problem.md`. The title and the
  body's "The last failed call" name the same call, or neither names one.
- `modules/feedback.sys.mjs` keeps the reports and runs the card's actions.
  It loads with the first `feedback.compose`. Until then
  `ZeniusService.feedback` is a stand-in whose `pending()` and
  `cooldown()` are null, so the sidebar's reads load nothing.
- `methods/feedback.sys.mjs` serves `feedback.compose`, `feedback.propose`
  and `dev.answerFeedback`.

**The card's interface.** The agent sidebar observes the topic
`zenius-feedback`, and on each notice reads `pending()` and `cooldown()`
again. The notice's data only says why:
- `"asked"`: a report waits for the user, proposed or brought back by
  Undo;
- `"settled"`: the user answered the report the card showed;
- `"declined"`: a proposal was refused for the cooldown (below). The first
  refusal in a cooldown notifies at once, and later ones at most once a
  second;
- `"reopened"`: the cooldown ran out.

`feedback.propose` fails at once with `no_sidebar` when nothing observes
the topic. The card reads `ZeniusService.feedback.pending()`: null, or
`{id, title, body, canPost, repo, cooldownMs, source?}`.
- `canPost` says whether a `gh` was found (none runs for it), and `repo`
  is where the report would go.
- `cooldownMs` is how long a Discard holds new reports off (`DECLINED_MS`,
  10 minutes), for the card to say so at Discard.
- `source` is the writer's, from `feedback.compose`, cleaned as a task's
  (`cleanSource` in `modules/spaces.sys.mjs`); the card names the Work
  chat whose uid is `source.sidebar`. Like a task's, it's the writer's own
  claim.

Each button calls an action in process, with the report's `id`, and the
title and body as the user left them:

| Action | Result |
|---|---|
| `send(id, {title, body})` | `{duplicate: {number, title, url}}` when an open issue has exactly this title, for the card to ask: comment there, or post a new one. Otherwise the issue is posted: `{posted: {number, url}}` |
| `postNew(id, {title, body})` | `{posted: {number, url}}` |
| `comment(id, number, {body})` | `{commented: {number, url}}`, on an issue this report's own search found, and no other |
| `copyAndOpen(id, {title, body}, win)` | `{}`: the body goes to the clipboard, and a new tab in `win` opens GitHub's form with the template and the title. The body never goes in the link |
| `defer(id)` | `{}`: the user goes on working on the report with the agent before anything goes out. The report settles as `deferred`, and no cooldown starts, so a revised report can show at once |
| `discard(id)` | `{}`, and the cooldown starts: for `cooldownMs`, `feedback.propose` of a report the user hasn't answered fails with `ZEN_FEEDBACK_DECLINED` |
| `undo(id)` | `{}`: the report the user just discarded shows again, under the same id and text, and the cooldown ends. Only for that report, and only while its cooldown runs; otherwise `{error}` |

- Any action can return `{error}` instead, with `signedOut: true` when gh
  needs a sign-in, or `{busy: true}` while another action on the report
  runs. One action runs at a time, only on the report the card shows.
- The title and body are checked first against GitHub's limits (256 and
  65536 characters), with the title on one line and nothing hidden in
  either.
- An answered report's outcome goes to every waiting `feedback.propose`:
  the outcome, and an issue's number and address. Never the edited text or
  gh's messages: those show in the card only, and the log keeps only each
  gh command's name, exit code and time.
- No zenius method reaches the actions, `defer` and `undo` included: only
  the card's own trusted clicks do, and `dev.answerFeedback` on a dev
  profile. So neither a deferral nor the end of a cooldown lets an agent
  send a report or bring a card back.

**Deferred and discarded reports.** An answered report's outcome is final
for its id: proposing it again returns that outcome at once.
- A deferred report never shows again. A revision is a new
  `feedback.compose`, so a new id and a new card, whose buttons the card
  arms only after its 400 ms (`docs/agent-sidebar.md`).
- The agent hears `discarded` at the click. An Undo later reaches no one
  who waited then: like a `pending` answer, that call has returned. Undo
  takes the outcome back, so proposing the id again waits while the card
  shows it, and then returns the user's next answer.

**The cooldown.** `cooldown()` is null, or `{until, discarded, refused}`:
- `until`: when proposals are taken again, in ms since the epoch;
- `discarded`: the id of the report the Discard settled, which `undo`
  takes while the cooldown runs;
- `refused`: null, or `{at, source?}` for the latest proposal the cooldown
  refused: when, and who wrote it, as `pending()`'s `source`. The sidebar
  shows a line saying when reports open again.

The cooldown ends at `until` (`"reopened"`), or at the user's Undo
(`"asked"`, as the report shows again). Undo is offered for the whole
cooldown, so a mistaken Discard can be taken back, and the user can end
the cooldown early. The discarded report is kept for Undo while the
cooldown runs, however many reports are composed meanwhile.

**gh.** The actions run `gh` from Zen's parent process through Subprocess,
as the user, with their own sign-in:
- `gh issue list --search` for the title, `gh issue create`, and `gh issue
  comment`, each with `--repo=github.com/zhuconv/zenius` (with the host, so a
  `GH_HOST` in Zen's environment can't send it elsewhere) and fixed arguments. The body
  goes on stdin.
- `GH_PROMPT_DISABLED`, `GH_NO_UPDATE_NOTIFIER` and `NO_COLOR` are set,
  and each command has 60 s.
- The user's Zen runs the first `gh` on its PATH, then in
  `/opt/homebrew/bin`, `/usr/local/bin` and `/usr/bin`. A Zen started from
  the Dock gets a PATH without them.
- A dev profile runs only the `gh` that the pref `zenius.feedback.gh` names,
  and opens the form at the pref `zenius.feedback.issuesUrl`. Both are read
  only under `devMode()`, so no test reaches GitHub.

**The CLI.** `zenius feedback` sends `feedback.compose` its line, its
version and commit, Node's version, `zenius doctor`'s check ids and
statuses, and its source, as a task's. Then it proposes the report with a 100 s wait (`--wait`, at most
600) and prints the outcome. When no card can open (`no_sidebar`, a runtime
without `feedback.*`, or Zen not answering), it writes the report as a
draft for the user: `~/.zenius/feedback/<UTC time>.md`, 0600 in a 0700
folder, or in the sandboxed CLI the working folder, which it may write.
It also prints GitHub's form
with the title only.

**The MCP server.** `zenius mcp`'s `report_problem` sends the same, through
the same code (`sdk/src/feedback.ts`'s `showReport`). Unless the agent
gives a `wait` (at most 600), the call answers within 50 s, inside Codex's
60 s for a call: doctor's checks get 15 s at most, and are left out when
doctor takes longer, and the proposal waits for what's left, at least
10 s. It writes
no draft: with no card, it says so, since its agent has no folder to point
the user to (`docs/mcp.md`).

## The update prompt

Zen's app menu offers a newer zenius that installs once Zen has quit
(PROTOCOL, "The update prompt"): the managed way, for an installer that waits
for that quit, or the public way, zenius's own updates.

- `ui/updateprompt.sys.mjs` holds one `UpdatePrompt` per process, as
  Firefox's `AppMenuNotifications` is one per process. Nothing in it runs
  before the first `update.offer`, or before zenius's own check has something
  to show. From then on it follows the browser windows
  (`browser-delayed-startup-finished`) and the topic
  `appMenu-notifications`.
- It shows the release with `AppMenuNotifications.showNotification`, id
  `zenius-update`, so each window's `PanelUI` draws it as Zen draws its own
  update: the doorhanger in the window in front, the badge elsewhere and
  after Not now. Each window gets three things. The doorhanger's element,
  `appMenu-zenius-update-notification`, which `PanelUI` looks up by that
  id. A row at the top of the app menu's main view, after Zen's own update
  row. And a sheet that gives zenius's id Zen's update icon and badge, which
  Zen's styles name only for Firefox's update ids.
- `PanelUI` answers a doorhanger's two buttons and no other, and nothing else
  closes one (`noautohide`). So a third way out is a `moz-button` of zenius's
  own in the doorhanger's `popupnotificationcontent`, and its click puts the
  doorhanger away: the old release, after an install that didn't finish, or
  the install command, after a failure that each later try may have too. The row
  can offer no such choice. There it brings the doorhanger back, once the menu
  is closed, since `PanelUI` puts a doorhanger away while the menu is open.
- The row is made while the menu's views may still wait in their template
  (`appMenu-viewCache`), outside the document, and it moves into the
  document with them when the menu first opens. Until then a click on it
  goes nowhere, and its `ownerGlobal` stays undefined even after the move,
  so its command listener takes the window from `event.currentTarget`.
- A new doorhanger would put away one that's up, so while another app-menu
  doorhanger is up, such as Zen's own update, zenius's offer shows as the
  app menu's row, and as the badge once that one is put away: PanelUI
  clears the badge while a doorhanger is open.
- `methods/update.sys.mjs` serves `update.offer` and `update.withdraw`
  (access and I5 class `none`), for the managed way alone: `update.withdraw`
  leaves a public release where it is, and a valid `update.offer` takes its
  place. `zenius update offer|withdraw` calls them, and agents' help and the
  Skill don't list it (`sdk/test/update.test.ts`).
- Quit and update, and the row, call the notification's main action. What
  each way does then is an `UpdateWay`: `remember` leaves the click's marker,
  before any wait, so that a quit from there on is that click's; `waits` says
  whether a quit would still install the release (a waiter that stopped took
  `pending.json` away: then the offer goes, and Zen stays open); and `forget`
  takes that very marker back. Then comes
  `canQuitApplication(undefined, "appmenu")` and
  `Services.startup.quit(eAttemptQuit)`, the app menu's Quit
  (`goQuitApplication` in `globalOverlay.js` wants the menu's event). Cmd-Q's
  source, `"shortcut"`, would add the confirmation that
  `browser.warnOnQuitShortcut` asks for, which the click has answered.
- One click counts at a time, from whatever window, until its quit is settled.
  When Zen is asked to quit in another way meanwhile, as by Cmd-Q, or a page
  is being asked already, the click asks for no quit of its own: Firefox can't
  ask a page twice, and Zen would go without that page's answer. That other
  quit's end is the click's then (`otherQuit`, `quitGoes`). A page's question
  that's gone can mean either answer, so the click is over only once ten looks
  in a row, about half a second, have found no page being asked, no dialog of
  Zen's over a window and no quit.
- `quit()` gives nothing back, so `Services.startup.attemptingQuit` says
  whether Zen is quitting, after a `quit()` that throws too. Gecko sets it
  only once every window has agreed to close. When a page's "Stay" or a
  download in progress has cancelled the quit, the marker goes: left behind,
  it would make the user's own next quit look like the click. The UI tests
  replace the quit (`updatePrompt.quitZen`) and the clock
  (`updatePrompt.now`); `tests/core/update-quit.test.mjs` quits for real, and
  cancels for real.
- Zen 1.25b always reopens its windows at start, but keeps their unpinned
  tabs only when `browser.startup.page` is 3, its default, or right after a
  Zen update (`ZenSessionManager`), and
  `browser.sessionstore.resume_session_once` doesn't change that. So zenius
  changes no session pref, and its words promise the tabs only when that
  setting keeps them (`restoresTabs()`).
- Both ways share the notification's id, elements, row and sheet, so only one
  release is ever up (`updatePrompt.kind`, `"managed"` or `"public"`). A
  public one's doorhanger counts as shown when `PanelUI` draws it
  (`onRefresh`), which it does only in the window the user is in, and not
  when it's asked for. One that's up isn't always open (`updatePrompt.isOpen`):
  `PanelUI` keeps it back in full screen, in a minimized window and behind a
  page's dialog, and opens it again after that. New words that it takes count
  as shown only while it's open.

The public way has four modules and a script:

- `modules/updatecheck.sys.mjs`: one `UpdateCheck` per process
  (`service.updateCheck`), which decides what's asked, shown and installed,
  and when. The service loads it at idle, after the agents' socket, and only
  for an install whose record says `"from": "release"`: any other holds
  nothing of it (I4). The prompt's module loads only once there's a new x.y,
  or an install on record. `updateready` and `updaterun` load then too, or at
  the day's good answer, which looks for what can go from disk. Its one timer
  waits an hour at most, since a timer stands still while the computer sleeps,
  and the day is counted on the clock. It saves an attempt's time before the
  request goes out, and makes no request whose time it can't save.
- `modules/updatesource.sys.mjs`: every request goes out from here, with
  every address, and what counts as an answer.
- `modules/updateready.sys.mjs`: a release's files on disk (`ReadyRelease`),
  and what a click needs of this computer (`look`). It runs the Node on
  record and its npm for their versions, and where Zen is in a service of the
  user's systemd, `systemctl` for that service's `ExitType`. It ends one that
  hangs through Zen's own object for that process: each is in Zen's process
  group, where a signal to more than that one could end Zen.
- `modules/updaterun.sys.mjs`: the start of the script and the records of
  what quits started (`UpdateRun`). `stateOf` reads them, by the same questions
  in the same order as `state_of` in `scripts/release-install.sh`.
  `tests/lib/update-runs.mjs` has the cases of both.
- `scripts/update-helper.sh`: the new release's own script, which macOS's
  bash 3.2 has to run too. `JOB_FORMAT` there goes up when its job has to say
  more, or when a release needs a newer Node than 22.3: an older zenius then
  offers that release by its command alone.

What they rest on:

- The install starts in a blocker of `AsyncShutdown.appShutdownConfirmed`, the
  first step of Zen's end that nothing can call off. A restart comes with the
  same notice, so `Services.startup.restarting` is asked there. Zen waits for
  the start at most 20 seconds: Firefox takes a shutdown step that lasts a
  minute for a crash.
- `Subprocess` starts a shell that leaves the script behind
  (`set -m; ( ... ) & echo "$!"`), so that nothing of Zen's holds the script. Job
  control gives it a process group of its own, and macOS has no `setsid`.
  `nohup` starts it, once `nohup true` has shown that it can. macOS's can't where
  it "can't detach from console", and a `PATH` may have none: the script then
  starts without it, and ignores a hangup all the same. By `nohup` alone nothing
  would start there, and zenius couldn't tell, since the shell has printed a
  process id by then.
- After a failure, the words about a quit and the quit itself ask one question,
  whether a doorhanger has said that a quit installs that x.y, or is due to
  (`#isAnnounced`), so the words promise only what the quit does. One that's up
  can take those words later: they count once it's drawn with them. The check
  also keeps in memory which doorhangers have come up: on a full disk
  `check.json` can't be saved. That the install command was copied is in memory
  alone, since it's over at Zen's next start.
- A process is on record by its id and the mark of the computer's start that
  it's from (`/proc/sys/kernel/random/boot_id`, or `kern.bootsessionuuid` on a
  Mac), since an id alone may be another program's after a restart. Whether
  it's still there, `ps` says first and `kill -0` last: a zombie has ended.
- `zenius.dev.updateCheckURL` and `zenius.dev.updateCgroup` are read on a dev
  profile only: the server that stands in for GitHub, and the file that stands
  in for `/proc/self/cgroup`. The tests ask a server of their own
  (`tests/fixtures/releases.mjs`), and replace the clock, the waits, the quit
  (`updatePrompt.quitZen`) and the clipboard (`updatePrompt.copy`).
  `tests/core/update-quit-public.test.mjs` quits for real, and
  `tests/core/update-install.test.mjs` installs packages of the checkout into
  scratch homes, with npm as a stand-in, and on a Mac `open` too. None reaches
  a real host.

## Install layout

`scripts/install.sh` installs the runtime into one Zen profile, and
`--uninstall` removes it; the SDK's `zenius doctor` checks the same layout.
Neither quits or restarts Zen: afterwards the user quits and reopens it.
`--dry-run` prints the changes without making them.

Provided by the user's Zen (fx-autoconfig 0.10.16). zenius never edits the
app bundle, and writes the loader only with `--loader`:
- `<app>/config.js` and `<app>/defaults/pref/config-prefs.js`. `<app>` is
  `/Applications/Zen.app/Contents/Resources` on the Mac, and the directory
  of the `zen` binary on Linux (`~/opt/zen-1.27.1b` on the Linux server). A Zen update
  deletes `config.js`; putting it back needs the user's OK. `install.sh`
  warns when it's missing.
- `<profile>/chrome/utils/boot.sys.mjs` and
  `<profile>/chrome/utils/chrome.manifest`: fx-autoconfig's loader.
  `install.sh` refuses a profile without it, unless `--loader`: then it adds
  the copy in `runtime/vendor/fx-autoconfig/profile`, each file and folder
  the profile lacks and none it has, for a fresh Zen's profile (the SDK's
  release bootstrap). `~/.zenius/loader.added` notes what it added, one
  `<profile>\t<path>` line each, and `--uninstall` takes out exactly that,
  after a backup, unless `chrome/JS/` still holds other scripts, which run
  on the loader; a later uninstall takes it out once they're gone.

Written by `install.sh`. It writes copies, never links:
- `<profile>/chrome/JS/zenius.uc.js` and the tree `<profile>/chrome/JS/zenius/`,
  swapped in whole, so files of an earlier version don't linger. Other files
  in `chrome/JS/` (the user's other scripts) are left alone.
- The agent's scripts beside the runtime, those the checkout has
  (`COMPONENTS` in `install.sh`: `agent-sidebar`, `agent-urlbar`, the UI's,
  SPEC §8): `<profile>/chrome/JS/<name>.uc.js` and, if the checkout has
  one, the tree `<profile>/chrome/JS/<name>/`, swapped in whole. The profile
  may already hold a script of that name. The install that first replaces
  it backs it up, and `--uninstall` puts it back. A script the profile
  didn't have, `--uninstall` removes. If the backup with the earlier copy is
  gone, `--uninstall` leaves zenius's copy, so the user keeps a working
  script. It never touches the user's other scripts
  (`my-script.uc.js`) or the sidebar's own data
  (`~/Library/Application Support/zenius-agent-sidebar/`).
- `<profile>/chrome/JS/zenius/install.json`: `{runtimeVersion, protocol,
  commit, from, installedAt, profile}`. `runtimeVersion` and `protocol` are
  `RUNTIME_VERSION` and `PROTOCOL_VERSION` from `modules/util.sys.mjs`.
  `commit` is the checkout's short hash (`-dirty` if `runtime/JS` has
  changes), or `unknown` outside git. `from` is `"release"` when the
  installer came in a release's package, which has a `RELEASE` file, and
  `"checkout"` otherwise: only a release's updates itself ("The update
  prompt"). `installedAt` is UTC, to the second.
- `~/.zenius/install.json` (mode 0600): `{profile, files, backup,
  runtimeVersion, protocol, commit, installedAt}`. `files` lists every file
  written, as absolute paths. `backup` is the folder holding what this
  install replaced, or null. `binDir`, `cliDir` and `skillDirs` are there
  too, as absolute paths, when `ZENIUS_BIN_DIR`, `ZENIUS_CLI_DIR` or
  `ZENIUS_SKILL_DIRS` (the last with a space between two) was set: an update
  that zenius installs by itself uses the same folders. The file is removed
  again by `--uninstall`.
- `<profile>/user.js`, only with `--disable-ipv6`: two lines at its end, a
  comment and `user_pref("network.dns.disableIPv6", true);`, the one pref
  zenius sets: no IPv6 lookups in Zen. It's the user's choice for their own
  install (2026-11-20), which ends the GitHub stall on their IPv4-only network,
  at the cost of IPv6-only sites; opt-in since 2026-11-21, so nobody else's
  Zen loses IPv6. An install without the flag leaves
  `user.js` as it is, zenius's line from an earlier install included.
  Zen reads `user.js` at each start and then keeps the value in `prefs.js`
  too, so removing the line alone wouldn't undo it (checked in 1.24.2b).
  The first install records the pref's `prefs.js` line, or that it had
  none, and whether `user.js` existed, in `~/.zenius/dns-pref.prior`.
  `--uninstall` takes zenius's two lines out of `user.js` (removing a
  `user.js` it made), and, once Zen has quit, puts that `prefs.js` line
  back and deletes the record. Run while Zen is open, it leaves the record
  for the next `--uninstall`, and no other profile gets zenius with
  `--disable-ipv6` until then.
  `browser.health`'s `dnsDisableIPv6` is the value Zen has.
- `~/.zenius/components.prior` (mode 0600): one line for each profile and
  agent's script an install put there, split by tabs: `<profile>`,
  `<name>`, the backup folder holding the copy it replaced (empty if there
  was none), and a fingerprint of zenius's copy as installed (`cksum` over
  the names, link targets and contents of `<name>.uc.js` and `<name>/`).
  Each script's first install writes its line before the swap, later
  installs keep it, and `--uninstall` drops it once the earlier copy is
  back. A copy that no longer matches the fingerprint was put there by the
  user or another installer, after zenius's. A reinstall backs it up as the
  copy to put back and points the line at that backup, and `--uninstall`
  leaves it in place.
  It lives outside the profile on purpose. Going back to a version from
  before these scripts runs that version's `install.sh`, which rewrites
  `chrome/JS/zenius/` and leaves the scripts, since it doesn't know them.
  The line survives that, so the next install or `--uninstall` by a newer
  `install.sh` still finds the earlier copy. An install from a checkout
  that lacks a noted script puts the earlier copy back, as `--uninstall`
  does. To go fully back to such a version, its scripts included,
  uninstall with the newer checkout first, then install the older commit.
- `~/.zenius/backups/<UTC time>/`: before an install replaces zenius's files
  or an uninstall removes them, they're copied here, under their paths in
  the profile (`chrome/JS/zenius.uc.js`, `chrome/JS/zenius/…`,
  `chrome/JS/agent-sidebar.uc.js`, …), as are the user's own copies of the
  agent's scripts, `user.js` and `prefs.js` before any of them changes.
  Backups are never deleted. An uninstall leaves no zenius behind; it
  doesn't bring back an earlier version. To go back, read the replaced
  version's commit from the backup and install that commit
  (`docs/install-daily.md`, "Going back to the previous version"); don't
  copy a backup into the profile by hand.

Removed by `--uninstall`, though `install.sh` never writes it:
`<profile>/agent-sidebar-workspace/`. zenius's sidebar keeps its agent
sessions' working folders and limit files there, and rewrites the limits
before each session (the UI's).
`--uninstall` backs it up, with whatever the agents left in it, then
removes it. That includes a workspace an older version's uninstall left
behind. So does `<profile>/agent-sidebar-gemini/`, zenius's Gemini home
(agy's `--gemini-dir`), with its copy of the user's Gemini sign-in and
agy's own files. The sidebar's chats, `<profile>/agent-sidebar-tasks.json`, are the
user's: `--uninstall` leaves them, without a copy, and its "left in place"
line names them when they're there.

Rules `install.sh` keeps:
- **Which profile.** `--profile`, else the one Zen opens: the `[Install…]`
  section's `Default=` in `profiles.ini`, then the `[Profile…]` with
  `Default=1`. If `[Install…]` sections (one per Zen installation) name
  different profiles, it asks for `--profile`.
- **One profile at a time.** Both would serve instance `default`, so it
  refuses a second profile while the record's profile still has zenius.
- **Not under a running zenius.** While a Zen has the profile open (Linux:
  the live pid in `<profile>/lock`; Mac: `lsof` on `.parentlock`) and
  zenius is installed there, it changes nothing, because modules that load
  later would come from the new files and the actor's content side from
  either. It also changes nothing while that Zen runs a copy of an agent's
  script that the run would replace or remove: the Zen has loaded it, and
  loads files from its folder as it goes. `--while-running` overrides
  both; then the user should reopen Zen soon. A first install into a
  running Zen that has none of these scripts is fine: nothing loads until
  the next start.
- **No cache purge.** Zen doesn't serve the previous runtime from its
  startup cache after an update, although the cache holds zenius's
  modules: checked on Gecko 160, where a new tree loaded at the next normal
  start. `tests/core/install.test.mjs` checks it every run, so `install.sh`
  leaves `compatibility.ini` and the caches alone.

Never in a daily profile: pref `zenius.dev`, or a link into a checkout. The
pref turns on nothing outside `~/.zenius-dev/profiles/` (see "Adding
methods"), but nothing of zenius's writes it there either, so `zenius doctor`
reports it.

While Zen runs, as instance `default` (pref `zenius.instance`, unset on a
daily profile):
- `~/.zenius/run/default.sock` (mode 0600, in a 0700 directory).
- `~/.zenius/instances/default.json`: `{instance, pid, socket, profileDir,
  zenVersion, runtimeVersion, install, startedAt}`, removed at quit.
- `~/.zenius/state/default/spaces.json`.
- `~/.zenius/selfcheck/default.sock` (mode 0600, in a 0700 directory): the
  post-install self-check's own socket, which serves `selfcheck.run` alone
  (PROTOCOL, "Self-check"). The runtime opens it at idle after the agents'
  socket.
- `~/.zenius/selfcheck/default/<time>/`: one self-check run's
  `summary.json` and PNGs, made only when a run starts.
- `~/.zenius/hub/default.sock` (mode 0600, in a 0700 directory): the hub's
  socket, the entry of an app of the user's own (PROTOCOL, "Hub"). The
  runtime opens it at idle after the agents' socket.
- `~/.zenius/hub/key`: the hub's key, which the hub's own setup writes: a
  regular file with no group or other permission bits, of at most 1 KB.
  The runtime reads it at each `hub.auth`, and never writes it.
- `~/.zenius/update/` (0700), from an installer's first offer on, or from
  the first look for a new version (PROTOCOL, "The update prompt"). For the
  managed way: the installer's `pending.json`, which names the release it
  waits to install, and which the installer removes when it stops waiting;
  the runtime's `prompted.json`, when the prompt last showed or was put off,
  kept for the day's wait; `quit.json`, the marker a click on Quit and update
  leaves for the installer, which removes it once it has read it (a cancelled
  quit takes it back). For zenius's own updates: `check.json`, the releases
  that were downloaded, and a record of each click and each install, which
  PROTOCOL lists by name. An uninstall by the release's installer takes these,
  as far as each says by its name and what's in it that it's zenius's.
- `~/.zenius/install.lock`, while a release's installer or an update's script
  is at work: a link that leads nowhere and says which process that is, and of
  which start of the computer.
- zenius follows no link below `~/.zenius`: a folder of its own that is a
  link stops the runtime from making it (no socket then, or no saved
  Spaces), and its records go to a fresh temporary file made exclusively,
  then renamed over the record, so a link at either name is never written
  through. `~/.zenius` itself, and the folders above it, may be links
  (`tests/core/zhome.test.mjs`).
- `browser.version` and the registry's `install` are `{commit,
  installedAt}` from the `install.json` the runtime found when Zen started,
  or null on a profile `install.sh` didn't fill. The runtime reads it once,
  so if it differs from the profile's `install.json`, Zen still runs an
  earlier install: quit and reopen it. That works even when
  `runtimeVersion` didn't change.

On a Mac, the daily profile is a folder like
`~/Library/Application Support/zen/Profiles/<id>.Default (release)`;
`install.sh` finds it as the default profile in
`~/Library/Application Support/zen/profiles.ini`.

Tests: `ZENIUS_INSTALLED=1 scripts/zen-dev.sh <name> start` starts a dev
profile the way the daily Zen starts: with the runtime `install.sh` put
there, and without `-purgecaches`.

### CLI

`scripts/install-cli.sh` installs the `zenius` CLI that agents call, and
`zenius doctor`'s first check reports which copy runs. It never touches Zen.
It writes a copy, never a link into a checkout, so a pull or an edit in the
checkout doesn't change what agents run. Rerun it to update the copy.

- `~/.zenius/cli/` (`$ZENIUS_HOME/cli`, or `ZENIUS_CLI_DIR`), swapped in
  whole:
  - `sdk/bin/zenius`, `sdk/dist/zenius.mjs` and `sdk/dist/guide.md`, with
    no sources, so it always runs the bundle and needs only Node 22.3.
    `sdk/package.json` holds just `{"private": true, "type": "module"}`.
  - `skill/zenius/`: the entry Skill and its site learnings. Learnings
    added to the previous copy are carried over.
  - `runtime/vendor/fx-autoconfig/`: the files doctor's restore steps copy
    from.
  - `install.json`: `{version, commit, installedAt, from}`. `commit` and
    `installedAt` use `install.sh`'s notation, and `from` is the checkout
    it came from.
- `~/.local/bin/zenius` (`ZENIUS_BIN_DIR`): a link to the copy's
  `sdk/bin/zenius`.
- With `--skill`: `~/.claude/skills/zenius` and `~/.agents/skills/zenius`
  (`ZENIUS_SKILL_DIRS`), links to the copy's `skill/zenius`.

It builds the bundle first when `sdk/node_modules` is there. Otherwise it
installs only a bundle at least as new as the sources. It replaces only its
own copy, and links that point to a zenius CLI or Skill. `--uninstall`
removes the copy and those links. `--skill-dir <folder>` links the Skill in
that folder instead, whose path may hold spaces.

### A release's installer

A release's `install.sh` is `scripts/release-install.sh` with the version,
the package's address and its SHA-256 filled in (`scripts/release.sh`). It
unpacks the package into `~/.zenius/release`, runs that release's
`install.sh` and `install-cli.sh`, and has npm get the sidebar's adapters into
`~/.zenius/agents`, beside the old ones until they're complete. `node` in there
links to the `PATH`'s Node where it was found, since Homebrew's link leads to
the new version after an upgrade. fnm's is one shell's, and on Linux it's gone
after a logout, so there it's the path that this one leads to. The sandboxed
launcher keeps its Node by the same rule. One run at a time changes a home
(`~/.zenius/install.lock`).

An update runs it in two parts, both with `ZENIUS_RELEASE_URL` naming the
package on disk:
- `--prepare <folder>` does all that can fail in that folder, npm's part
  included, and changes nothing else;
- `--prepared <folder>` then installs from there, without network.

A release brings no native program, and neither do the npm packages that it
gets (`--omit=optional`). On a Mac, all that an update installs has macOS's
quarantine mark, since Zen starts the script. Scripts and JavaScript run with
it, but a native program that no known developer has signed is killed: it would
work after an install by hand, and not after an update. A release that needs
one has to take the mark off in its own `update-helper.sh`.
