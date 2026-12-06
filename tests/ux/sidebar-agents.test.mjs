// zenius's agent sidebar (docs/agent-sidebar.md), headless: which agents it
// offers, and what doctor reads of it (ui.sidebarStatus and the file's marker
// line): the mock's; with no config.json, the user's Claude Code and Codex
// through zenius's adapters, or what to install and run; and its two modes:
// Chat about the tab in view, and a task in Work that startWorkChat starts.
// The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { ASK_IN_TAB, chrome, config, dir, FIX, h, PICKER, PREF, received, run, startSidebar, stopSidebar, useMock, www, zenHome } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

const SCRIPT = new URL("../../runtime/JS/agent-sidebar.uc.js", import.meta.url).pathname;

/** A path as the sidebar's messages write it: in Zen's home folder, as `~/...`. A test's temporary folder can be there (TMPDIR). */
const typed = path => (zenHome && (path === zenHome || path.startsWith(zenHome + "/")) ? "~" + path.slice(zenHome.length) : path);

/** ui.sidebarStatus's windows in this suite's Zen: its one window, where the sidebar started, with no kind (sidebarstart.test.mjs has more). */
const ONE_WINDOW = { loaded: true, windows: 1, open: 1, failed: 0, perWindow: [{ sidebar: "started" }] };

test("the file carries doctor's marker among its first 20 lines, and a dev profile's sidebar reports itself with no agents", async () => {
  const head = readFileSync(SCRIPT, "utf8").split("\n").slice(0, 20).map(line => line.trim());
  assert.ok(head.includes("// zenius: agent-sidebar"), "the marker line");
  const status = await h.call("ui.sidebarStatus", {});
  assert.deepEqual(status, { ...ONE_WINDOW, config: "none", configPath: "none" });
});

test("ui.sidebarStatus names the config it reads, and says when it's missing; what the built-in agents found comes only where the sidebar would use them ('builtin' here), never for a path a test or a dev Zen set", async () => {
  // A machine with nothing installed, rather than this one's own folders.
  const empty = builtinMachine("status-empty", { node: null, adapters: [], clis: [] });
  try {
    await useMock();
    assert.deepEqual(await h.call("ui.sidebarStatus", {}), { ...ONE_WINDOW, config: "found", configPath: config });
    const gone = join(dir, "nowhere.json");
    await chrome(`
      Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_ROOT)}, arg.root);
      Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_SEARCH)}, arg.bin);
      Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg.gone);
      return true;
    `, { ...empty, gone });
    assert.deepEqual(await h.call("ui.sidebarStatus", {}), { ...ONE_WINDOW, config: "missing", configPath: gone });
    await chrome(`Services.prefs.setStringPref(${JSON.stringify(PREF)}, "builtin"); return true;`);
    assert.deepEqual(await h.call("ui.sidebarStatus", {}), {
      ...ONE_WINDOW,
      config: "missing",
      configPath: "builtin",
      builtin: {
        agents: [],
        folder: empty.root,
        node: null,
        clis: { claude: null, codex: null, gemini: null },
        adapters: { claude: false, codex: false },
        missing: `No agent found. Install Claude Code (curl -fsSL https://claude.ai/install.sh | bash) or Codex (curl -fsSL https://chatgpt.com/codex/install.sh | sh) in Terminal, then run claude or codex there to sign in; run zenius's installer again, for its agent adapters in ${typed(empty.root)}.`,
      },
    });
  } finally {
    await chrome(`
      Services.prefs.clearUserPref(${JSON.stringify(PREF_BUILTIN_ROOT)});
      Services.prefs.clearUserPref(${JSON.stringify(PREF_BUILTIN_SEARCH)});
      Services.prefs.setStringPref(${JSON.stringify(PREF)}, "none");
      return true;
    `);
  }
});

