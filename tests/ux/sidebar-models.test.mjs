// zenius's agent sidebar (docs/agent-sidebar.md), headless: the model picker
// (each family's newest models, each model's effort, no Default row, its
// note, a pick while the agent answers), a chat switched to another agent,
// the options file, the reads of the models each agent offers now, and how a
// chat comes back after its agent's process stopped. The reads of Gemini's
// are in tests/observe/sidebarlimits.test.mjs, and what Zen's quit or crash
// makes of one in sidebar-quit.test.mjs.
// The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chrome, config, dir, h, lastLine, PICKER, PREF, received, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// The model picker (the sidebar's, the user's pick D): two families, each
// from its mock's own list (MOCK_MODELS), with versions in the names.
const CLAUDE_MODELS = [["claude-opus-5-5", "Opus 5.5"], ["claude-sonnet-5-5", "Sonnet 5.5"], ["claude-opus-4-1", "Opus 4.1"], ["claude-haiku-4-5", "Haiku 4.5"]];
const GPT_MODELS = [["gpt-6-2", "GPT-6.2"], ["gpt-6-2-sol", "GPT-6.2 Sol"], ["gpt-5-6", "GPT-5.6"]];
/** A config with the picker's agents: "claude" (pclaude), "gpt" (pgpt) or both. */
function pickerConfig(families) {
  const base = JSON.parse(readFileSync(config, "utf8")).agents.mockclaude;
  const agents = {};
  if (families.includes("claude")) {
    agents.pclaude = { ...base, name: "Mock Claude", args: [...base.args.slice(0, 2), join(dir, "logs", "picker-claude.log"), "--claude"], env: { ...base.env, MOCK_MODELS: JSON.stringify(CLAUDE_MODELS) } };
  }
  if (families.includes("gpt")) {
    agents.pgpt = { ...base, name: "Mock GPT", args: [...base.args.slice(0, 2), join(dir, "logs", "picker-gpt.log")], env: { ...base.env, MOCK_MODELS: JSON.stringify(GPT_MODELS) } };
  }
  const out = join(dir, `config-picker-${families.join("-")}.json`);
  writeFileSync(out, JSON.stringify({ default: Object.keys(agents)[0], agents }, null, 2));
  return out;
}
/** A config with one Claude-like agent `id` on `models`, which may hold Claude Code's "default". */
function claudeConfig(id, models) {
  const base = JSON.parse(readFileSync(config, "utf8")).agents.mockclaude;
  const agent = { ...base, name: "Mock Claude", args: [...base.args.slice(0, 2), join(dir, "logs", `${id}.log`), "--claude"], env: { ...base.env, MOCK_MODELS: JSON.stringify(models) } };
  const out = join(dir, `config-${id}.json`);
  writeFileSync(out, JSON.stringify({ default: id, agents: { [id]: agent } }, null, 2));
  return out;
}

test("the model picker: each family's newest generation from its agent's own list (Claude 5.x hides 4.x, GPT-6 hides 5.6), with the chat's own older model kept; each row with its effort and a check on the chat's; a bar of families, Claude then GPT, gone with one family; keys: down moves, right opens the efforts and left closes them, typing filters, Esc closes the efforts first, then the picker, and the focus goes back to the composer", async () => {
  await useMock();
  const both = pickerConfig(["claude", "gpt"]);
  const one = pickerConfig(["claude"]);
  try {
    const out = await chrome(
      `${PICKER}
      try {
        await useConfig(arg.both);
        // The GPT agent reports its models in a chat of its own.
        await chat("pgpt", arg.url + "?gpt", "PICK gpt " + arg.run);
        const conv = await chat("pclaude", arg.url + "?claude", "PICK claude " + arg.run);
        await S.until(() => $("pick-model").textContent === "Opus 5.5");
        const res = { label: label() };
        await openPicker();
        res.focus = doc.activeElement === $("pick-search");
        res.claude = rows();
        res.bar = bar();
        res.first = active();
        key("ArrowDown");
        res.down = active();
        res.described = $("pick-search").getAttribute("aria-activedescendant") === doc.querySelector("#pick-list .pick-row.active")?.id;
        key("ArrowRight");
        res.efforts = $("pick-fly").hidden ? null : [...$("pick-fly").children].map(e => e.querySelector(".name").textContent);
        key("ArrowLeft");
        res.leftCloses = $("pick-fly").hidden;
        key("ArrowRight");
        key("Escape");
        res.escape = { efforts: !$("pick-fly").hidden, picker: !$("picker").hidden };
        type("son");
        res.filtered = rows().map(r => r.name);
        type("");
        $("pick-fam").querySelector('[data-harness="pgpt"]').click();
        await S.until(() => rows()[0]?.name.startsWith("GPT"));
        res.gpt = rows();
        res.gptBar = bar();
        key("Escape");
        res.closed = $("picker").hidden;
        res.focusBack = doc.activeElement === $("input");
        // The chat's own model stays when it's older.
        await AS.setSessionOption(conv, "model", "claude-opus-4-1");
        await openPicker();
        res.older = rows().map(r => r.name + (r.current ? " (current)" : ""));
        key("Escape");
        await AS.setSessionOption(conv, "model", "claude-opus-5-5");
        // With one family left, the bar goes.
        await useConfig(arg.one);
        await openPicker();
        res.oneBar = bar();
        res.oneRows = rows().map(r => r.name);
        key("Escape");
        return res;
      } finally {
        done();
      }
    `,
      { both, one, url: `${www()}/zen-ux/links.html`, run }
    );
    assert.equal(out.label, "Opus 5.5 · xhigh");
    assert.equal(out.focus, true, "the search field has the focus");
    assert.deepEqual(out.claude, [
      { name: "Opus 5.5", effort: "xhigh", current: true },
      { name: "Sonnet 5.5", effort: "xhigh", current: false },
    ]);
    assert.deepEqual(out.bar, ["Claude (open)", "GPT"]);
    assert.equal(out.first, "Opus 5.5", "the chat's model is active first");
    assert.equal(out.down, "Sonnet 5.5");
    assert.equal(out.described, true, "the search field names the active row for assistive technology");
    assert.deepEqual(out.efforts, ["low", "medium", "high", "xhigh"]);
    assert.equal(out.leftCloses, true);
    assert.deepEqual(out.escape, { efforts: false, picker: true }, "Esc closes the efforts first");
    assert.deepEqual(out.filtered, ["Sonnet 5.5"]);
    assert.deepEqual(out.gpt, [
      { name: "GPT-6.2", effort: "low", current: false },
      { name: "GPT-6.2 Sol", effort: "low", current: false },
    ]);
    assert.deepEqual(out.gptBar, ["Claude", "GPT (open)"]);
    assert.equal(out.closed, true);
    assert.equal(out.focusBack, true, "the focus goes back to the composer");
    assert.deepEqual(out.older, ["Opus 5.5", "Sonnet 5.5", "Opus 4.1 (current)"]);
    assert.equal(out.oneBar, null, "one family: no bar");
    assert.deepEqual(out.oneRows, ["Opus 5.5", "Sonnet 5.5"]);
  } finally {
    await useMock();
  }
});

test("the model picker: each model keeps its own effort: a pick in the efforts sets the model and its effort, another model keeps its own, picking the first again brings its effort back, and a new session starts on the last model with its effort", async () => {
  await useMock();
  const one = pickerConfig(["claude"]);
  try {
    const out = await chrome(
      `${PICKER}
      try {
        await useConfig(arg.one);
        const conv = await chat("pclaude", arg.url + "?efforts", "PICK efforts " + arg.run);
        const res = { start: now(conv) };
        // Opus 5.5 (the chat's), at high: its efforts open on its own (xhigh).
        await openPicker();
        key("ArrowRight");
        key("ArrowUp");
        key("Enter");
        await S.until(() => now(conv).effort === "high");
        res.opus = { ...now(conv), label: label() };
        // Sonnet 5.5, at low: its efforts open on the chat's (high).
        await openPicker();
        key("ArrowDown");
        key("ArrowRight");
        key("ArrowUp");
        key("ArrowUp");
        key("Enter");
        await S.until(() => now(conv).model === "claude-sonnet-5-5" && now(conv).effort === "low");
        res.sonnet = { ...now(conv), label: label() };
        // Opus 5.5 again, from its row: its own effort comes back.
        await openPicker();
        key("ArrowUp");
        key("Enter");
        await S.until(() => now(conv).model === "claude-opus-5-5");
        await S.until(() => now(conv).effort === "high");
        res.opusAgain = now(conv);
        // Sonnet 5.5 last, then a new chat: its session starts on Sonnet at low.
        await openPicker();
        key("ArrowDown");
        key("Enter");
        await S.until(() => now(conv).model === "claude-sonnet-5-5" && now(conv).effort === "low");
        res.efforts = JSON.parse(Services.prefs.getStringPref("uc.agent-sidebar.pclaude.efforts", "{}"));
        AS.reset(conv);
        await ask(conv, "PICK fresh " + arg.run);
        await S.until(() => now(conv).model === "claude-sonnet-5-5" && now(conv).effort === "low", 5000);
        res.fresh = now(conv);
        return res;
      } finally {
        done();
      }
    `,
      { one, url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(out.start, { model: "claude-opus-5-5", effort: "xhigh" });
    assert.deepEqual(out.opus, { model: "claude-opus-5-5", effort: "high", label: "Opus 5.5 · high" });
    assert.deepEqual(out.sonnet, { model: "claude-sonnet-5-5", effort: "low", label: "Sonnet 5.5 · low" });
    assert.deepEqual(out.opusAgain, { model: "claude-opus-5-5", effort: "high" });
    assert.deepEqual(out.efforts, { "claude-opus-5-5": "high", "claude-sonnet-5-5": "low" });
    assert.deepEqual(out.fresh, { model: "claude-sonnet-5-5", effort: "low" }, "a new session starts on the last model, with its own effort");
  } finally {
    await useMock();
  }
});

test("the model picker has no Default row: Claude Code's 'default' shows as the model the agent names for it (the longest whole name in its description), with no call to change it; a default the agent names nothing for starts the session on the newest generation's first model; either way with that model's own effort", async () => {
  await useMock();
  const unit = await chrome(`
    const A = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
    const opt = (models, current = "default") => ({ id: "model", currentValue: current, options: models.map(([value, name, description]) => ({ value, name, ...(description ? { description } : {}) })) });
    const list = [["default", "Default (recommended)", "Opus 5.5"], ["claude-opus-5", "Opus 5"], ["claude-opus-5-5", "Opus 5.5"], ["claude-sonnet-5-5", "Sonnet 5.5"], ["claude-haiku-4-5", "Haiku 4.5"]];
    const choices = list.map(([value, name]) => ({ value, name }));
    return {
      generations: ["Opus 5.5", "GPT-6.2 Sol", "6.2 Sol", "Haiku 4.5", "Default (recommended)", "o3"].map(name => A.modelGeneration({ name, value: "" })),
      fromValue: A.modelGeneration({ name: "", value: "claude-opus-5-5" }),
      newest: A.newestModels(choices).map(c => c.value),
      kept: A.newestModels(choices, "claude-haiku-4-5").map(c => c.value),
      named: A.concreteModel(opt(list), "default"),
      sonnet: A.concreteModel(opt([["default", "Default", "Sonnet 5.5 · for everyday tasks"], ...list.slice(1)]), "default"),
      unnamed: A.concreteModel(opt([["default", "Default"], ...list.slice(1)]), "default"),
      own: A.concreteModel(opt(list), "claude-sonnet-5-5"),
    };
  `);
  assert.deepEqual(unit, {
    generations: [5, 6, 6, 4, null, 3],
    fromValue: 5,
    newest: ["default", "claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-5"],
    kept: ["default", "claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"],
    named: "claude-opus-5-5",
    sonnet: "claude-sonnet-5-5",
    unnamed: "claude-opus-5",
    own: "claude-sonnet-5-5",
  });

  const named = claudeConfig("pdefault", [["default", "Default (recommended)", "Opus 5.5"], ...CLAUDE_MODELS]);
  const unnamed = claudeConfig("punnamed", [["default", "Default (recommended)"], ...CLAUDE_MODELS]);
  try {
    const out = await chrome(
      `${PICKER}
      try {
        const res = {};
        for (const [id, path] of [["pdefault", arg.named], ["punnamed", arg.unnamed]]) {
          Services.prefs.setStringPref("uc.agent-sidebar." + id + ".efforts", JSON.stringify({ "claude-opus-5-5": "high" }));
          await useConfig(path);
          const conv = await chat(id, arg.url + "?" + id, "PICK " + id + " " + arg.run);
          await S.until(() => label() === "Opus 5.5 · high" && now(conv).effort === "high");
          await openPicker();
          res[id] = { now: now(conv), label: label(), rows: rows() };
          key("Escape");
        }
        return res;
      } finally {
        done();
      }
    `,
      { named, unnamed, url: `${www()}/zen-ux/links.html`, run }
    );
    const calls = id =>
      readFileSync(join(dir, "logs", `${id}.log`), "utf8")
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line))
        .filter(m => m.method === "session/set_config_option")
        .map(m => `${m.params.configId}=${m.params.value}`);
    const rows = [
      { name: "Opus 5.5", effort: "high", current: true },
      { name: "Sonnet 5.5", effort: "high", current: false },
    ];
    assert.deepEqual(out.pdefault, { now: { model: "default", effort: "high" }, label: "Opus 5.5 · high", rows }, "named: the session stays on default, shown as Opus 5.5");
    assert.deepEqual(calls("pdefault"), ["effort=high"], "no call changes the model");
    assert.deepEqual(out.punnamed, { now: { model: "claude-opus-5-5", effort: "high" }, label: "Opus 5.5 · high", rows }, "unnamed: the session runs the model the label shows");
    assert.deepEqual(calls("punnamed"), ["model=claude-opus-5-5", "effort=high"]);
  } finally {
    await useMock();
  }
});

