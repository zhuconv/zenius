// zenius's agent sidebar (docs/agent-sidebar.md), headless: the model picker
// (each family's newest models, each model's effort, no Default row, its
// note, a pick while the agent answers), a chat switched to another agent,
// the options file, and the models of an agent that hasn't reported them yet.
// The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chrome, config, dir, lastLine, PICKER, received, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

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
// other tests' agents may be running.
function switchConfig(name, { claude = [], gpt = [], gptAgent = {} } = {}) {
  const base = JSON.parse(readFileSync(config, "utf8")).agents.mockclaude;
  const log = id => join(dir, "logs", `switch-${name}-${id}.log`);
  const agent = (id, label, models, flags) => ({ ...base, name: label, args: [...base.args.slice(0, 2), log(id), ...flags], env: { ...base.env, MOCK_MODELS: JSON.stringify(models) } });
  const ids = { claude: `${name}claude`, gpt: `${name}gpt` };
  const agents = { [ids.claude]: agent("claude", "Mock Claude", CLAUDE_MODELS, ["--claude", ...claude]), [ids.gpt]: { ...agent("gpt", "Mock GPT", GPT_MODELS, gpt), ...gptAgent } };
  const path = join(dir, `config-switch-${name}.json`);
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

test("the picker asks an agent that hasn't reported its models in this profile for them: its family's tab offers the agent's name until they come, from a session of its own opened only for that and closed, with no question; the chat keeps its agent; one that can't start is asked once while Zen runs", async () => {
  await useMock();
  const c = switchConfig("learn");
  const broken = switchConfig("learnbroken", { gptAgent: { command: join(dir, "no-such-agent") } });
  try {
    const out = await chrome(
      `${PICKER}
      const values = options => options?.find(o => o.id === "model")?.options.map(o => o.value) ?? null;
      const gptTab = () => $("pick-fam").querySelector('[data-harness="' + current.gpt + '"]');
      let current = arg.c;
      const look = async () => {
        await openPicker();
        gptTab().click();
        await S.until(() => gptTab().getAttribute("aria-selected") === "true");
        return rows().map(r => r.name);
      };
      const started = [];
      const connection = AS.connection;
      AS.connection = function (harness, ...rest) {
        started.push(harness);
        return connection.call(this, harness, ...rest);
      };
      try {
        await useConfig(arg.c.path);
        const conv = await chat(arg.c.claude, arg.url + "?learn", "PICK learn " + arg.run);
        await S.until(() => label() === "Opus 5.5 · xhigh");
        const res = { before: values(AS.options.get(arg.c.gpt)) };
        res.first = await look();
        await S.until(() => rows()[0]?.name.startsWith("GPT"), 15000);
        res.rows = rows().map(r => r.name);
        key("Escape");
        res.again = await look();
        key("Escape");
        res.chat = { agent: conv.harness, label: label() };
        res.kept = values(AS.options.get(arg.c.gpt));
        // An agent that can't start: its name stays, and a second look doesn't start it again.
        current = arg.broken;
        await useConfig(arg.broken.path);
        await chat(arg.broken.claude, arg.url + "?broken", "PICK broken " + arg.run);
        res.broken = await look();
        key("Escape");
        await S.until(() => AS.learning.has(arg.broken.gpt));
        await AS.learning.get(arg.broken.gpt).catch(() => {});
        res.brokenAgain = await look();
        key("Escape");
        res.tries = started.filter(h => h === arg.broken.gpt).length;
        return res;
      } finally {
        AS.connection = connection;
        done();
      }
    `,
      { c, broken, url: `${www()}/zen-ux/links.html`, run }
    );
    assert.equal(out.before, null, "no list of the GPT agent's yet");
    assert.deepEqual(out.first, ["Mock GPT"], "the agent's name until its models come");
    assert.deepEqual(out.rows, ["GPT-6.2", "GPT-6.2 Sol"], "then its newest models");
    assert.deepEqual(out.again, ["GPT-6.2", "GPT-6.2 Sol"], "kept from then on");
    assert.deepEqual(out.kept, GPT_MODELS.map(m => m[0]), "in the options too");
    assert.deepEqual(out.chat, { agent: c.claude, label: "Opus 5.5 · xhigh" }, "the chat stays on its agent");
    const gpt = received(c.log("gpt"));
    assert.deepEqual(gpt.filter(m => m.method.startsWith("session/")).map(m => m.method), ["session/new", "session/close"], "one session, opened for the models and closed, with no question");
    assert.deepEqual(out.broken, ["Mock GPT"], "an agent that can't start keeps its name");
    assert.deepEqual(out.brokenAgain, ["Mock GPT"]);
    assert.equal(out.tries, 1, "and is asked once");
  } finally {
    await useMock();
  }
});