// The sidebar's built-in agents (builtin.sys.mjs): without a config.json of
// the user's own, the user's Claude Code and Codex, through the adapters
// zenius's installer puts in ~/.zenius/agents, run by its link to Node.
const PREF_BUILTIN_ROOT = "uc.agent-sidebar.builtin-root";
const PREF_BUILTIN_SEARCH = "uc.agent-sidebar.builtin-search";
const SYSTEM_PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
/**
 * A stand-in for a machine's install: `agents` as ~/.zenius/agents (`node` a
 * link to this Node, or a broken one; each adapter's dist/index.js a script
 * that runs the ACP mock), `bin` with the CLIs (empty commands). The sidebar
 * reads it with uc.agent-sidebar.config "builtin" (`config`), the tests'
 * value: the built-in agents come only while the pref is unset and the
 * user's own config.json is absent, never for a path a test or a dev Zen set.
 */
function builtinMachine(name, { node = "link", adapters = ["claude", "codex"], clis = ["claude", "codex"] } = {}) {
  const base = join(dir, "builtin", name);
  const root = join(base, "agents");
  const bin = join(base, "bin");
  mkdirSync(root, { recursive: true });
  mkdirSync(bin, { recursive: true });
  if (node === "link") {
    symlinkSync(process.execPath, join(root, "node"));
  } else if (node === "broken") {
    symlinkSync(join(base, "removed", "node"), join(root, "node"));
  }
  const adapter = {};
  for (const id of adapters) {
    const pkg = id === "claude" ? "claude-agent-acp" : "codex-acp";
    const folder = join(root, "node_modules", "@agentclientprotocol", pkg, "dist");
    mkdirSync(folder, { recursive: true });
    adapter[id] = join(folder, "index.js");
    const args = [join(FIX, "mock_agent.py"), join(dir, "logs", `builtin-${name}-${id}.log`), ...(id === "claude" ? ["--claude"] : [])];
    writeFileSync(
      adapter[id],
      `// A stand-in for ${pkg}: the tests' ACP mock.\nconst { spawn } = require("node:child_process");\nconst child = spawn("python3", ${JSON.stringify(args)}, { stdio: "inherit" });\nchild.on("exit", code => process.exit(code ?? 1));\n`
    );
  }
  for (const id of clis) {
    writeFileSync(join(bin, id), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, id), 0o755);
  }
  return { root, bin, adapter, config: "builtin", missing: join(base, "user", "config.json"), log: id => join(dir, "logs", `builtin-${name}-${id}.log`) };
}
/** Chrome JS: the sidebar reads `arg`'s machine, the config pref `arg.config`; loadConfig's result or its error. */
const USE_BUILTIN = `
  Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_ROOT)}, arg.root);
  Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_SEARCH)}, arg.bin);
  Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg.config);
  const AS = win.ucAgentSidebar.AgentService;
  try {
    return { config: await AS.loadConfig(), builtin: !!AS.builtin };
  } catch (e) {
    return { error: e.message, config: AS.config, builtin: !!AS.builtin };
  }
`;
const leaveBuiltin = () =>
  chrome(`
    Services.prefs.clearUserPref(${JSON.stringify(PREF_BUILTIN_ROOT)});
    Services.prefs.clearUserPref(${JSON.stringify(PREF_BUILTIN_SEARCH)});
    return true;
  `);