test("the model picker's note: in a Chat with messages, another family's models say picking one starts a new chat (the list's description, and that family's tab's tooltip); none on the chat's own family, in a chat without messages, or in a task, whose other families stay disabled; the chat keeps its messages until a pick, which starts it over on that family", async () => {
  await useMock();
  const both = pickerConfig(["claude", "gpt"]);
  try {
    const out = await chrome(
      `${PICKER}
      // The note describes the list and the search field, which keeps the
      // focus (aria-activedescendant); hidden, it describes neither.
      const by = id => $(id).getAttribute("aria-describedby");
      const note = () => ($("pick-note").hidden ? (by("pick-list") || by("pick-search") ? "described while hidden" : null) : { text: $("pick-note").textContent, list: by("pick-list") === "pick-note", search: by("pick-search") === "pick-note" });
      const tabOf = harness => $("pick-fam").querySelector('[data-harness="' + harness + '"]');
      const family = async harness => {
        tabOf(harness).click();
        await S.until(() => tabOf(harness)?.getAttribute("aria-selected") === "true");
      };
      let task = null;
      try {
        await useConfig(arg.both);
        // The GPT agent reports its models in a chat of its own.
        await chat("pgpt", arg.url + "?note-gpt", "PICK note gpt " + arg.run);
        const conv = await chat("pclaude", arg.url + "?note-claude", "PICK note claude " + arg.run);
        const res = {};
        await openPicker();
        res.own = note();
        await family("pgpt");
        res.other = note();
        res.tips = { pgpt: tabOf("pgpt").title, pclaude: tabOf("pclaude").title };
        await family("pclaude");
        res.back = note();
        res.untouched = { harness: conv.harness, messages: conv.messages.length > 0 };
        // A pick there starts the chat over on that family.
        await family("pgpt");
        doc.querySelector("#pick-list .pick-row").click();
        await S.until(() => conv.harness === "pgpt");
        res.picked = { harness: conv.harness, messages: conv.messages.length };
        // A chat without messages: no note.
        await openPicker();
        await family("pclaude");
        res.empty = note();
        key("Escape");
        // A task: its other family stays disabled, with no note.
        const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
        const uid = await startWorkChat(win, { text: "PICK note task " + arg.run, source: "urlbar" });
        task = AS.tasks.get(uid);
        await S.until(() => task && !task.busy && task.messages.length > 0 && g.mode === "work", 30000);
        await openPicker();
        const other = $("pick-fam").querySelector('[data-harness]:not([aria-selected="true"])');
        res.task = { harness: task.harness, other: other?.dataset.harness ?? null, disabled: other?.disabled ?? null, tip: other?.title ?? null, note: note() };
        key("Escape");
        return res;
      } finally {
        if (task) AS.removeTask(task);
        g.setMode("chat");
        done();
      }
    `,
      { both, url: `${www()}/zen-ux/links.html`, run }
    );
    const NOTE = { text: "Picking a model here starts a new chat", list: true, search: true };
    assert.equal(out.own, null, "the chat's own family has no note");
    assert.deepEqual(out.other, NOTE, "the other family's list and the search field have the note, as their description");
    assert.deepEqual(out.tips, { pgpt: "Mock GPT: picking one of its models starts a new chat", pclaude: "Mock Claude" }, "the other family's tab says so in its tooltip");
    assert.equal(out.back, null, "the note goes on the chat's own family");
    assert.deepEqual(out.untouched, { harness: "pclaude", messages: true }, "the chat keeps its messages until a pick");
    assert.deepEqual(out.picked, { harness: "pgpt", messages: 0 }, "a pick there starts the chat over on that family");
    assert.equal(out.empty, null, "a chat without messages has no note");
    assert.deepEqual(out.task, { harness: "pgpt", other: "pclaude", disabled: true, tip: "Mock Claude: a task keeps the agent it started with", note: null }, "a task's other family stays disabled, with no note");
  } finally {
    await useMock();
  }
});

