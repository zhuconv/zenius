# Agent sidebar fixtures

Steady runs of the agent sidebar (docs/agent-sidebar.md) on a dev Zen: a
mock agent, the pages it browses, the directory's tasks in each state, and
a live scene. No network: the pages are on loopback, and the mock's browser
steps go through this checkout's own `zenius mcp` to the test's instance.

| File | What |
|---|---|
| `config.mjs` | Writes a sidebar config with only the mock: `mock` (looks like codex-acp) and `mockclaude` (like claude-agent-acp) |
| `mock_agent.py` | The mock ACP agent; its docstring lists the prompt keywords |
| `serve.mjs`, `www/` | The pages, on 127.0.0.1:47231 |
| `saved-0.3.0.json` | What 0.3.0's own save code left of a few tasks and chats, with the names it showed for each: `tests/ux/names.test.mjs` loads them, with their times moved to the run's |
| `fixture-tasks.mjs` | Writes `agent-sidebar-tasks.json` into a profile before its Zen starts: Needs you ×2, Done ×3, fixed ages |
| `chrome.mjs` | Runs chrome JS in a dev Zen (dev.evalChrome) with `scene.js`'s helpers first |
| `scene.js` | The helpers, `S`: `until` (throws at its timeout, naming what it waited for; `{ soft: true }` gives the last value instead), `openTab`, `openPanel`, `ask`, `state` |
| `scene-build.js`, `scene-ready.js` | A live scene with every state, Working included |
| `shots.mjs` | Window shots drawn by Zen (drawSnapshot), Chat, Work and the directory in light and dark |
| `scene-upload.js` | Work tasks with upload cards (an attachment a script asks to upload): open beside a permission card, in a frame of another site, and each settled line; no agent needed. Run it with `chrome.mjs` before `shots.mjs`; its Work shots show the Visa form task |

The mock's keywords that matter here:

- `SCENARIO:flights` opens, fills and leaves its last click running, so
  the task stays Working until it's stopped.
- `SCENARIO:prices` leaves its second open running, so Working.
- `SCENARIO:trip` calls hand_off, then a wait for the user, so Needs you
  until the zenius task is handed back.
- `SCENARIO:weather` opens, reads and finishes, so Done.
- `SCENARIO:look` opens a page and looks at it each way `look_at_page`
  takes, whose steps show no image. `SCENARIO:look-codex` is the same as
  codex-acp reports it.
- `QUESTION` ends its answer with a question, so Needs you.
- `CHOICES` asks, lists the choices, then says what it does once the user
  picks (Needs you too).
- `SUMMARY` is a three-point answer, so Done.
- `ECHOTASK:<name>` only echoes `taskSpace("<name>")` and open's first
  sentence in a shell call: the chat must stay unlinked.
- `OPENCUT:<name>` opens with `<name>` as the task's name and cuts that
  name in open's result at 60 characters, as an older `zenius mcp` did.
- `OPENASK:<name>` opens with `<name>` as the task's name, then ends its
  answer with a question, so Needs you with its zenius task linked.
- `SCENARIO:round-one`, then `SCENARIO:round-two` in the same chat, are two
  rounds with a zenius task each. Round one works until the file
  `gate-round-one` is written in the logs folder, then finishes and keeps no
  tab. Round two's open starts another task and hands it off. The chat keeps
  round one's name.
- `ROUND:<name>` is such a round in one go, with `<name>` as its task's name.
- `DONETOOL:<name> <args>` and `FAILTOOL:<name> <args> <words>`, a line each,
  are zenius calls the mock answers itself, done or failed with `<words>`: a
  step in any state, whatever the server would say. `HOLDTOOL:<name> <args>`
  is one that runs until Stop. A line `SAY:<text>` is the answer after them.
  `search_chats` and `read_chat` read as they do in a real chat, with
  `read_chat`'s `id` the uid of a chat the profile has. One that fails with
  AgentService's `LATE_LOOK` as its `<words>` reads as skipped, as Work's
  rule leaves it.

## A run

```sh
I=zen-test                                    # your dev instance
X=tests/fixtures/agent-sidebar
node $X/serve.mjs &                           # the pages
node $X/config.mjs --instance $I --out /tmp/$I-sidebar/config.json
printf 'user_pref("uc.agent-sidebar.config", "/tmp/%s-sidebar/config.json");\n' $I > /tmp/$I-sidebar/prefs.js
printf 'user_pref("zenius.agentSidebar.allowUnknownAgents", true);\n' >> /tmp/$I-sidebar/prefs.js
node $X/fixture-tasks.mjs ~/.zenius-dev/profiles/$I   # optional, before the start
ZENIUS_DEV_PREFS=/tmp/$I-sidebar/prefs.js scripts/zen-dev.sh $I start
node $X/chrome.mjs --instance $I scene-build.js
until node $X/chrome.mjs --instance $I scene-ready.js | grep -q '"ready": true'; do sleep 3; done
node $X/shots.mjs --instance $I /tmp/$I-shots 2
```

The second pref lets the mock run: the sidebar starts only agents zenius can
hold to the browser (Claude Code, for now), and greys out any other agent
unless `zenius.agentSidebar.allowUnknownAgents` is true (the observe layer's
limits, `agent-sidebar/workspace.sys.mjs`). A run without it shows both mocks
greyed out, and no agent starts.

Each `SCENARIO:flights` run names its zenius task "Tokyo flights". Until
the SDK's fix (a taken name gets a number), a second run while the first is
open or held joins the first, so stop or close it first.

The scene takes about 20 s on the mock. With a real `claude` agent in the
config, the tab's chat and the shown task run on it instead, which is how
the sidebar's shots for the user are made, and which takes the network.