test("without a config.json, the sidebar offers the user's Claude Code and Codex through zenius's adapters: Node by its link in ~/.zenius/agents, each adapter's script, the CLI in CLAUDE_CODE_EXECUTABLE or CODEX_PATH, their folders first in PATH, Claude first; a Chat question goes through the built-in Claude end to end, and its hooks run on the same Node", async () => {
  const m = builtinMachine("full");
  try {
    const out = await chrome(USE_BUILTIN, m);
    const path = [m.root, dirname(realpathSync(process.execPath)), m.bin, ...SYSTEM_PATH].join(":");
    assert.deepEqual(out, {
      builtin: true,
      config: {
        default: "claude",
        agents: {
          claude: { name: "Claude Code", command: join(m.root, "node"), args: [m.adapter.claude], env: { CLAUDE_CODE_EXECUTABLE: join(m.bin, "claude"), PATH: path } },
          codex: { name: "Codex", command: join(m.root, "node"), args: [m.adapter.codex], env: { CODEX_PATH: join(m.bin, "codex"), PATH: path } },
        },
      },
    });
    const more = await chrome(`
      const AS = win.ucAgentSidebar.AgentService;
      const { adapterOf, hookCommand } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/workspace.sys.mjs");
      const agents = AS.config.agents;
      return {
        adapters: { claude: adapterOf(agents.claude), codex: adapterOf(agents.codex) },
        available: { claude: AS.harnessAvailable("claude").ok, codex: AS.harnessAvailable("codex").ok },
        hook: hookCommand(agents.claude, "chat", AS.base),
        status: await ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/sidebarstatus.sys.mjs").sidebarStatus(),
      };
    `);
    assert.deepEqual(more.adapters, { claude: "claude", codex: "codex" }, "each is recognized as its adapter, so its limits apply");
    assert.deepEqual(more.available, { claude: true, codex: true });
    assert.ok(more.hook.startsWith(`'${join(m.root, "node")}' `), `the hooks run on the same Node: ${more.hook}`);
    assert.deepEqual(more.status.builtin, {
      agents: ["claude", "codex"],
      folder: m.root,
      node: join(m.root, "node"),
      clis: { claude: join(m.bin, "claude"), codex: join(m.bin, "codex"), gemini: null },
      adapters: { claude: true, codex: true },
      missing: null,
    });
    assert.equal(more.status.config, "builtin");
    // A Chat question, on the built-in Claude.
    const question = `BUILTIN question ${run}`;
    const asked = await chrome(ASK_IN_TAB, { url: `${www()}/zen-ux/links.html?builtin`, question });
    assert.equal(asked.busy, false);
    assert.deepEqual(asked.notes, [], "no error");
    const prompts = readFileSync(m.log("claude"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(msg => msg.method === "session/prompt");
    assert.ok(prompts.some(msg => msg.params.prompt.some(b => b.type === "text" && b.text.includes(question))), "the built-in Claude's adapter got the question");
  } finally {
    await leaveBuiltin();
    await useMock();
  }
});

test("without a config.json, what's missing is one line: no CLI, no adapters, Node's link broken; one CLI alone is offered alone; a config.json the pref names wins, a missing one or one that can't be read fails as before, though the built-ins could run (a test's or a dev Zen's path must never run the user's own Claude Code), and 'none' means no agents", async () => {
  const machines = {
    noCli: builtinMachine("no-cli", { clis: [] }),
    noAdapters: builtinMachine("no-adapters", { adapters: [] }),
    broken: builtinMachine("broken-node", { node: "broken" }),
    codexOnly: builtinMachine("codex-only", { clis: ["codex"] }),
  };
  const bad = join(dir, "builtin", "bad.json");
  writeFileSync(bad, "{ not json");
  try {
    const out = {};
    for (const [name, m] of Object.entries(machines)) {
      out[name] = await chrome(USE_BUILTIN, m);
    }
    // A config the pref names, a missing one, an unreadable one, then none, each with a full machine there.
    const full = builtinMachine("beside-config");
    out.own = await chrome(USE_BUILTIN, { ...full, config });
    out.missing = await chrome(USE_BUILTIN, { ...full, config: full.missing });
    out.unreadable = await chrome(USE_BUILTIN, { ...full, config: bad });
    out.none = await chrome(USE_BUILTIN, { ...full, config: "none" });
    assert.deepEqual(out.noCli, { error: NO_CLI, config: null, builtin: false });
    assert.deepEqual(out.noAdapters, { error: `No agent found. Run zenius's installer again, for its agent adapters in ${typed(machines.noAdapters.root)}.`, config: null, builtin: false });
    assert.deepEqual(out.broken, { error: `No agent found. Run zenius's installer again, since its link to Node (${typed(join(machines.broken.root, "node"))}) is missing or broken.`, config: null, builtin: false });
    assert.equal(out.codexOnly.config.default, "codex");
    assert.deepEqual(Object.keys(out.codexOnly.config.agents), ["codex"], "only the agent whose CLI is there");
    assert.deepEqual(Object.keys(out.own.config.agents), ["mock", "mockclaude"], "the user's own config wins");
    assert.equal(out.own.builtin, false);
    assert.deepEqual(out.missing, { error: `No agent configured (could not read ${full.missing}). Run install.sh first.`, config: null, builtin: false }, "a path the pref names that's missing fails as before");
    assert.match(out.unreadable.error, /^No agent configured \(could not read /, "an unreadable config fails as before");
    assert.equal(out.unreadable.builtin, false);
    assert.deepEqual(out.none, { config: null, builtin: false });
    assert.equal(existsSync(dirname(full.missing)), false, "nothing was written where that config.json would be");
  } finally {
    await leaveBuiltin();
    await useMock();
  }
});

// With neither CLI: each vendor's install command (checked against their
// docs), the CLI to run once to sign in, and that no restart is needed.
const NO_CLI =
  "No agent found. Install Claude Code (curl -fsSL https://claude.ai/install.sh | bash) or Codex (curl -fsSL https://chatgpt.com/codex/install.sh | sh) in Terminal, then run claude or codex there to sign in. The sidebar finds it without a restart.";
// The same as the panel lays it out (fillNoAgent): each install command on
// a line of its own, under its agent's name.
const NO_CLI_LINES = [
  "No agent found. Install one in Terminal:",
  "Claude Code: curl -fsSL https://claude.ai/install.sh | bash",
  "Codex: curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  "Then run claude or codex there to sign in. The sidebar finds it without a restart.",
];
// Where each command may break: at a space, a pipe going with its shell. A
// URL breaks between its pieces too, only where it can't fit whole (the
// test's sweep down to a Mac's narrowest sidebar).
const NO_CLI_WORDS = [
  ["curl", "-fsSL", "https://claude.ai/install.sh", "| bash"],
  ["curl", "-fsSL", "https://chatgpt.com/codex/install.sh", "| sh"],
];

test("with no agent, the empty chat says what to install and run to sign in, each command on a line of its own as code to copy, in place of the hints, and a question's error says it the same way; a CLI installed while Zen runs is found with no restart, as a question goes out, the picker opens or the box takes the focus; a chat made while none could run goes to the agent installed", async () => {
  await useMock();
  const later = builtinMachine("later", { clis: [] });
  const focus = builtinMachine("later-focus", { clis: [] });
  try {
    const out = await chrome(
      `${PICKER}
      const install = async (m, name) => {
        const path = PathUtils.join(m.bin, name);
        await IOUtils.writeUTF8(path, "#!/bin/sh\\nexit 0\\n");
        await IOUtils.setPermissions(path, 0o755);
      };
      const useMachine = async m => {
        Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_ROOT)}, m.root);
        Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_SEARCH)}, m.bin);
        Services.prefs.setStringPref(${JSON.stringify(PREF)}, "builtin");
        await AS.loadConfig().catch(() => {});
        await usePanel();
        const tab = win.gBrowser.addTab(arg.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        tabs.push(tab);
        win.gBrowser.selectedTab = tab;
        await S.until(() => tab.linkedBrowser.currentURI.spec === arg.url && !tab.hasAttribute("busy"));
        return g.conversationFor(tab);
      };
      // A laid-out no-agent line (fillNoAgent): each part's text, an install
      // as "<agent>: <command>", whether each command's words stayed whole,
      // one line box each, and the words each command breaks between.
      const laid = el => ({
        lines: [...el.children].map(c => (c.classList.contains("install") ? c.querySelector(".agent").textContent + ": " + c.querySelector("code").textContent : c.textContent)),
        whole: [...el.querySelectorAll(".install code span")].every(s => s.getClientRects().length === 1),
        words: [...el.querySelectorAll(".install code")].map(c => [...c.children].map(s => s.textContent)),
      });
      const width = el => Math.round(el.getBoundingClientRect().width);
      const view = () => ({
        line: $("no-agent").hidden ? null : { ...laid($("no-agent")), align: doc.defaultView.getComputedStyle($("no-agent")).textAlign },
        code: [...$("no-agent").querySelectorAll("code")].map(c => c.textContent),
        hints: doc.defaultView.getComputedStyle(doc.querySelector("#empty .chat-only")).display !== "none",
        picker: !$("pick").hidden,
        box: $("input").placeholder,
      });
      try {
        const res = {};
        // The panel finds no agent as it loads.
        const shown = () => S.until(() => !$("no-agent").hidden).catch(() => {});
        let conv = await useMachine(arg.later);
        await shown();
        res.none = view();
        res.widths = { line: width($("no-agent")) };
        // Narrower, down to the line in Zen's narrowest sidebar (its
        // min-width, 14em): here, and on a Mac, whose 13 px font makes that
        // line about 158 px, so the sweep goes to 150 px at least. No command
        // scrolls, since a URL breaks between its pieces (commandWord), and
        // only where it can't fit on a line of its own; and each command
        // still copies as itself.
        const line = $("no-agent");
        const box = win.document.getElementById("sidebar-box");
        const narrowest = Math.min(150, Math.ceil(parseFloat(win.getComputedStyle(box).minWidth) - (box.getBoundingClientRect().width - line.getBoundingClientRect().width)));
        const sel = doc.defaultView.getSelection();
        res.narrow = { narrowest, problems: [], codexLines: 0 };
        for (let w = res.widths.line; narrowest > 0; w = Math.max(narrowest, w - 10)) {
          line.style.width = w + "px";
          for (const [i, code] of [...line.querySelectorAll(".install code")].entries()) {
            const pieces = [...code.querySelectorAll(".url > span")];
            const style = doc.defaultView.getComputedStyle(code);
            const room = code.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const whole = pieces.reduce((sum, p) => sum + p.getBoundingClientRect().width, 0);
            const lines = new Set(pieces.map(p => Math.round(p.getBoundingClientRect().top))).size;
            sel.selectAllChildren(code);
            const copied = sel.toString();
            sel.removeAllRanges();
            const say = what => res.narrow.problems.push(w + " px, block " + i + ": " + what);
            if (pieces.length < 3) say("no URL in pieces");
            if (code.scrollWidth > code.clientWidth + 1) say("scrolls");
            if (!pieces.every(p => p.getClientRects().length === 1)) say("a piece broke");
            if (whole < room - 1 && lines > 1) say("the URL broke where it fits on a line of its own");
            if (copied !== code.textContent) say("copies as " + JSON.stringify(copied));
            if (i === 1 && w === narrowest) res.narrow.codexLines = lines;
          }
          if (w === narrowest) break;
        }
        line.style.width = "";
        // A question with no agent: its error says the line, laid out the
        // same way, from loadConfig as it would start a process, or from
        // mustRun when an earlier test's process still runs in this suite's
        // Zen. mustRun's alone too, since only one of them speaks here.
        await ask(conv, "NONE " + arg.run);
        // It's drawn on the panel's next render (scheduleRender).
        const lastError = () => [...doc.querySelectorAll("#messages .msg.error")].at(-1);
        await S.until(() => lastError()?.textContent.startsWith("No agent found."), 3000).catch(() => {});
        const failed = lastError();
        res.failed = { text: conv.messages.findLast(m => m.role === "error")?.text ?? null, laid: failed?.classList.contains("no-agent-line") ? laid(failed) : null };
        res.widths.error = failed ? width(failed) : null;
        try {
          AS.mustRun("claude");
          res.mustRun = "may run";
        } catch (e) {
          res.mustRun = e.message;
        }
        // Codex alone, installed meanwhile: the question finds it, and the
        // chat, made on Claude Code while none could run, goes to it.
        await install(arg.later, "codex");
        await ask(conv, "LATER " + arg.run);
        res.asked = { ...view(), agent: conv.harness, answer: (conv.messages.findLast(m => m.role === "assistant")?.text ?? "").split(" | ")[0] };
        // Claude Code isn't installed yet: the sidebar says so, naming no config.json.
        res.claudeMissing = { reason: AS.harnessAvailable("claude").reason, start: await AS.connection("claude", "chat").then(() => "started", e => e.message) };
        // Then Claude Code: the picker finds it.
        await install(arg.later, "claude");
        await openPicker();
        await S.until(() => bar()?.length === 2);
        res.bar = bar();
        key("Escape");
        // Another machine: the box's focus finds Claude Code.
        conv = await useMachine(arg.focus);
        await shown();
        res.focusNone = view().line !== null;
        await install(arg.focus, "claude");
        $("input").dispatchEvent(new doc.defaultView.FocusEvent("focus"));
        await S.until(() => $("no-agent").hidden);
        res.focused = { ...view(), agent: conv.harness };
        return res;
      } finally {
        Services.prefs.clearUserPref(${JSON.stringify(PREF_BUILTIN_ROOT)});
        Services.prefs.clearUserPref(${JSON.stringify(PREF_BUILTIN_SEARCH)});
        done();
      }
    `,
      { later, focus, url: `${www()}/zen-ux/links.html?later`, run }
    );
    assert.deepEqual(
      out.none,
      {
        line: { lines: NO_CLI_LINES, whole: true, words: NO_CLI_WORDS, align: "start" },
        code: ["curl -fsSL https://claude.ai/install.sh | bash", "curl -fsSL https://chatgpt.com/codex/install.sh | sh", "claude", "codex"],
        hints: false,
        picker: false,
        box: "no agent found",
      },
      "the line, left-aligned, each command on its own line as code whose words stay whole, no hints and no picker, and a box that names no config.json"
    );
    assert.ok(out.narrow.narrowest > 0 && out.narrow.narrowest <= 150, `the sweep reached a line no wider than a Mac's narrowest sidebar's (it ended at ${out.narrow.narrowest} px)`);
    assert.deepEqual(out.narrow.problems, [], "down to the narrowest sidebar, no command scrolls, a URL breaks only between its pieces and only where it can't fit whole, and each copies as itself");
    assert.ok(out.narrow.codexLines > 1, "in the narrowest sidebar, Codex's URL breaks: the sweep reached the case the pieces are for");
    assert.deepEqual(out.failed, { text: NO_CLI, laid: { lines: NO_CLI_LINES, whole: true, words: NO_CLI_WORDS } }, "the question's error: the one line, laid out as in the empty chat");
    assert.equal(out.widths.error, out.widths.line, "the empty chat's line is as wide as the messages' column, where the error shows it, so both wrap alike");
    assert.equal(out.mustRun, NO_CLI, "a question through a process that runs from before gets the same line");
    assert.deepEqual(out.asked, { line: null, code: [], hints: true, picker: true, box: "Ask about this page…", agent: "codex", answer: `Echo: LATER ${run}` }, "Codex answered, with no restart");
    assert.ok(received(later.log("codex")).some(m => m.method === "session/prompt"), "through the built-in Codex");
    assert.equal(out.claudeMissing.reason, "Claude Code isn't installed", "with the built-in agents, a missing one isn't installed, not missing from a config.json");
    // connection()'s own words, or mustRun's when an earlier test's Claude
    // Code process still runs in this suite's Zen.
    assert.match(out.claudeMissing.start, /^(Claude Code can't run in the sidebar: )?Claude Code isn't installed\.$/);
    assert.deepEqual(out.bar, ["Claude", "GPT (open)"], "Claude Code joins the picker");
    assert.equal(out.focusNone, true);
    assert.deepEqual(out.focused, { line: null, code: [], hints: true, picker: true, box: "Ask about this page…", agent: "claude" }, "the box's focus found Claude Code");
  } finally {
    await leaveBuiltin();
    await useMock();
  }
});

// The agents' config.json, where the sidebar reads it while the pref is unset:
// zenius's own folder.
const USER_CONFIG = join(homedir(), "Library", "Application Support", "zenius-agent-sidebar", "config.json");

test("with the pref unset and no config.json of the user's own, the sidebar offers the built-in agents, says so to doctor, and writes nothing where that file would be", { skip: existsSync(USER_CONFIG) && "this machine has the user's own config.json" }, async () => {
  const m = builtinMachine("unset");
  const folder = existsSync(dirname(USER_CONFIG));
  try {
    const out = await chrome(`
      Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_ROOT)}, arg.root);
      Services.prefs.setStringPref(${JSON.stringify(PREF_BUILTIN_SEARCH)}, arg.bin);
      Services.prefs.clearUserPref(${JSON.stringify(PREF)});
      const AS = win.ucAgentSidebar.AgentService;
      const { sidebarStatus } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/sidebarstatus.sys.mjs");
      try {
        const config = await AS.loadConfig();
        return { agents: Object.keys(config?.agents ?? {}), builtin: !!AS.builtin, status: await sidebarStatus() };
      } catch (e) {
        return { error: e.message };
      } finally {
        Services.prefs.setStringPref(${JSON.stringify(PREF)}, "none");
      }
    `, m);
    assert.deepEqual(out.agents, ["claude", "codex"]);
    assert.equal(out.builtin, true);
    assert.equal(out.status.config, "builtin");
    assert.equal(out.status.configPath, USER_CONFIG);
    assert.deepEqual(out.status.builtin.agents, ["claude", "codex"]);
    assert.equal(existsSync(dirname(USER_CONFIG)), folder, "nothing was written where the user's config.json would be");
  } finally {
    await leaveBuiltin();
    await useMock();
  }
});

test("Chat mode: the panel is about the tab in view; its header shows the page's title, its tooltip the title and the address with no query or fragment, and the directory's button, for the chats and the tasks", async () => {
  await useMock();
  const out = await chrome(`
    const tab = await S.openTab(${JSON.stringify(`${www()}/article.html?token=SECRET-HEADER#part`)});
    await S.openPanel();
    win.ucAgentSidebar.setMode("chat");
    const doc = S.panelDoc();
    await S.until(() => doc.documentElement.dataset.mode === "chat");
    const title = doc.getElementById("title")?.textContent ?? null;
    const dir = doc.getElementById("dir");
    const res = {
      mode: doc.documentElement.dataset.mode,
      title,
      tip: doc.getElementById("title")?.title ?? null,
      page: tab.linkedBrowser.contentTitle,
      dir: !!dir && !dir.hidden && dir.getClientRects().length > 0,
      label: dir?.getAttribute("aria-label") ?? null,
      dirTip: dir?.title ?? null,
    };
    win.ucAgentSidebar.setMode("work");
    await S.until(() => doc.documentElement.dataset.mode === "work");
    res.work = { label: dir?.getAttribute("aria-label") ?? null, dirTip: dir?.title ?? null };
    win.ucAgentSidebar.setMode("chat");
    win.gBrowser.removeTab(tab, { animate: false });
    return res;
  `);
  assert.equal(out.mode, "chat");
  assert.equal(out.title, out.page);
  assert.equal(out.tip, `${out.page}\n${www()}/article.html`, "the tooltip's address has no query or fragment, which may hold a token");
  assert.equal(out.dir, true, "the directory's button is Chat's too");
  assert.deepEqual({ label: out.label, dirTip: out.dirTip }, { label: "Chats and tasks", dirTip: "Chats and tasks" });
  assert.deepEqual(out.work, { label: "All tasks", dirTip: "All tasks" }, "Work's is the tasks'");
});

// zenius's hover and drag (fewer reloads, part 1), and its emulate_focus
// (issue #4): a running call's step reads as the server words it, before
// its result says the same.
test("hover, drag and emulate_focus read as the server words them while they run: Hover over \"<element>\", Drag \"<element>\" to \"<to_element>\", else to its to_target, and Turn on, or off, focus emulation", async () => {
  await useMock();
  const out = await chrome(`
    const A = win.ucAgentSidebar.AgentService;
    const conv = A.createTask({ source: "new" });
    const running = async (name, args) => {
      const turn = A.send(conv, { question: "HOLDTOOL:" + name + " " + JSON.stringify(args) });
      const shown = () => conv.messages.findLast(m => m.role === "tool" && m.zen === name && m.status === "in_progress");
      await S.until(shown, 10000);
      const step = shown()?.step ?? null;
      A.cancel(conv);
      await turn;
      return step;
    };
    try {
      return [
        await running("hover", { element: "Menu", target: "#menu" }),
        await running("drag", { element: "Card", target: "#card", to_element: "Done column", to_target: "#done" }),
        await running("drag", { target: "#card", to_target: "#done" }),
        await running("emulate_focus", {}),
        await running("emulate_focus", { enabled: false }),
      ];
    } finally {
      A.removeTask(conv);
    }
  `);
  assert.deepEqual(out, ['Hover over "Menu"', 'Drag "Card" to "Done column"', 'Drag "#card" to "#done"', "Turn on focus emulation", "Turn off focus emulation"]);
});

test("startWorkChat starts a task in Work mode: it resolves to the task's uid, the header shows the task's name, its steps read as lines, and the directory files it under Done when it ends", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "SCENARIO:weather", source: "urlbar" });
    const doc = S.panelDoc();
    await S.until(() => doc.documentElement.dataset.mode === "work");
    const conv = win.ucAgentSidebar.AgentService.tasks.get(uid);
    await S.until(() => conv && !conv.busy && conv.messages.length > 1, 60000);
    win.ucAgentSidebar.toggleDirectory();
    const drawer = V.drawer();
    await S.until(() => drawer && !drawer.hidden);
    const row = V.row(uid);
    const res = {
      uid: typeof uid,
      mode: doc.documentElement.dataset.mode,
      title: doc.getElementById("title")?.textContent ?? null,
      name: conv.title,
      steps: [...doc.querySelectorAll(".steps > .step")].map(s => ({ status: s.dataset.status, label: s.querySelector(".label")?.textContent ?? "" })),
      group: V.groupOf(row),
      current: row?.dataset.current ?? null,
    };
    win.ucAgentSidebar.closeDirectory();
    return res;
  `);
  assert.equal(out.uid, "string");
  assert.equal(out.mode, "work");
  assert.equal(out.title, out.name, "the header is the task's name");
  assert.ok(out.steps.length >= 2 && out.steps.every(s => s.label && s.status === "done"), JSON.stringify(out.steps));
  assert.match(out.steps[0].label, /^Open /);
  assert.equal(out.group, "done");
  assert.equal(out.current, "true");
});

// The address bar's '>' with the sidebar closed: the panel that loads reads
// the shown task as it attaches (attachPanel, workConversation), and a new
// chat its request hadn't listed yet read as one that's gone, so the
// sidebar's task became the newest listed one (the Mac's urlbar test, since
// 0.1.7 at least).
test("startWorkChat with the sidebar closed: the sidebar opens on the new task, and it stays the sidebar's task once the panel has loaded, with an earlier task listed", async () => {
  await useMock();
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    // An earlier task, listed, then the sidebar closed, which takes its panel away.
    await S.openPanel();
    const earlier = await startWorkChat(win, { text: "Earlier task", source: "new" });
    await S.until(() => A.tasks.get(earlier) && !A.tasks.get(earlier).busy, 10000);
    win.SidebarController.hide();
    await S.until(() => !win.SidebarController.isOpen);
    let uid = null;
    try {
      uid = await startWorkChat(win, { text: "Compare the flights", source: "urlbar" });
      const resolved = g.currentTask?.uid === uid;
      await S.until(() => S.panelDoc()?.documentElement.dataset.mode === "work", 10000);
      await S.sleep(500);
      return {
        resolved,
        current: g.currentTask?.uid === uid,
        title: S.panelDoc()?.getElementById("title")?.textContent ?? null,
        question: A.tasks.get(uid)?.messages.find(m => m.role === "user")?.text ?? null,
        open: win.SidebarController.isOpen,
      };
    } finally {
      for (const id of [uid, earlier]) {
        const conv = id && A.tasks.get(id);
        if (conv) A.removeTask(conv);
      }
    }
  `);
  assert.deepEqual(out, { resolved: true, current: true, title: "Compare the flights", question: "Compare the flights", open: true });
});