test("the model picker while the agent answers: it stays usable, and a pick there, of a model or only an effort, shows and is saved at once, with no note, and reaches the session when the turn ends, before the queued message, which runs with it; a steer joins the running turn on its model; a turn that ends by Stop, by failure or after a declined ask applies the pick too, Claude Code's and Codex's alike; the other agent's models, which start a new chat, wait for the answer; a pick the agent refuses says so as before", async () => {
  await useMock();
  const both = pickerConfig(["claude", "gpt"]);
  try {
    const out = await chrome(
      `${PICKER}
      const tabOf = harness => $("pick-fam").querySelector('[data-harness="' + harness + '"]');
      const answer = conv => conv.messages.findLast(m => m.role === "assistant")?.text ?? "";
      const said = conv => conv.messages.filter(m => m.role === "note" || m.role === "error").map(m => m.text);
      // A model's row, with its own effort or with one from its efforts.
      const pick = async (name, effort = null) => {
        await openPicker();
        for (let i = 0; i < 4; i++) key("ArrowUp");
        for (let i = 0; i < 4 && active() !== name; i++) key("ArrowDown");
        if (!effort) {
          key("Enter");
          return;
        }
        key("ArrowRight");
        await S.until(() => !$("pick-fly").hidden);
        $("pick-fly").querySelector('.pick-eff[data-value="' + effort + '"]').click();
      };
      const kept = () => ({
        model: Services.prefs.getStringPref("uc.agent-sidebar.pclaude.model", ""),
        efforts: JSON.parse(Services.prefs.getStringPref("uc.agent-sidebar.pclaude.efforts", "{}")),
      });
      try {
        await useConfig(arg.both);
        const conv = await chat("pclaude", arg.url + "?held", "PICK held " + arg.run);
        await S.until(() => label() === "Opus 5.5 · xhigh");
        const res = { session: conv.sessionId };
        // Open on the other family as a turn starts, the picker stays open,
        // back on the chat's own family: the other one starts a new chat.
        await openPicker();
        tabOf("pgpt").click();
        await S.until(() => tabOf("pgpt").getAttribute("aria-selected") === "true");
        const turn = AS.send(conv, { question: "SLOW held " + arg.run });
        await S.until(() => conv.busy && answer(conv).startsWith("word0"), 15000);
        res.busy = { enabled: !$("pick").disabled, open: !$("picker").hidden, bar: bar(), other: { disabled: tabOf("pgpt").disabled, tip: tabOf("pgpt").title }, note: $("pick-note").hidden };
        // Sonnet 5.5 at low, while the agent answers.
        const count = conv.messages.length;
        const hint = $("input").placeholder;
        await pick("Sonnet 5.5", "low");
        res.picked = { label: label(), session: now(conv), saved: kept(), added: conv.messages.slice(count).map(m => m.role), hint: $("input").placeholder === hint };
        await openPicker();
        res.rows = rows();
        key("Escape");
        // A steer joins the running turn; a queued message waits for its end.
        await AS.steer(conv, { question: "steer held " + arg.run });
        AS.enqueue(conv, { question: "PICK next " + arg.run });
        await turn;
        await S.until(() => !conv.busy && answer(conv).startsWith("Echo: PICK next"), 15000);
        res.next = { ran: answer(conv).split(" | ").at(-1), label: label(), session: now(conv) };
        await openPicker();
        res.idle = { disabled: tabOf("pgpt").disabled, tip: tabOf("pgpt").title };
        key("Escape");
        // An effort alone, the same way; the turn ends by Stop.
        const held = AS.send(conv, { question: "HOLDTURN held " + arg.run });
        await S.until(() => conv.busy && answer(conv).startsWith("word0"), 15000);
        await pick("Sonnet 5.5", "high");
        res.effort = { label: label(), session: now(conv) };
        $("stop").click();
        await held;
        await S.until(() => !conv.busy && now(conv).effort === "high", 10000);
        res.stopped = now(conv);
        // A turn that fails.
        const failing = AS.send(conv, { question: "FAILLATER held " + arg.run });
        await S.until(() => conv.busy, 15000);
        await pick("Opus 5.5");
        res.failing = { label: label(), session: now(conv) };
        await failing;
        await S.until(() => !conv.busy && now(conv).model === "claude-opus-5-5", 10000);
        res.failed = now(conv);
        // A turn whose ask the user declines.
        const asking = AS.send(conv, { question: "ASKFORM held " + arg.run });
        await S.until(() => doc.querySelector("#messages .msg.ask .ask-skip"), 15000);
        await pick("Sonnet 5.5");
        res.asking = { label: label(), session: now(conv) };
        doc.querySelector("#messages .msg.ask .ask-skip").click();
        await asking;
        await S.until(() => !conv.busy && now(conv).model === "claude-sonnet-5-5", 10000);
        res.declined = now(conv);
        res.said = said(conv);
        // Codex the same way.
        const gpt = await chat("pgpt", arg.url + "?held-gpt", "PICK held gpt " + arg.run);
        await S.until(() => label() === "GPT-6.2 · low");
        res.gpt = { session: gpt.sessionId };
        const gturn = AS.send(gpt, { question: "SLOW held gpt " + arg.run });
        await S.until(() => gpt.busy && answer(gpt).startsWith("word0"), 15000);
        await pick("GPT-6.2 Sol", "high");
        res.gpt.picked = { label: label(), session: now(gpt) };
        await AS.steer(gpt, { question: "steer held gpt " + arg.run });
        AS.enqueue(gpt, { question: "PICK gpt next " + arg.run });
        await gturn;
        await S.until(() => !gpt.busy && answer(gpt).startsWith("Echo: PICK gpt next"), 15000);
        res.gpt.ran = answer(gpt).split(" | ").at(-1);
        // A pick the agent refuses, held through a turn.
        const refused = AS.send(gpt, { question: "PICK refused " + arg.run });
        await AS.pickModel(gpt, "gpt-refused");
        await refused;
        await S.until(() => said(gpt).length > 0, 10000);
        res.refused = { said: said(gpt), label: label(), session: now(gpt) };
        return res;
      } finally {
        done();
      }
    `,
      { both, url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(
      out.busy,
      { enabled: true, open: true, bar: ["Claude (open)", "GPT"], other: { disabled: true, tip: "Mock GPT: once this answer ends, picking one of its models starts a new chat" }, note: true },
      "while the agent answers, the picker stays open and usable, on the chat's own family; the other one waits for the answer"
    );
    assert.deepEqual(
      out.picked,
      { label: "Sonnet 5.5 · low", session: { model: "claude-opus-5-5", effort: "xhigh" }, saved: { model: "claude-sonnet-5-5", efforts: { "claude-sonnet-5-5": "low" } }, added: [], hint: true },
      "the label and the saved pick change at once, the running turn's session doesn't, and nothing says when it applies"
    );
    assert.deepEqual(out.rows, [
      { name: "Opus 5.5", effort: "xhigh", current: false },
      { name: "Sonnet 5.5", effort: "low", current: true },
    ], "the picker checks the pick");
    assert.deepEqual(out.next, { ran: "model=claude-sonnet-5-5 effort=low", label: "Sonnet 5.5 · low", session: { model: "claude-sonnet-5-5", effort: "low" } }, "the queued message runs with the pick");
    assert.deepEqual(out.idle, { disabled: false, tip: "Mock GPT: picking one of its models starts a new chat" }, "after the answer, the other family can be picked from again");
    assert.deepEqual(out.effort, { label: "Sonnet 5.5 · high", session: { model: "claude-sonnet-5-5", effort: "low" } }, "an effort alone is held the same way");
    assert.deepEqual(out.stopped, { model: "claude-sonnet-5-5", effort: "high" }, "a turn ended by Stop applies it");
    assert.deepEqual(out.failing, { label: "Opus 5.5 · high", session: { model: "claude-sonnet-5-5", effort: "high" } });
    assert.deepEqual(out.failed, { model: "claude-opus-5-5", effort: "high" }, "a turn that failed applies it");
    assert.deepEqual(out.asking, { label: "Sonnet 5.5 · high", session: { model: "claude-opus-5-5", effort: "high" } });
    assert.deepEqual(out.declined, { model: "claude-sonnet-5-5", effort: "high" }, "a turn whose ask was declined applies it");
    assert.deepEqual(out.said, ["the model failed"], "no note about the picks: only the failed turn's error");
    const calls = (log, session) =>
      received(join(dir, "logs", log))
        .filter(m => m.params?.sessionId === session && ["session/prompt", "session/cancel", "_session/steering", "session/set_config_option"].includes(m.method))
        .map(m => (m.method === "session/set_config_option" ? `${m.params.configId}=${m.params.value}` : m.method === "session/prompt" ? lastLine(m).split(" ")[0] : m.method));
    assert.deepEqual(
      calls("picker-claude.log", out.session),
      ["PICK", "SLOW", "_session/steering", "model=claude-sonnet-5-5", "effort=low", "PICK", "HOLDTURN", "session/cancel", "effort=high", "FAILLATER", "model=claude-opus-5-5", "ASKFORM", "model=claude-sonnet-5-5"],
      "Claude Code's session gets each pick when its turn ends, after the steer and before the queued message"
    );
    assert.deepEqual(out.gpt.picked, { label: "GPT-6.2 Sol · high", session: { model: "gpt-6-2", effort: "low" } });
    assert.equal(out.gpt.ran, "model=gpt-6-2-sol effort=high", "Codex's queued message runs with the pick");
    assert.deepEqual(
      calls("picker-gpt.log", out.gpt.session),
      ["PICK", "SLOW", "_session/steering", "model=gpt-6-2-sol", "reasoning_effort=high", "PICK", "PICK", "model=gpt-refused"],
      "Codex's session the same way"
    );
    assert.deepEqual(
      out.refused,
      { said: ["Could not change the model: Invalid value for config option model: gpt-refused"], label: "GPT-6.2 Sol · high", session: { model: "gpt-6-2-sol", effort: "high" } },
      "a pick the agent refuses says so as before, and the label goes back to the session's model"
    );
  } finally {
    await useMock();
  }
});

// A chat switched to another agent while the agent it leaves still starts,
// opens its session or changes its model (the user's report, 2026-11-29: the
// GPT tab listed no models, and the options file held Claude Code's list
// under Codex's name). Each case has agents of its own, <name>claude and
// <name>gpt: a slow flag applies only to a process started with it, and the
// other tests' agents may be running. `file` names a second config with the
// same agents, which may offer other models (`gptModels`).
function switchConfig(name, { claude = [], gpt = [], gptAgent = {}, gptModels = GPT_MODELS, file = name } = {}) {
  const base = JSON.parse(readFileSync(config, "utf8")).agents.mockclaude;
  const log = id => join(dir, "logs", `switch-${name}-${id}.log`);
  const agent = (id, label, models, flags) => ({ ...base, name: label, args: [...base.args.slice(0, 2), log(id), ...flags], env: { ...base.env, MOCK_MODELS: JSON.stringify(models) } });
  const ids = { claude: `${name}claude`, gpt: `${name}gpt` };
  const agents = { [ids.claude]: agent("claude", "Mock Claude", CLAUDE_MODELS, ["--claude", ...claude]), [ids.gpt]: { ...agent("gpt", "Mock GPT", gptModels, gpt), ...gptAgent } };
  const path = join(dir, `config-switch-${file}.json`);
  writeFileSync(path, JSON.stringify({ default: ids.claude, agents }, null, 2));
  return { path, log, ...ids };
}
/**
 * Chrome JS: a tab's chat on arg.claude, switched to arg.gpt once arg.ready
 * holds ("starting": the agent's process starts; "opening": its session
 * opens; "open": its session is open and takes the saved model; "picking":
 * the user picked another model in the open session), and what the chat has
 * once the slow agent answered, 3 s on; then a question. arg.cache is the
 * GPT agent's list from an earlier run, and arg.clear prefs the run writes.
 */
const SWITCH = `
  ${PICKER}
  const values = options => options?.find(o => o.id === "model")?.options.map(o => o.value) ?? null;
  for (const [name, value] of Object.entries(arg.prefs)) Services.prefs.setStringPref(name, value);
  try {
    await useConfig(arg.path);
    if (arg.cache) AS.options.set(arg.gpt, arg.cache);
    const tab = win.gBrowser.addTab(arg.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    tabs.push(tab);
    win.gBrowser.selectedTab = tab;
    await S.until(() => tab.linkedBrowser.currentURI.spec === arg.url && !tab.hasAttribute("busy"));
    const conv = g.conversationFor(tab);
    AS.setHarness(conv, arg.claude, { pick: false });
    AS.prewarm(conv);
    const ready = { starting: () => AS.connecting.has(arg.claude), opening: () => !!conv.opening, open: () => !!conv.sessionId, picking: () => conv.sessionId && !conv.opening }[arg.ready];
    await S.until(ready);
    if (arg.ready === "picking") AS.pickModel(conv, "claude-sonnet-5-5");
    // The slow request is out.
    await S.sleep(300);
    AS.setHarness(conv, arg.gpt, { pick: false });
    await S.sleep(4000);
    // Settled, or else a wrong state, which the assertions show.
    for (let i = 0; i < 50 && !(conv.sessionId && !conv.opening); i++) await S.sleep(100);
    const res = {
      agent: conv.conn?.harness ?? null,
      session: values(conv.configOptions),
      kept: { claude: values(AS.options.get(arg.claude)), gpt: values(AS.options.get(arg.gpt)) },
      label: label(),
      said: conv.messages.filter(m => m.role === "note" || m.role === "error").map(m => m.text),
    };
    await openPicker();
    res.rows = rows().map(r => r.name);
    key("Escape");
    await ask(conv, "PICK switch " + arg.run);
    res.answer = conv.messages.findLast(m => m.role === "assistant")?.text.split(" | ").at(-1) ?? null;
    return res;
  } finally {
    for (const name of [...Object.keys(arg.prefs), ...(arg.clear ?? [])]) Services.prefs.clearUserPref(name);
    done();
  }
`;

test("a chat switched to another agent while the one it leaves starts, opens its session or changes its model gets the new agent's session and models only: a late session closes, a late model change is dropped, the new agent's session doesn't wait for either, and each agent's models in the picker and the options file stay its own", async () => {
  await useMock();
  const cases = {
    starting: switchConfig("starting", { claude: ["--slow-start", "3"] }),
    opening: switchConfig("opening", { claude: ["--slow-session", "3"] }),
    open: switchConfig("open", { claude: ["--slow-config", "3"] }),
    // The GPT agent's session opens after the late answer, and its saved
    // effort differs from its list's: the pick's effort step must not run.
    picking: switchConfig("picking", { claude: ["--slow-config", "3"], gpt: ["--slow-start", "5"] }),
  };
  const GPT = GPT_MODELS.map(m => m[0]);
  const CLAUDE = CLAUDE_MODELS.map(m => m[0]);
  const gptList = [
    { id: "model", name: "Model", type: "select", currentValue: "gpt-6-2", options: GPT_MODELS.map(([value, name]) => ({ value, name })) },
    { id: "reasoning_effort", name: "Effort", type: "select", currentValue: "low", options: ["low", "medium", "high", "xhigh"].map(value => ({ value, name: value })) },
  ];
  try {
    const out = {};
    for (const [ready, c] of Object.entries(cases)) {
      const more = {
        open: { prefs: { [`uc.agent-sidebar.${c.claude}.model`]: "claude-sonnet-5-5" } },
        picking: { prefs: { [`uc.agent-sidebar.${c.gpt}.reasoning_effort`]: "high" }, cache: gptList, clear: [`uc.agent-sidebar.${c.claude}.model`, `uc.agent-sidebar.${c.claude}.efforts`] },
      }[ready] ?? {};
      out[ready] = await chrome(SWITCH, { path: c.path, claude: c.claude, gpt: c.gpt, ready, prefs: {}, ...more, url: `${www()}/zen-ux/links.html?switch-${ready}`, run });
    }
    const what = { starting: "process started", opening: "session opened", open: "open session changed its model", picking: "open session took the user's pick" };
    for (const [ready, res] of Object.entries(out)) {
      const effort = ready === "picking" ? "high" : "low";
      assert.deepEqual(
        res,
        {
          agent: cases[ready].gpt,
          session: GPT,
          kept: { claude: ["open", "picking"].includes(ready) ? CLAUDE : null, gpt: GPT },
          label: `GPT-6.2 · ${effort}`,
          said: [],
          rows: ["GPT-6.2", "GPT-6.2 Sol"],
          answer: `model=gpt-6-2 effort=${effort}`,
        },
        `switched while the Claude agent's ${what[ready]}`
      );
    }
    const calls = (log, names) => received(log).filter(m => names.includes(m.method)).map(m => (m.method === "session/set_config_option" ? `${m.params.configId}=${m.params.value}` : m.method));
    const MINE = ["session/new", "session/set_config_option", "session/close", "session/prompt"];
    assert.deepEqual(calls(cases.starting.log("claude"), MINE), [], "a process that finished starting late opens no session");
    assert.deepEqual(calls(cases.opening.log("claude"), MINE), ["session/new", "session/close"], "a session that opened late closes");
    assert.deepEqual(calls(cases.open.log("claude"), MINE), ["session/new", "model=claude-sonnet-5-5", "session/close"], "the switch closed the open session, whose late answer to the model change didn't count");
    assert.deepEqual(calls(cases.picking.log("claude"), MINE), ["session/new", "model=claude-sonnet-5-5", "session/close"], "nor did the pick's, and its effort step never ran");
    for (const [ready, c] of Object.entries(cases)) {
      // The GPT agent's own saved effort, at its session's start. Then it closed with its tab (done()).
      const own = ready === "picking" ? ["reasoning_effort=high"] : [];
      assert.deepEqual(calls(c.log("gpt"), MINE), ["session/new", ...own, "session/prompt", "session/close"], "the GPT agent's own session took the question");
    }
  } finally {
    await useMock();
  }
});

test("a chat's settings change only by its own agent's process: a config_option_update for its session from another process is dropped, and its own agent's is kept", async () => {
  await useMock();
  const c = switchConfig("update");
  try {
    const out = await chrome(
      `${PICKER}
      const values = options => options?.find(o => o.id === "model")?.options.map(o => o.value) ?? null;
      try {
        await useConfig(arg.path);
        const conv = await chat(arg.gpt, arg.url, "PICK update " + arg.run);
        const list = models => [{ id: "model", name: "Model", type: "select", currentValue: models[0], options: models.map(value => ({ value, name: value })) }];
        const update = (models, conn) =>
          AS.onNotification({ method: "session/update", params: { sessionId: conv.sessionId, update: { sessionUpdate: "config_option_update", configOptions: list(models) } } }, conn);
        // Another agent's process, as one whose session ids could meet this one's.
        update(["claude-opus-5-5"], AS.conns.get(arg.claude) ?? { harness: arg.claude });
        const res = { other: { session: values(conv.configOptions), kept: values(AS.options.get(arg.gpt)) } };
        update(["gpt-6-2"], conv.conn);
        res.own = { session: values(conv.configOptions), kept: values(AS.options.get(arg.gpt)) };
        return res;
      } finally {
        done();
      }
    `,
      { path: c.path, claude: c.claude, gpt: c.gpt, url: `${www()}/zen-ux/links.html?update`, run }
    );
    const GPT = GPT_MODELS.map(m => m[0]);
    assert.deepEqual(out.other, { session: GPT, kept: GPT }, "another process's update is dropped");
    assert.deepEqual(out.own, { session: ["gpt-6-2"], kept: ["gpt-6-2"] }, "its own agent's is kept");
  } finally {
    await useMock();
  }
});

test("an edit's going back that ends after the chat started over leaves the new chat's session alone: the fork closes, and the edited question doesn't go out", async () => {
  await useMock();
  const c = switchConfig("rewind", { gpt: ["--slow-fork", "3"] });
  try {
    const out = await chrome(
      `${PICKER}
      try {
        await useConfig(arg.path);
        const conv = await chat(arg.gpt, arg.url, "first REWIND " + arg.run);
        await ask(conv, "second REWIND " + arg.run);
        const old = conv.sessionId;
        // The user edits the second question: the session forks at the first answer, slowly.
        const edit = g.submit(conv, { question: "edited REWIND " + arg.run, selection: "", attachments: [], replace: conv.messages.filter(m => m.role === "user").at(-1) });
        edit.catch(() => {});
        await S.until(() => conv.status === "Going back…");
        await S.sleep(500);
        // New chat meanwhile, whose session opens before the fork answers.
        AS.reset(conv);
        AS.prewarm(conv);
        await S.until(() => conv.sessionId && conv.sessionId !== old && !conv.opening);
        const fresh = conv.sessionId;
        await S.sleep(3500);
        await S.until(() => !conv.busy);
        return { old, fresh, now: conv.sessionId };
      } finally {
        done();
      }
    `,
      { path: c.path, gpt: c.gpt, url: `${www()}/zen-ux/links.html?rewind`, run }
    );
    assert.equal(out.now, out.fresh, "the new chat keeps its session");
    const log = received(c.log("gpt"));
    const closed = log.filter(m => m.method === "session/close").map(m => m.params.sessionId);
    const forked = log.filter(m => m.method === "session/fork");
    assert.equal(forked.length, 1, "the edit forked");
    assert.ok(closed.includes(out.old), "the old session closed with New chat");
    assert.ok(closed.some(id => id !== out.old && id !== out.fresh), "the late fork closed");
    // The tab's own close comes last (done()).
    assert.deepEqual(closed.filter(id => id === out.fresh), [out.fresh], "the new chat's session closed only with its tab");
    assert.equal(closed.at(-1), out.fresh);
    assert.deepEqual(log.filter(m => m.method === "session/prompt").map(lastLine).filter(line => line.startsWith("edited")), [], "the edited question didn't go out");
  } finally {
    await useMock();
  }
});

test("the options file keeps each agent's models in its own entry, under the file's format; a file from before it, where a chat that switched agents could have saved one agent's models under another's name, is left out whole, as is a format this release doesn't know, and each agent's next session reports its own", async () => {
  const out = await chrome(`
    const AS = win.ucAgentSidebar.AgentService;
    const path = AS.optionsPath();
    const kept = new Map(AS.options);
    clearTimeout(AS.saveTimer);
    AS.saveTimer = null;
    const list = models => [{ id: "model", name: "Model", type: "select", currentValue: models[0], options: models.map(value => ({ value, name: value })) }];
    const load = async json => {
      await IOUtils.writeUTF8(path, JSON.stringify(json));
      AS.options.clear();
      await AS.loadOptions();
      return Object.fromEntries([...AS.options].map(([harness, options]) => [harness, options[0].options.map(o => o.value)]));
    };
    try {
      const res = {};
      // As the user's file of 2026-11-29: Claude Code's list under Codex's name too.
      res.before = await load({ claude: list(["opus", "sonnet"]), codex: list(["opus", "sonnet"]) });
      res.now = await load({ format: 2, agents: { claude: list(["opus", "sonnet"]), codex: list(["gpt-5.5"]) } });
      res.later = await load({ format: 3, agents: { claude: list(["opus"]) } });
      AS.options.set("codex", list(["gpt-5.5"]));
      AS.saveOptions();
      let saved = null;
      for (let i = 0; i < 50 && !saved?.agents?.codex; i++) {
        await S.sleep(100);
        saved = await IOUtils.readJSON(path).catch(() => null);
      }
      res.saved = saved && { format: saved.format, agents: Object.keys(saved.agents ?? {}), top: Object.keys(saved) };
      return res;
    } finally {
      clearTimeout(AS.saveTimer);
      AS.saveTimer = null;
      AS.options.clear();
      for (const [harness, options] of kept) AS.options.set(harness, options);
      // Written again as it was in memory.
      AS.savedOptions = "";
      AS.saveOptions();
    }
  `);
  assert.deepEqual(out.before, {}, "a file from before the format is left out whole");
  assert.deepEqual(out.now, { claude: ["opus", "sonnet"], codex: ["gpt-5.5"] }, "each agent's own list");
  assert.deepEqual(out.later, {}, "a format this release doesn't know is left out too");
  assert.deepEqual(out.saved, { format: 2, agents: ["codex"], top: ["format", "agents"] }, "saving writes the format");
});

test("the user's own model and effort for an agent come back after a file from before the format is left out: they're prefs, not the file's, and the agent's next session takes them", async () => {
  await useMock();
  const c = switchConfig("picks");
  const prefs = { [`uc.agent-sidebar.${c.claude}.model`]: "claude-sonnet-5-5", [`uc.agent-sidebar.${c.claude}.efforts`]: JSON.stringify({ "claude-sonnet-5-5": "low" }) };
  try {
    const out = await chrome(
      `${PICKER}
      for (const [name, value] of Object.entries(arg.prefs)) Services.prefs.setStringPref(name, value);
      const kept = new Map(AS.options);
      clearTimeout(AS.saveTimer);
      AS.saveTimer = null;
      // As the user's file of 2026-11-29: the Claude agent's list at another
      // model and effort xhigh, and the same list under the GPT agent's name.
      const list = [
        { id: "model", name: "Model", type: "select", currentValue: "claude-opus-5-5", options: arg.models.map(([value, name]) => ({ value, name })) },
        { id: "effort", name: "Effort", type: "select", currentValue: "xhigh", options: ["low", "medium", "high", "xhigh"].map(value => ({ value, name: value })) },
      ];
      try {
        await IOUtils.writeUTF8(AS.optionsPath(), JSON.stringify({ [arg.claude]: list, [arg.gpt]: list }));
        AS.options.clear();
        await AS.loadOptions();
        const res = { left: [...AS.options.keys()] };
        await useConfig(arg.path);
        const conv = await chat(arg.claude, arg.url, "PICK picks " + arg.run);
        res.label = label();
        res.answer = conv.messages.findLast(m => m.role === "assistant")?.text.split(" | ").at(-1) ?? null;
        return res;
      } finally {
        for (const name of Object.keys(arg.prefs)) Services.prefs.clearUserPref(name);
        clearTimeout(AS.saveTimer);
        AS.saveTimer = null;
        AS.options.clear();
        for (const [harness, options] of kept) AS.options.set(harness, options);
        AS.savedOptions = "";
        AS.saveOptions();
        done();
      }
    `,
      { path: c.path, claude: c.claude, gpt: c.gpt, prefs, models: CLAUDE_MODELS, url: `${www()}/zen-ux/links.html?picks`, run }
    );
    assert.deepEqual(out.left, [], "the file's lists are left out");
    assert.equal(out.label, "Sonnet 5.5 · low", "the user's model, at its effort");
    assert.equal(out.answer, "model=claude-sonnet-5-5 effort=low", "the session took them");
  } finally {
    await useMock();
  }
});

// The picker's reads of the agents' models (AgentService.learnOptions). The
// models a mock offers are those of the config its process starts by, as a
// CLI's are those of the version installed then: a second config with the
// same agents (`file`) is the CLI after an update.
const NEWER_GPT = [["gpt-6-3-astra", "GPT-6.3 Astra"], ["gpt-6-2", "GPT-6.2"], ["gpt-6-2-sol", "GPT-6.2 Sol"]];
const OLD_ROWS = ["GPT-6.2", "GPT-6.2 Sol"];
const NEW_ROWS = ["GPT-6.3 Astra", "GPT-6.2", "GPT-6.2 Sol"];
/** An agent's options as an earlier run of Zen saved them: its models, the one its last session ran on, and that model's efforts. */
const savedOptions = (models, model = models[0][0], efforts = ["low", "medium", "high", "xhigh"], effort = efforts[0]) => [
  { id: "model", name: "Model", type: "select", currentValue: model, options: models.map(([value, name]) => ({ value, name })) },
  { id: "reasoning_effort", name: "Effort", type: "select", currentValue: effort, options: efforts.map(value => ({ value, name: value })) },
];
/** Whether each process a mock had still runs, oldest first, by its log's pids. */
const processesOf = log =>
  (existsSync(`${log}.pids`) ? readFileSync(`${log}.pids`, "utf8").split("\n").filter(Boolean) : []).map(pid => {
    try {
      process.kill(Number(pid), 0);
      return "runs";
    } catch {
      return "gone";
    }
  });
/** What a mock was asked, by the calls' names. */
const callsOf = log => received(log).filter(m => m.id !== undefined && m.method).map(m => m.method);
const ONE_READ = ["initialize", "session/new", "session/close"];
/** Chrome JS: a chat with no session yet, a look at an agent's tab, and its last read. `clear()` puts the agents' prefs back. */
const READS = `
  ${PICKER}
  const values = options => options?.find(o => o.id === "model")?.options.map(o => o.value) ?? null;
  const names = () => rows().map(r => r.name);
  const read = harness => AS.learning.get(harness);
  const pref = (harness, name) => "uc.agent-sidebar." + harness + "." + name;
  const clear = () => {
    for (const id of arg.ids) for (const name of ["model", "reasoning_effort", "effort", "efforts"]) Services.prefs.clearUserPref(pref(id, name));
  };
  // A new tab's chat on the user's last agent: no session until they type.
  const idle = async (harness, url) => {
    Services.prefs.setStringPref("uc.agent-sidebar.harness", harness);
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    tabs.push(tab);
    win.gBrowser.selectedTab = tab;
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"));
    const conv = g.conversationFor(tab);
    if (conv.harness !== harness || conv.sessionId) throw new Error("not a new chat on " + harness);
    await S.until(() => $("pick").title.startsWith(AS.config.agents[harness].name));
    return conv;
  };
  // The picker on an agent's tab, and the rows it has at once. A panel that
  // just opened gets a resize event with its first frame, which closes a picker.
  const look = async harness => {
    const { requestAnimationFrame } = doc.defaultView;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await openPicker();
    const tab = () => $("pick-fam").querySelector('[data-harness="' + harness + '"]');
    if (tab().getAttribute("aria-selected") !== "true") tab().click();
    if (tab().getAttribute("aria-selected") !== "true") throw new Error("not on the tab of " + harness);
    return names();
  };
  // The picker closes with no focus for the composer, which would open the chat's session.
  const shut = () => doc.defaultView.dispatchEvent(new doc.defaultView.Event("resize"));
  // More than a minute goes by for an agent: its reads and its processes.
  const later = harness => {
    const learned = AS.learned.get(harness);
    for (const entry of [read(harness), learned]) if (entry) entry.at -= 61000;
    for (const [model, at] of learned?.since ?? []) learned.since.set(model, at - 61000);
    for (const conn of AS.conns.values()) if (conn.harness === harness) conn.startedAt -= 61000;
  };
  const word = conv => conv.messages.findLast(m => m.role === "assistant")?.text.split(" | ").at(-1) ?? null;
`;

test("the picker offers the models an agent's CLI has now, with no chat on it first: the list an earlier run of Zen saved, older than the CLI, stays up until a read brings the new one, in the picker and in the options file from then on; the read is a process of its own that opens a session, closes it and stops, with no question; the model the user picked stays picked, with its effort", async () => {
  await useMock();
  const c = switchConfig("learn", { gpt: ["--slow-session", "1"], gptModels: NEWER_GPT });
  try {
    const out = await chrome(
      `${READS}
      try {
        await useConfig(arg.path);
        AS.options.set(arg.gpt, arg.saved);
        Services.prefs.setStringPref(pref(arg.gpt, "model"), "gpt-6-2-sol");
        Services.prefs.setStringPref(pref(arg.gpt, "efforts"), JSON.stringify({ "gpt-6-2-sol": "max" }));
        // From a chat on the other agent.
        const conv = await chat(arg.claude, arg.url + "?learn", "PICK learn " + arg.run);
        await S.until(() => label() === "Opus 5.5 · xhigh");
        const conns = [...AS.conns.keys()];
        const res = { first: await look(arg.gpt) };
        await S.until(() => rows()[0]?.name === "GPT-6.3 Astra", 15000);
        res.then = names();
        await read(arg.gpt)?.done;
        key("Escape");
        res.conns = JSON.stringify([...AS.conns.keys()]) === JSON.stringify(conns);
        res.chat = { agent: conv.harness, label: label(), said: conv.messages.length };
        AS.saveOptions();
        res.file = await S.until(async () => {
          const kept = values((await IOUtils.readJSON(AS.optionsPath())).agents[arg.gpt]);
          return kept?.includes("gpt-6-3-astra") && kept;
        }, 5000, { soft: true });
        // A new chat on that agent, on the pick.
        await idle(arg.gpt, arg.url + "?learned");
        res.label = label();
        res.pick = Services.prefs.getStringPref(pref(arg.gpt, "model"), "");
        return res;
      } finally {
        clear();
        done();
      }
    `,
      { path: c.path, claude: c.claude, gpt: c.gpt, ids: [c.claude, c.gpt], saved: savedOptions(GPT_MODELS, "gpt-6-2-sol", ["low", "high", "max"], "max"), url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(out.first, OLD_ROWS, "the saved list until the new one is there");
    assert.deepEqual(out.then, NEW_ROWS);
    assert.deepEqual(out.file, NEWER_GPT.map(m => m[0]), "the options file has it");
    assert.equal(out.conns, true, "the read's process isn't one of the chats'");
    assert.deepEqual(out.chat, { agent: c.claude, label: "Opus 5.5 · xhigh", said: 2 }, "the chat stays as it was");
    assert.equal(out.pick, "gpt-6-2-sol");
    assert.equal(out.label, "GPT-6.2 Sol · max", "the pick, with the effort its own last session had, which the read's model doesn't");
    assert.deepEqual(callsOf(c.log("gpt")), ONE_READ, "one session, opened and closed, with no question");
    assert.deepEqual(processesOf(c.log("gpt")), ["gone"], "and its process stopped");
  } finally {
    await useMock();
  }
});

test("a read of an agent's models leaves its chats alone: an idle one keeps its process and session while that offers what the CLI does now, and a turn goes on, whatever the read brings; a process from before an update stops once no turn runs in it, and its chats go on in a new one with their sessions, on the model picked meanwhile; its older list doesn't come back in the picker", async () => {
  await useMock();
  const c = switchConfig("beside");
  const updated = switchConfig("beside", { gptModels: NEWER_GPT, file: "beside-updated" });
  try {
    const out = await chrome(
      `${READS}
      try {
        await useConfig(arg.before);
        const one = await chat(arg.gpt, arg.url + "?one", "PICK one " + arg.run);
        const { conn, sessionId } = one;
        const there = () => one.conn === conn && one.sessionId === sessionId && !conn.exited && !conn.stopping;
        later(arg.gpt);
        await look(arg.gpt);
        const first = read(arg.gpt);
        await first?.done;
        const res = { same: { read: !!first, there: there(), rows: names() } };
        key("Escape");
        // The CLI is updated while the chat's turn runs.
        await useConfig(arg.after);
        later(arg.gpt);
        const held = g.submit(one, { question: "HOLDTURN " + arg.run, selection: "", attachments: [] });
        held.catch(() => {});
        await S.until(() => one.busy && one.messages.at(-1)?.role === "assistant", 10000);
        const two = await idle(arg.gpt, arg.url + "?two");
        await look(arg.gpt);
        await S.until(() => rows()[0]?.name === "GPT-6.3 Astra", 15000);
        await read(arg.gpt).done;
        res.working = { rows: names(), there: there(), busy: one.busy };
        shut();
        await AS.setSessionOption(one, "model", "gpt-6-2-sol");
        res.older = values(AS.options.get(arg.gpt));
        await AS.setSessionOption(one, "model", "gpt-6-2");
        // A pick only the new CLI has, while the older process must stay.
        await AS.pickModel(two, "gpt-6-3-astra");
        await ask(two, "PICK two " + arg.run);
        res.meanwhile = { answer: word(two), there: two.conn === conn && there(), busy: one.busy };
        AS.cancel(one);
        await S.until(() => !one.busy, 5000);
        AS.sweep();
        res.swept = { there: there(), open: [one.sessionId, two.sessionId] };
        await ask(two, "PICK then " + arg.run);
        await ask(one, "PICK again " + arg.run);
        res.then = [word(two), word(one), one.sessionId === sessionId, one.conn === two.conn && one.conn !== conn];
        res.said = [one, two].flatMap(conv => conv.messages.filter(m => m.role === "note" || m.role === "error").map(m => m.text));
        return res;
      } finally {
        clear();
        done();
      }
    `,
      { before: c.path, after: updated.path, gpt: c.gpt, ids: [c.claude, c.gpt], url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(out.same, { read: true, there: true, rows: OLD_ROWS }, "the same models: the chat's process and session stay");
    assert.deepEqual(out.working, { rows: NEW_ROWS, there: true, busy: true }, "a turn goes on through a read that brings others");
    assert.deepEqual(out.older, NEWER_GPT.map(m => m[0]), "the older process's list doesn't replace the read's");
    assert.deepEqual(out.meanwhile, { answer: "model=gpt-6-2 effort=low", there: true, busy: true }, "a process at work stays, and has no such model");
    assert.deepEqual(out.swept, { there: false, open: [null, null] }, "with no turn in it, it stops at the next sweep");
    const picked = "model=gpt-6-3-astra effort=low";
    assert.deepEqual(out.then, [picked, picked, true, true], "both chats go on in one new process, on the pick, the first with its session");
    assert.deepEqual(out.said, []);
    assert.deepEqual(processesOf(c.log("gpt")).slice(0, 3), ["gone", "gone", "gone"], "the older process and the two reads'");
  } finally {
    await useMock();
  }
});

test("after an update of an agent's CLI, the picker of a chat with an open session shows the new models too: the read finds that the chat's process lacks one, so the process stops, with nothing at work in it, and the chat goes on in a new one with its session, its history and the user's pick, then on the model picked there; within a minute of a process's start its own list counts as new, and the picker reads none", async () => {
  await useMock();
  const c = switchConfig("updated");
  const updated = switchConfig("updated", { gptModels: NEWER_GPT, file: "updated-after" });
  try {
    const out = await chrome(
      `${READS}
      try {
        await useConfig(arg.before);
        const conv = await chat(arg.gpt, arg.url + "?updated", "PICK updated " + arg.run);
        const { conn, sessionId } = conv;
        await AS.pickModel(conv, "gpt-6-2-sol");
        const res = { fresh: { rows: await look(arg.gpt), read: !!read(arg.gpt) } };
        key("Escape");
        await useConfig(arg.after);
        later(arg.gpt);
        res.first = await look(arg.gpt);
        await S.until(() => rows()[0]?.name === "GPT-6.3 Astra", 15000);
        res.then = { rows: names(), label: label(), stopped: conn.stopping };
        key("Escape");
        // The user asks on, then picks the new model.
        await ask(conv, "HISTORY " + arg.run);
        res.back = { answer: conv.messages.at(-1).text, session: conv.sessionId === sessionId, process: conv.conn !== conn, now: now(conv) };
        await openPicker();
        type("astra");
        key("Enter");
        await S.until(() => label() === "GPT-6.3 Astra · low", 5000, { soft: true });
        res.label = label();
        await ask(conv, "PICK on " + arg.run);
        res.on = { answer: word(conv), session: conv.sessionId === sessionId, thread: conv.messages.filter(m => m.role === "user").map(m => m.text), said: conv.messages.filter(m => m.role === "note" || m.role === "error").map(m => m.text) };
        return res;
      } finally {
        clear();
        done();
      }
    `,
      { before: c.path, after: updated.path, gpt: c.gpt, ids: [c.claude, c.gpt], url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(out.fresh, { rows: OLD_ROWS, read: false });
    assert.deepEqual(out.first, OLD_ROWS);
    assert.deepEqual(out.then, { rows: NEW_ROWS, label: "GPT-6.2 Sol · low", stopped: true }, "the new list, and the chat's pick as it was");
    assert.deepEqual(out.back, { answer: `History: PICK updated ${run} | resources=0`, session: true, process: true, now: { model: "gpt-6-2-sol", effort: "low" } });
    assert.equal(out.label, "GPT-6.3 Astra · low");
    assert.deepEqual(out.on, { answer: "model=gpt-6-3-astra effort=low", session: true, thread: [`PICK updated ${run}`, `HISTORY ${run}`, `PICK on ${run}`], said: [] });
  } finally {
    await useMock();
  }
});

// The real Codex (0.180.0) goes on for 2 s after its adapter, codex-acp, which
// the sidebar stopped, and has the chats' sessions until then: another
// process that asks for one is refused (mock_agent.py's --holds). AgentService
// asks again (restoreSession).
const HOLDS = ["--holds", "2"];
/** Chrome JS: what a chat has, against what it had before its process stopped. */
const BACK = `
  const back = (conv, { conn, sessionId }) => ({
    session: conv.sessionId === sessionId,
    process: !!conv.conn && conv.conn !== conn,
    said: conv.messages.filter(m => m.role === "note" || m.role === "error").map(m => m.text),
  });
  const answer = conv => conv.messages.findLast(m => m.role === "assistant")?.text ?? null;
`;
/** How often a mock was asked for a session it had before, by session/resume. */
const resumesOf = (log, session) => received(log).filter(m => m.method === "session/resume" && m.params.sessionId === session).length;

for (const kind of ["tab's chat", "task"]) {
  test(`a new model picked as soon as the picker shows it, in a ${kind}: the pick closes the picker and reopens the chat's session, which the Codex under the process that just stopped still has; the chat comes back with its history, on that model, and says nothing`, async () => {
    await useMock();
    const name = kind === "task" ? "heldtask" : "heldchat";
    const c = switchConfig(name, { gpt: HOLDS });
    const updated = switchConfig(name, { gpt: HOLDS, gptModels: NEWER_GPT, file: `${name}-updated` });
    try {
      const out = await chrome(
        `${READS}
        ${BACK}
        let task = null;
        try {
          await useConfig(arg.before);
          let conv = null;
          if (arg.task) {
            conv = task = await g.newTask();
            AS.setHarness(conv, arg.gpt, { pick: false });
            await S.until(() => doc.documentElement.dataset.mode === "work");
            await ask(conv, "PICK soon " + arg.run);
          } else {
            conv = await chat(arg.gpt, arg.url + "?soon", "PICK soon " + arg.run);
          }
          const before = { conn: conv.conn, sessionId: conv.sessionId };
          await AS.loadConfig(Services.prefs.setStringPref(arg.pref, arg.after));
          later(arg.gpt);
          await look(arg.gpt);
          await S.until(() => rows()[0]?.name === "GPT-6.3 Astra", 15000);
          const res = { harness: conv.harness, stopped: before.conn.stopping };
          await S.sleep(300);
          doc.querySelector("#pick-list .pick-row").click();
          // No question: the composer has the focus, which opens the session.
          res.focus = doc.activeElement?.id;
          await S.until(() => conv.sessionId && !conv.opening, 9000, { soft: true });
          Object.assign(res, back(conv, before), { now: now(conv), label: label(), replay: conv.replay });
          await ask(conv, "HISTORY " + arg.run);
          res.answer = answer(conv);
          return res;
        } finally {
          if (task) {
            AS.removeTask(task);
            g.setMode("chat");
          }
          clear();
          done();
        }
      `,
        { before: c.path, after: updated.path, pref: PREF, task: kind === "task", gpt: c.gpt, ids: [c.claude, c.gpt], url: `${www()}/zen-ux/links.html`, run }
      );
      assert.deepEqual(out, {
        harness: c.gpt,
        stopped: true,
        focus: "input",
        session: true,
        process: true,
        said: [],
        now: { model: "gpt-6-3-astra", effort: "low" },
        label: "GPT-6.3 Astra · low",
        replay: false,
        answer: `History: PICK soon ${run} | resources=0`,
      });
    } finally {
      await useMock();
    }
  });
}

test("a question right after the sidebar stopped its agent's process waits for the chat's session, which the Codex under that process still has, and goes on in it: after an update's stop and the idle stop, and where the question itself finds the shared process from before the update and stops it", async () => {
  await useMock();
  const c = switchConfig("heldask", { gpt: HOLDS });
  const updated = switchConfig("heldask", { gpt: HOLDS, gptModels: NEWER_GPT, file: "heldask-updated" });
  const newest = switchConfig("heldask", { gpt: HOLDS, gptModels: [["gpt-6-4-nova", "GPT-6.4 Nova"], ...NEWER_GPT], file: "heldask-newest" });
  try {
    const out = await chrome(
      `${READS}
      ${BACK}
      const { sweep } = AS;
      AS.sweep = () => {}; // the timer's: this test sweeps itself
      const had = conv => ({ conn: conv.conn, sessionId: conv.sessionId });
      const asks = async (conv, before) => {
        const began = Date.now();
        await ask(conv, "HISTORY");
        const waited = Date.now() - began;
        return { ...back(conv, before), waited: waited > 1200 && waited < 4500 ? "for it" : waited, answer: answer(conv) };
      };
      // A read by the config at path, as the picker's.
      const reads = async path => {
        await AS.loadConfig(Services.prefs.setStringPref(arg.pref, path));
        later(arg.gpt);
        AS.learnOptions(arg.gpt);
        await read(arg.gpt).done;
      };
      const res = {};
      try {
        await useConfig(arg.before);
        const one = await chat(arg.gpt, arg.url + "?heldone", "PICK one");
        let before = had(one);
        await reads(arg.updated);
        res.update = { stopped: before.conn.stopping, ...(await asks(one, before)) };

        before = had(one);
        sweep.call(AS, Date.now() + 11 * 60000);
        res.idle = { stopped: before.conn.stopping, ...(await asks(one, before)) };

        // One chat's session is closed, as the open-sessions limit closes it,
        // and another's turn keeps the process past the read's end.
        before = had(one);
        AS.park(one);
        const two = await chat(arg.gpt, arg.url + "?heldtwo", "PICK two");
        res.shared = two.conn === before.conn;
        AS.send(two, { question: "HOLDTURN" }).catch(() => {});
        await S.until(() => two.busy && two.messages.at(-1)?.role === "assistant", 10000);
        await reads(arg.newest);
        res.kept = !before.conn.stopping;
        AS.cancel(two);
        await S.until(() => !two.busy, 10000);
        const twoBefore = had(two);
        res.question = await asks(one, before);
        res.stopped = before.conn.stopping;
        await ask(two, "HISTORY");
        res.other = { ...back(two, twoBefore), answer: answer(two) };
        return res;
      } catch (e) {
        throw new Error(e.message + " after " + JSON.stringify(res));
      } finally {
        AS.sweep = sweep;
        clear();
        done();
      }
    `,
      { before: c.path, updated: updated.path, newest: newest.path, pref: PREF, gpt: c.gpt, ids: [c.claude, c.gpt], url: `${www()}/zen-ux/links.html` }
    );
    const came = answer => ({ session: true, process: true, said: [], waited: "for it", answer });
    assert.deepEqual(out.update, { stopped: true, ...came("History: PICK one | resources=0") });
    assert.deepEqual(out.idle, { stopped: true, ...came("History: PICK one / HISTORY | resources=0") });
    assert.deepEqual([out.shared, out.kept, out.stopped], [true, true, true], "the premise: the question itself stopped the process");
    assert.deepEqual(out.question, came("History: PICK one / HISTORY / HISTORY | resources=0"));
    assert.equal(out.other.session, true, "the chat whose session was open there comes back too");
    assert.match(out.other.answer, /^History: PICK two \/ HOLDTURN \|/);
  } finally {
    await useMock();
  }
});

test("the wait for a chat's session has its ends: a chat whose agent never lets go of it starts over 5 s after the stop, and says so, and at once when it's asked for later than that; New chat ends the wait; and when the sidebar stops the new process meanwhile, as Zen's quit does, the chat keeps its session for the next question", async () => {
  await useMock();
  // Past the 5 s, and it ends by itself soon after the test.
  const c = switchConfig("heldlong", { gpt: ["--holds", "8"] });
  const short = switchConfig("heldshort", { gpt: HOLDS });
  try {
    const out = await chrome(
      `${READS}
      ${BACK}
      const res = {};
      const made = [];
      const task = async harness => {
        const conv = AS.createTask({ harness });
        made.push(conv);
        await AS.send(conv, { question: "PICK first" });
        return conv;
      };
      const stops = conv => {
        const before = { conn: conv.conn, sessionId: conv.sessionId, at: Date.now() };
        AS.stop(conv.conn);
        return before;
      };
      try {
        await useConfig(arg.long);
        const never = await task(arg.gpt);
        let before = stops(never);
        await AS.send(never, { question: "HISTORY" });
        const ms = Date.now() - before.at;
        res.never = { ...back(never, before), after: ms >= 5000 && ms < 7000 ? "5 s" : ms, answer: answer(never), was: before.sessionId };

        const later = await task(arg.gpt);
        before = stops(later);
        AS.stoppedAt.set(arg.gpt, before.at - 5000);
        await AS.send(later, { question: "HISTORY" });
        res.later = { session: later.sessionId === before.sessionId, soon: Date.now() - before.at < 1500 };

        const anew = await task(arg.gpt);
        before = stops(anew);
        AS.prewarm(anew);
        await S.sleep(1000);
        AS.reset(anew);
        res.anew = { was: before.sessionId, at: Date.now() };
        await S.sleep(1500);
        res.anew.opening = !!anew.opening;

        await useConfig(arg.short);
        const quit = await task(arg.gptShort);
        before = stops(quit);
        AS.prewarm(quit);
        await S.until(() => AS.conns.get(arg.gptShort), 5000);
        await S.sleep(500);
        AS.stop(AS.conns.get(arg.gptShort));
        await S.until(() => !quit.opening, 3000);
        res.quit = { kept: quit.parkedId === before.sessionId, said: back(quit, before).said };
        await AS.send(quit, { question: "HISTORY" });
        res.after = { ...back(quit, before), answer: answer(quit) };
        return res;
      } finally {
        for (const conv of made) {
          AS.removeTask(conv);
          AS.forget(conv);
        }
        clear();
        done();
      }
    `,
      { long: c.path, short: short.path, gpt: c.gpt, gptShort: short.gpt, ids: [c.claude, c.gpt, short.claude, short.gpt] }
    );
    const { was, ...never } = out.never;
    assert.deepEqual(never, {
      session: false,
      process: true,
      said: ["The agent could not reopen this conversation, so it starts over without the earlier messages."],
      after: "5 s",
      answer: "History: (none) | resources=0",
    });
    const tries = resumesOf(c.log("gpt"), was);
    assert.ok(tries > 5 && tries < 20, `asked for ${tries} times`);
    assert.deepEqual(out.later, { session: false, soon: true });
    assert.equal(out.anew.opening, false);
    const late = received(c.log("gpt")).filter(m => m.method === "session/resume" && m.params.sessionId === out.anew.was).length;
    assert.ok(late >= 2 && late <= 5, `asked for ${late} times, in the second before New chat`);
    assert.deepEqual(out.quit, { kept: true, said: [] });
    assert.deepEqual(out.after, { session: true, process: true, said: [], answer: "History: PICK first | resources=0" });
  } finally {
    await useMock();
  }
});

test("a session that opened early and had no question is left when its process stops or ends by itself, since Codex can't reopen it: the first question goes to a new one at once, in a tab's chat and in a task, and the chat doesn't say that it forgot messages there never were", async () => {
  await useMock();
  const c = switchConfig("unasked", { gpt: HOLDS });
  try {
    const out = await chrome(
      `${READS}
      ${BACK}
      const res = {};
      const tasks = [];
      try {
        await useConfig(arg.path);
        const first = async (conv, end = conn => AS.stop(conn)) => {
          await AS.ensureSession(conv);
          const before = { conn: conv.conn, sessionId: conv.sessionId };
          await end(conv.conn);
          const parked = conv.parkedId;
          const began = Date.now();
          await AS.send(conv, { question: "PICK first" });
          return { ...back(conv, before), parked, soon: Date.now() - began < 1500, answer: word(conv), was: before.sessionId };
        };
        res.chat = await first(await idle(arg.gpt, arg.url + "?unasked"));
        tasks.push(AS.createTask({ harness: arg.gpt }));
        res.ended = await first(tasks[0], async conn => {
          conn.kill();
          await S.until(() => conn.exited, 5000);
        });
        const task = AS.createTask({ harness: arg.gpt });
        tasks.push(task);
        res.task = await first(task);
        // Its session had a question now, so it comes back.
        const before = { conn: task.conn, sessionId: task.sessionId };
        AS.stop(task.conn);
        await AS.send(task, { question: "HISTORY" });
        res.then = { ...back(task, before), answer: answer(task) };
        return res;
      } finally {
        for (const conv of tasks) {
          AS.removeTask(conv);
          AS.forget(conv);
        }
        clear();
        done();
      }
    `,
      { path: c.path, gpt: c.gpt, ids: [c.claude, c.gpt], url: `${www()}/zen-ux/links.html` }
    );
    for (const name of ["chat", "ended", "task"]) {
      const { was, ...rest } = out[name];
      assert.deepEqual(rest, { session: false, process: true, said: [], parked: null, soon: true, answer: "model=gpt-6-2 effort=low" }, name);
      assert.equal(resumesOf(c.log("gpt"), was), 0, "nothing asked for the session that had no question");
    }
    assert.deepEqual(out.then, { session: true, process: true, said: [], answer: "History: PICK first | resources=0" });
  } finally {
    await useMock();
  }
});

test("a process that lacks a new model stops once for it, not again: one that started since and lacks it too, as with another account, goes on with the list it has, whatever the reads after it name; only a model they name for the first time stops it", async () => {
  await useMock();
  const old = switchConfig("again");
  const newer = switchConfig("again", { gptModels: NEWER_GPT, file: "again-newer" });
  const newest = switchConfig("again", { gptModels: [["gpt-6-4-nova", "GPT-6.4 Nova"], ...NEWER_GPT], file: "again-newest" });
  try {
    const out = await chrome(
      `${READS}
      // The picker reads the models of the config at path, on this chat's own tab.
      const looked = async (path, conv) => {
        const { conn } = conv;
        await useConfig(path);
        later(arg.gpt);
        await look(arg.gpt);
        await read(arg.gpt).done;
        AS.sweep();
        const res = { rows: names(), stopped: conn.stopping };
        shut();
        return res;
      };
      try {
        await useConfig(arg.old);
        const conv = await chat(arg.gpt, arg.url + "?again", "PICK one " + arg.run);
        const first = conv.conn;
        const res = { first: await looked(arg.newer, conv) };
        await useConfig(arg.old);
        await ask(conv, "PICK two " + arg.run);
        const second = conv.conn;
        res.second = { process: second !== first, ...(await looked(arg.newer, conv)) };
        res.third = await looked(arg.newer, conv);
        await ask(conv, "PICK three " + arg.run);
        res.on = { same: conv.conn === second, answer: word(conv) };
        res.newest = await looked(arg.newest, conv);
        return res;
      } finally {
        clear();
        done();
      }
    `,
      { old: old.path, newer: newer.path, newest: newest.path, gpt: old.gpt, ids: [old.claude, old.gpt], url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(out.first, { rows: NEW_ROWS, stopped: true }, "a process from before the read");
    assert.deepEqual(out.second, { process: true, rows: OLD_ROWS, stopped: false }, "the one after it lacks the model too, and stays, with its own list");
    assert.deepEqual(out.third, { rows: OLD_ROWS, stopped: false });
    assert.deepEqual(out.on, { same: true, answer: "model=gpt-6-2 effort=low" });
    assert.deepEqual(out.newest, { rows: ["GPT-6.4 Nova", ...NEW_ROWS], stopped: true }, "another new model");
  } finally {
    await useMock();
  }
});

test("a process from before an update never stops while something in it runs or waits: a turn, a question or a permission for the user, a queued message or a steer between two turns, and with no turn an upload card, a task the user holds or a pick on its way to the session; then it stops, and the chat comes back in a new one with its history and the pick", async () => {
  await useMock();
  const c = switchConfig("waits", { gpt: ["--slow-config", "1"] });
  const updated = switchConfig("waits", { gptModels: NEWER_GPT, file: "waits-updated" });
  try {
    const out = await chrome(
      `${READS}
      const { sweep, next } = AS;
      AS.sweep = () => {}; // the timer's: this test sweeps itself
      const res = { goesOn: {}, space: null };
      let conv = null;
      let task = null;
      try {
        await useConfig(arg.before);
        conv = AS.createConversation("chat");
        conv.harness = arg.gpt;
        task = AS.createTask({ harness: arg.gpt });
        AS.addTask(task, "PICK task");
        await AS.send(conv, { question: "PICK first" });
        await AS.send(task, { question: "PICK task" });
        const { conn, sessionId } = conv;
        if (task.conn !== conn) throw new Error("the chat and the task have a process each");
        // The process goes on, or not, when the sidebar sweeps now.
        const sweeps = name => {
          sweep.call(AS);
          res.goesOn[name] = conv.conn === conn && task.conn === conn && !conn.stopping;
        };
        const card = (chat, role) => S.until(() => chat.messages.find(m => m.role === role && m.answer === null), 10000);
        const begins = async question => {
          AS.send(conv, { question }).catch(() => {});
          await S.until(() => conv.messages.at(-1)?.role === "assistant" && conv.busy, 10000);
        };

        // The read finds the process outdated in the middle of a turn.
        await begins("HOLDTURN");
        await useConfig(arg.after);
        later(arg.gpt);
        AS.learnOptions(arg.gpt);
        await read(arg.gpt).done;
        res.named = AS.learned.get(arg.gpt).models[0].value;
        sweeps("turn");
        AS.cancel(conv);
        await S.until(() => !conv.busy, 10000);

        // Between two turns: what waits is about to go (next).
        AS.next = chat => {
          if (!chat.busy && chat.queue.length) sweeps("queued message");
          if (!chat.busy && chat.steers.length) sweeps("steer");
          return next.call(AS, chat);
        };
        AS.send(conv, { question: "ASKCODEX" }).catch(() => {});
        const question = await card(conv, "ask");
        sweeps("question");
        AS.enqueue(conv, { question: "PICK queued" });
        AS.settleAsk(conv, question, "decline");
        await S.until(() => !conv.busy && conv.messages.at(-1).text?.startsWith("Echo: PICK queued"), 15000);
        await begins("SLOW");
        await AS.steer(conv, { question: "RACE steered" });
        await S.until(() => !conv.busy && conv.messages.at(-1).text?.startsWith("Echo: RACE steered"), 15000);

        AS.send(task, { question: "ASKSTEER" }).catch(() => {});
        const permission = await card(task, "permission");
        sweeps("permission");
        AS.answerPermission(task, permission, permission.options.find(o => o.kind.startsWith("reject")).id);
        await S.until(() => !task.busy, 15000);

        // With no turn running.
        const idle = () => !conv.busy && !task.busy && !AS.inUse(conv) && !AS.inUse(task);
        res.idle = [idle()];
        AS.askUpload(task, { files: [], host: "upload.example", perform: async () => {}, onSettle: () => {} });
        sweeps("upload card");
        AS.settleUploads(task, "ended");
        AS.pickModel(conv, "gpt-6-2-sol").catch(() => {});
        await S.until(() => conn.asked, 1000);
        res.idle.push(idle());
        sweeps("pick");
        await S.until(() => !conv.modelChange, 10000);
        AS.send(task, { question: "SCENARIO:handoff-ends" }).catch(() => {});
        await S.until(() => AS.isHeld(task) && !task.busy, 60000);
        res.space = AS.zenRecord(task).id;
        res.idle.push(idle());
        sweeps("held task");
        await AS.handBack(task);
        await S.until(() => !task.busy && task.messages.at(-1).text?.includes("Thanks, I'm in."), 30000);

        sweeps("nothing");
        res.open = [conv.sessionId, task.sessionId];
        await AS.send(conv, { question: "HISTORY" });
        res.back = { process: conv.conn !== conn, session: conv.sessionId === sessionId, answer: conv.messages.at(-1).text, now: now(conv) };
        res.errors = [conv, task].flatMap(chat => chat.messages.filter(m => m.role === "error").map(m => m.text));
        return res;
      } catch (e) {
        throw new Error(e.message + " after " + JSON.stringify(res));
      } finally {
        Object.assign(AS, { sweep, next });
        if (task) AS.removeTask(task);
        if (conv) AS.forget(conv);
        clear();
        done();
      }
    `,
      { before: c.path, after: updated.path, gpt: c.gpt, ids: [c.claude, c.gpt] }
    );
    if (out.space) {
      await h.call("spaces.finish", { space: out.space, keep: [] }).catch(() => {});
    }
    assert.equal(out.named, "gpt-6-3-astra", "the premise: a read named a model the process lacks");
    assert.deepEqual(out.idle, [true, true, true], "the premise: no turn runs with the upload card, the pick and the hold");
    assert.deepEqual(out.goesOn, {
      turn: true,
      question: true,
      "queued message": true,
      steer: true,
      permission: true,
      "upload card": true,
      pick: true,
      "held task": true,
      nothing: false,
    });
    assert.deepEqual(out.open, [null, null]);
    assert.deepEqual(out.errors, []);
    assert.deepEqual({ ...out.back, answer: undefined }, { process: true, session: true, answer: undefined, now: { model: "gpt-6-2-sol", effort: "low" } });
    assert.match(out.back.answer, /^History: PICK first \/ HOLDTURN \/ ASKCODEX \/ PICK queued \/ SLOW \/ RACE steered \|/);
  } finally {
    await useMock();
  }
});

test("a chat on a model that the update removed, in use in its old process as the read ends, doesn't put the old list back: what its session reports next, as after an effort change, leaves the read's list to every other chat", async () => {
  await useMock();
  const c = switchConfig("removed");
  const updated = switchConfig("removed", { gptModels: NEWER_GPT, file: "removed-updated" });
  try {
    const out = await chrome(
      `${READS}
      const { sweep } = AS;
      AS.sweep = () => {}; // the timer's would stop the old process
      const kept = () => values(AS.options.get(arg.gpt));
      const res = {};
      try {
        await useConfig(arg.before);
        const conv = await chat(arg.gpt, arg.url + "?removed", "PICK removed");
        await AS.pickModel(conv, "gpt-5-6");
        AS.send(conv, { question: "HOLDTURN" }).catch(() => {});
        await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 10000);
        await AS.loadConfig(Services.prefs.setStringPref(arg.pref, arg.after));
        later(arg.gpt);
        AS.learnOptions(arg.gpt);
        await read(arg.gpt).done;
        res.read = kept();
        AS.cancel(conv);
        await S.until(() => !conv.busy, 10000);
        await AS.pickModel(conv, "gpt-5-6", "high");
        res.session = { now: now(conv), offers: values(conv.configOptions) };
        res.kept = kept();
        // Another chat's picker, within the minute: no read comes.
        await idle(arg.gpt, arg.url + "?removednew");
        const last = read(arg.gpt);
        res.other = { rows: await look(arg.gpt), sameRead: read(arg.gpt) === last };
        return res;
      } finally {
        AS.sweep = sweep;
        clear();
        done();
      }
    `,
      { before: c.path, after: updated.path, pref: PREF, gpt: c.gpt, ids: [c.claude, c.gpt], url: `${www()}/zen-ux/links.html` }
    );
    const newer = NEWER_GPT.map(m => m[0]);
    assert.deepEqual(out.read, newer);
    assert.deepEqual(out.session, { now: { model: "gpt-5-6", effort: "high" }, offers: GPT_MODELS.map(m => m[0]) }, "the premise: the session's report has the old list, on the model that's gone");
    assert.deepEqual(out.kept, newer);
    assert.deepEqual(out.other, { rows: NEW_ROWS, sameRead: true });
  } finally {
    await useMock();
  }
});

test("an agent's tab that the arrow keys came to keeps the focus as the read's models come, so that the arrows and Esc go on working in the picker", async () => {
  await useMock();
  const c = switchConfig("tabfocus", { gpt: ["--slow-session", "1"], gptModels: NEWER_GPT });
  try {
    const out = await chrome(
      `${READS}
      const focus = () => doc.activeElement?.dataset?.harness ?? doc.activeElement?.id ?? null;
      const press = k => doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      const res = {};
      try {
        await useConfig(arg.path);
        AS.options.set(arg.gpt, arg.saved);
        await chat(arg.claude, arg.url + "?tabfocus", "PICK tabfocus");
        await look(arg.claude);
        $("pick-fam").querySelector('[aria-selected="true"]').focus();
        press("ArrowRight");
        res.came = { focus: focus(), rows: names() };
        await S.until(() => rows()[0]?.name === "GPT-6.3 Astra", 15000);
        res.then = { focus: focus(), selected: $("pick-fam").querySelector('[aria-selected="true"]').dataset.harness, rows: names() };
        press("ArrowLeft");
        res.left = focus();
        press("ArrowRight");
        press("Escape");
        res.closed = $("picker").hidden;
        return res;
      } finally {
        clear();
        done();
      }
    `,
      { path: c.path, claude: c.claude, gpt: c.gpt, ids: [c.claude, c.gpt], saved: savedOptions(GPT_MODELS), url: `${www()}/zen-ux/links.html` }
    );
    assert.deepEqual(out.came, { focus: c.gpt, rows: OLD_ROWS });
    assert.deepEqual(out.then, { focus: c.gpt, selected: c.gpt, rows: NEW_ROWS });
    assert.equal(out.left, c.claude);
    assert.equal(out.closed, true);
  } finally {
    await useMock();
  }
});

test("a read that fails leaves the picker's list as it was and says nothing in the chat: an agent that can't start, one that ends at once, one that refuses to initialize or to open a session, and one that doesn't answer in time; its process stops, as that of a read whose session never closes, which brings its models all the same; it isn't started again at the next look, only once a minute went by", async () => {
  await useMock();
  const cases = {
    missing: switchConfig("missing", { gptAgent: { command: join(dir, "no-such-agent") } }),
    ends: switchConfig("ends", { gptModels: [] }),
    refuses: switchConfig("refuses", { gpt: ["--refuse", "initialize"] }),
    opensNone: switchConfig("opensnone", { gpt: ["--refuse", "session/new"] }),
    hangs: switchConfig("hangs", { gpt: ["--slow-session", "60"] }),
    neverCloses: switchConfig("nevercloses", { gpt: ["--mute", "session/close"], gptModels: NEWER_GPT }),
  };
  try {
    const out = await chrome(
      `${READS}
      const { readMs } = AS;
      AS.readMs = 1500;
      try {
        const res = {};
        for (const [name, c] of Object.entries(arg.cases)) {
          await useConfig(c.path);
          AS.options.set(c.gpt, arg.saved);
          const conv = await idle(c.gpt, arg.url + "?" + name);
          const first = await look(c.gpt);
          const failed = read(c.gpt);
          await failed.done;
          const after = names();
          shut();
          const next = await look(c.gpt);
          const same = read(c.gpt) === failed;
          shut();
          later(c.gpt);
          await look(c.gpt);
          const again = read(c.gpt) !== failed;
          await read(c.gpt).done;
          shut();
          res[name] = { first, after, next, same, again, kept: JSON.stringify(AS.options.get(c.gpt)) === JSON.stringify(arg.saved), said: conv.messages.length };
        }
        return res;
      } finally {
        AS.readMs = readMs;
        clear();
        done();
      }
    `,
      { cases: Object.fromEntries(Object.entries(cases).map(([name, { path, gpt }]) => [name, { path, gpt }])), ids: Object.values(cases).map(c => c.gpt), saved: savedOptions(GPT_MODELS), url: `${www()}/zen-ux/links.html`, run }
    );
    const kept = { first: OLD_ROWS, after: OLD_ROWS, next: OLD_ROWS, same: true, again: true, kept: true, said: 0 };
    const brought = { ...kept, after: NEW_ROWS, next: NEW_ROWS, kept: false };
    assert.deepEqual(out, { missing: kept, ends: kept, refuses: kept, opensNone: kept, hangs: kept, neverCloses: brought });
    for (const name of ["ends", "refuses", "opensNone", "hangs", "neverCloses"]) {
      assert.deepEqual(processesOf(cases[name].log("gpt")), ["gone", "gone"], `${name}: one process each time`);
    }
    assert.deepEqual(callsOf(cases.opensNone.log("gpt")), ["initialize", "session/new", "initialize", "session/new"]);
    assert.deepEqual(callsOf(cases.neverCloses.log("gpt")), [...ONE_READ, ...ONE_READ]);
  } finally {
    await useMock();
  }
});

test("an agent whose models no session or read ever named has one row in the picker, its own name, with no effort, and keeps it after a read that failed; picking it puts an empty chat on that agent, with no model picked for it", async () => {
  await useMock();
  const c = switchConfig("nolist", { gptAgent: { command: join(dir, "no-such-agent") } });
  try {
    const out = await chrome(
      `${READS}
      try {
        await useConfig(arg.path);
        AS.options.delete(arg.gpt);
        const conv = await idle(arg.claude, arg.url);
        await look(arg.gpt);
        const first = rows();
        await read(arg.gpt).done;
        const after = rows();
        doc.querySelector("#pick-list .pick-row").click();
        await S.until(() => conv.harness === arg.gpt);
        return {
          name: AS.config.agents[arg.gpt].name,
          first,
          after,
          closed: $("picker").hidden,
          model: Services.prefs.getStringPref(pref(arg.gpt, "model"), ""),
          said: conv.messages.length,
        };
      } finally {
        clear();
        done();
      }
    `,
      { path: c.path, claude: c.claude, gpt: c.gpt, ids: [c.claude, c.gpt], url: `${www()}/zen-ux/links.html?nolist`, run }
    );
    const row = [{ name: out.name, effort: null, current: false }];
    assert.deepEqual(out, { name: out.name, first: row, after: row, closed: true, model: "", said: 0 });
  } finally {
    await useMock();
  }
});

test("the picker reads one agent's models at a time, and each agent's at most once a minute, however often it opens and changes tabs; with no agents, as in a dev profile, and for a name that isn't one, it starts nothing", async () => {
  await useMock();
  const c = switchConfig("pace", { claude: ["--slow-session", "1"], gpt: ["--slow-session", "1"] });
  try {
    const out = await chrome(
      `${READS}
      try {
        await useConfig(arg.path);
        await idle(arg.claude, arg.url + "?pace");
        await look(arg.claude);
        await look(arg.gpt);
        const [claude, gpt] = [read(arg.claude), read(arg.gpt)];
        const { startAgent } = AS;
        const res = {};
        AS.startAgent = function (harness, ...rest) {
          if (harness === arg.gpt) res.order = claude.over;
          return startAgent.call(this, harness, ...rest);
        };
        for (let i = 0; i < 3; i++) {
          shut();
          await look(arg.claude);
          await look(arg.gpt);
          await S.sleep(200);
        }
        await gpt.done;
        AS.startAgent = startAgent;
        res.same = read(arg.claude) === claude && read(arg.gpt) === gpt;
        // A minute later for one of them alone.
        later(arg.claude);
        await look(arg.claude);
        await look(arg.gpt);
        res.next = [read(arg.claude) !== claude, read(arg.gpt) !== gpt];
        await read(arg.claude).done;
        shut();
        // The names of the built-in agents, whose CLIs may be on this machine.
        const all = [...AS.learning.keys()];
        const builtin = ["claude", "codex", "gemini"];
        for (const id of builtin) AS.learnOptions(id);
        Services.prefs.setStringPref(arg.pref, "none");
        await AS.loadConfig();
        for (const id of [...builtin, arg.gpt]) AS.learnOptions(id, Date.now() + 61000);
        res.none = AS.learning.size === all.length && read(arg.gpt) === gpt;
        return res;
      } finally {
        clear();
        done();
      }
    `,
      { path: c.path, claude: c.claude, gpt: c.gpt, ids: [c.claude, c.gpt], pref: PREF, url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(out, { order: true, same: true, next: [true, false], none: true });
    assert.deepEqual(callsOf(c.log("claude")), [...ONE_READ, ...ONE_READ]);
    assert.deepEqual(callsOf(c.log("gpt")), ONE_READ);
    assert.deepEqual([processesOf(c.log("claude")), processesOf(c.log("gpt"))], [["gone", "gone"], ["gone"]]);
  } finally {
    await useMock();
  }
});

test("a model the user picked that the agent no longer offers: the label and new chats go by the agent's own default, and the pick stays saved and counts again once the agent offers that model again", async () => {
  await useMock();
  const c = switchConfig("dropped", { gptModels: NEWER_GPT.filter(([value]) => value !== "gpt-6-2-sol") });
  const back = switchConfig("dropped", { gptModels: NEWER_GPT, file: "dropped-back" });
  try {
    const out = await chrome(
      `${READS}
      const chatOn = async name => {
        const conv = await idle(arg.gpt, arg.url + "?" + name);
        const before = label();
        await look(arg.gpt);
        await read(arg.gpt).done;
        const res = { before, after: label(), pick: Services.prefs.getStringPref(pref(arg.gpt, "model"), "") };
        shut();
        await ask(conv, "PICK " + name + " " + arg.run);
        return { ...res, answer: word(conv) };
      };
      try {
        await useConfig(arg.path);
        AS.options.set(arg.gpt, arg.saved);
        Services.prefs.setStringPref(pref(arg.gpt, "model"), "gpt-6-2-sol");
        const res = { gone: await chatOn("dropped") };
        await useConfig(arg.back);
        later(arg.gpt);
        res.back = await chatOn("back");
        return res;
      } finally {
        clear();
        done();
      }
    `,
      { path: c.path, back: back.path, gpt: c.gpt, ids: [c.gpt], saved: savedOptions(GPT_MODELS, "gpt-6-2-sol"), url: `${www()}/zen-ux/links.html`, run }
    );
    assert.deepEqual(out.gone, { before: "GPT-6.2 Sol · low", after: "GPT-6.3 Astra · low", pick: "gpt-6-2-sol", answer: "model=gpt-6-3-astra effort=low" });
    assert.deepEqual(out.back, { before: "GPT-6.3 Astra · low", after: "GPT-6.2 Sol · low", pick: "gpt-6-2-sol", answer: "model=gpt-6-2-sol effort=low" });
  } finally {
    await useMock();
  }
});
