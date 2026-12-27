// A mock ACP agent for tests/observe/sidebarlimits.test.mjs. It records what
// the sidebar hands an agent's process, one JSON line per event in LOG:
//   {event: "start", argv, cwd, env}   the process as the sidebar started it
//   {event: "request", method, params} every request the sidebar sends
//   {event: "permission", asked, outcome} the answer to a permission request
// Each line has the process's pid, which tells apart the processes that
// share a LOG (a Codex Work chat has one of its own).
// A prompt whose text holds PERMISSION:<tool> asks the sidebar for
// permission to run <tool> (claude-agent-acp's shape, its tool call first, as
// ensureToolCallEmitted sends it) before it answers.
// One that holds NOTICE starts its answer with a config warning, as
// codex-acp 2.6.0 sends Codex's: a session notice to a client whose
// initialize declared session.notices, else text in the answer. NOTICE:error
// sends an error notice instead (the sidebar), as claude-agent-acp's v2
// sends an API error.
// --no-close: an agent that declares no sessionCapabilities.close.
// --holds=<seconds>: ends as codex-acp 2.6.0 does over the real Codex
// (0.180.0), whose own process goes on for a while after the adapter's (2.0
// to 2.1 s on Linux) and has its sessions until then: one of this one's does,
// and another mock's resume or load of a session is refused meanwhile, in
// Codex's words (LOG.held.json: the process that has each session). Its
// session ids have its pid, so that no two processes give the same.
// --gemini: agy 1.6's ACP server, in the shapes and with the behavior
// measured with agy 1.6.1 (the capabilities are 1.6.4's too): its name and
// version (MOCK_AGY_VERSION, else 1.6.4), a mode option that starts as
// MOCK_AGY_MODE (else "default") and set_config_option changes, and its
// state in the Gemini home its arguments name (--gemini-dir), where a session
// leaves antigravity-cli/conversations/<id>.db, so that another process
// resumes or forks it. Its prompts take, each on a line of its own:
//   TOOL:<name> <arguments as JSON>   the model calls a tool, and it goes agy's
//     whole way: shown; judged by the home's hooks.json, its commands run as
//     agy runs them, with the input agy gives them, each for its `timeout`
//     (seconds; 30 without one, as agy's manual says); then run, refused, or
//     asked about. The log has each step, {event: "call", name, args}, "hook"
//     with its decision, "permission", and "ran" for a call that runs;
//     read_file then really reads, and ask_question asks the client
//     (elicitation/create), whose "answer" the log's "ran" has. An MCP tool
//     it has loaded (mcp_zenius_open) goes the same way. When a hook gives
//     no answer (MOCK_AGY_HOOKS=none: none does), agy's own rule decides
//     (ownRule), and the log has that too, {event: "own", decision}.
//   CALL:<JSON>   a call and its permission request in the shapes given:
//     {shown, asked, options}, the tool_call's fields (null: it isn't shown),
//     the request's (left out: the same) and its options' kinds (left out:
//     agy's two). One allowed is logged as "ran" too.
//   FORM:<JSON>   a form that comes in a call of the tool named (`in`, null
//     for no call), with the fields given (`properties`) and _meta: {event:
//     "form", in, answer}. `unshown`: its call's id, with no call shown.
//   PERMISSION:<tool>   as above, by agy's shapes: a request past the hooks.
//   READ:<name>   a TOOL: read_file of a file of the session's folder.
//   MODE:<id>   switches the session's mode before the answer, as agy would
//     tell its client.
//   TITLE:<words> (up to a full stop)   titles the session as agy titles its
//     conversations itself: it says so early in this turn and each later one
//     (session_info_update; MOCK_AGY_TITLES=list: it doesn't), and
//     session/list has the title, newest session first (MOCK_AGY_LIST_PAGE a
//     page, else 50).
// MOCK_AGY_SIGN_IN=1: it opens a session only when signed in, as 1.6.1 reads
// its files: antigravity-oauth-token-unified first, which must hold a token
// of that kind ("unified ..."), then antigravity-oauth-token.
// MOCK_AGY_HOLD=<file>: while that file is there, session/new has its
// conversation on disk and no answer yet, and SIGTERM doesn't end the
// process, as when agy is busy: only a kill or its stdin's end does.
// agy's own arguments follow --gemini, as a wrapper named agy passes them.
//   node mock-acp.mjs LOG [--no-close] [--holds=<seconds>] [--gemini ...agy's arguments]
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";

const LOG = process.argv[2];
const NO_CLOSE = process.argv.includes("--no-close");
const HOLDS = Number(process.argv.find(arg => arg.startsWith("--holds="))?.slice("--holds=".length)) || 0;
const GEMINI = process.argv.includes("--gemini");
const MODES = ["default", "accept-edits", "auto", "plan"];
// agy's own folder in its Gemini home, with a file for each conversation.
const STATE = join(process.argv.find(arg => arg.startsWith("--gemini-dir="))?.slice("--gemini-dir=".length) || ".", "antigravity-cli");
const conversationFile = id => join(STATE, "conversations", `${id}.db`);
const modes = new Map(); // each session's mode, for --gemini
const picked = new Map(); // "<session> <option>" -> its value, for --gemini
const folders = new Map(); // each open session's cwd, for --gemini
const log = entry => appendFileSync(LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

log({ event: "start", argv: process.argv.slice(2), cwd: process.cwd(), env: process.env });

let nextSession = 1;
let nextId = 1000;
let notices = false; // the client's session.notices capability
const waiting = new Map();

function answer(id, result) {
  send({ id, result });
}

// --- Codex under codex-acp (--holds) -------------------------------------------

const HELD = `${LOG}.held.json`;
const codex = HOLDS ? spawn("/bin/sh", ["-c", `cat >/dev/null; sleep ${HOLDS}`], { stdio: ["pipe", "ignore", "ignore"] }) : null;
codex?.unref();
codex?.stdin.unref();
const holders = () => (existsSync(HELD) ? JSON.parse(readFileSync(HELD, "utf8")) : {});

/** This process's Codex has the session from now on. */
function hold(sessionId) {
  if (codex) {
    writeFileSync(HELD, JSON.stringify({ ...holders(), [sessionId]: codex.pid }));
  }
}

/** Whether another process's Codex has the session still. */
function heldElsewhere(sessionId) {
  const pid = codex ? holders()[sessionId] : null;
  if (!pid || pid === codex.pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// --- agy (--gemini) -----------------------------------------------------------

/** A conversation as agy keeps it: its answers' ids, in turns, and its title. Null for one it doesn't know. */
function conversation(id) {
  try {
    return JSON.parse(readFileSync(conversationFile(id), "utf8"));
  } catch {
    return null;
  }
}

function keepConversation(id, kept) {
  mkdirSync(join(STATE, "conversations"), { recursive: true });
  writeFileSync(conversationFile(id), JSON.stringify(kept));
}

/** How agy shows a call: its kind and title. */
function shape(name, args) {
  switch (name) {
    case "call_mcp_tool":
      return { kind: "execute", title: `MCP Tool ${args.ToolName}` };
    case "read_file":
      return { kind: "read", title: `File ${relative(process.cwd(), String(args.Path))}`, locations: [{ path: args.Path }] };
    case "write_file":
    case "edit_file":
      return { kind: "edit", title: `File ${relative(process.cwd(), String(args.Path))}`, locations: [{ path: args.Path }] };
    case "run_command":
      return { kind: "execute", title: String(args.CommandLine) };
    case "search_web":
      return { kind: "search", title: `"${args.query}" on Web` };
    default:
      return { kind: "other", title: `Run ${name}` };
  }
}

const update = (sessionId, fields) => send({ method: "session/update", params: { sessionId, update: fields } });

/** The folders a session's own rule and its hooks' input have: its own, the other open sessions', the process's. */
const workspaces = sessionId => [folders.get(sessionId), ...[...folders].filter(([id]) => id !== sessionId).map(([, path]) => path), process.cwd()];

/** What the home's PreToolUse hooks answer to a call: {decision, reason}, or null when none answers. */
function hooked(sessionId, call, said) {
  if (process.env.MOCK_AGY_HOOKS === "none") {
    return null;
  }
  const config = join(STATE, "..", "config");
  const groups = Object.values(JSON.parse(readFileSync(join(config, "hooks.json"), "utf8"))).flatMap(hook => hook.PreToolUse ?? []);
  const brain = join(STATE, "brain", sessionId);
  const input = JSON.stringify({
    artifactDirectoryPath: brain,
    conversationId: sessionId,
    cwd: folders.get(sessionId),
    hookEventName: "PreToolUse",
    lastUserInput: said,
    modelName: "gemini-4-neon-high",
    rootConversationId: sessionId,
    stepIdx: 2,
    toolCall: { args: call.args, id: call.id, name: call.name },
    transcriptPath: join(brain, ".system_generated", "logs", "transcript_full.jsonl"),
    workspacePaths: workspaces(sessionId),
  });
  for (const group of groups.filter(({ matcher }) => new RegExp(matcher).test(call.name))) {
    for (const { command, timeout = 30 } of group.hooks) {
      const run = spawnSync("sh", ["-c", command], { cwd: config, input, encoding: "utf8", timeout: timeout * 1000, killSignal: "SIGKILL" });
      try {
        const answer = run.status === 0 ? JSON.parse(run.stdout) : null;
        if (answer) {
          return { decision: "allow", ...answer };
        }
      } catch {}
    }
  }
  return null;
}

/**
 * agy's own rule in its default mode, where no hook answers, as measured with
 * 1.6.1: "allow", "ask" or "deny". It runs web search, and starts a schedule
 * or a subagent; it asks before a workflow, and before the rest here (a swarm
 * isn't measured). A read runs in the folder of any session open in the
 * process and in the process's own. In its Gemini home it runs in what agy
 * saved for any session with a conversation there (brain/<session>/) and in
 * its notes of zenius's tools (mcp/zenius/), is asked about for hooks.json
 * and in conversations/, and is refused by agy itself anywhere else. Outside
 * them all it is asked about.
 */
function ownRule(sessionId, { name, args }) {
  if (name !== "read_file") {
    return ["search_web", "schedule", "invoke_subagent"].includes(name) ? "allow" : "ask";
  }
  const home = join(STATE, "..");
  const conversations = join(STATE, "conversations");
  const inside = (path, folder) => existsSync(folder) && path.startsWith(`${realpathSync(folder)}/`);
  try {
    const real = realpathSync(args.Path);
    const saved = readdirSync(conversations).map(file => join(STATE, "brain", file.replace(/\.db$/, "")));
    if ([...workspaces(sessionId), ...saved, join(STATE, "mcp", "zenius")].some(folder => inside(real, folder))) {
      return "allow";
    }
    const asks = !inside(real, home) || inside(real, conversations) || real === realpathSync(join(home, "config", "hooks.json"));
    return asks ? "ask" : "deny";
  } catch {
    return "ask";
  }
}

/** Ask the client for one call, agy's options being these two; whether it may run. */
async function permission(sessionId, toolCall, tag, kinds = ["allow_once", "reject_once"]) {
  const id = nextId++;
  const outcome = new Promise(resolve => waiting.set(id, resolve));
  const ids = { allow_once: "allow", reject_once: "deny" };
  const options = kinds.map(kind => ({ optionId: ids[kind] ?? kind, name: kind, kind }));
  send({ id, method: "session/request_permission", params: { sessionId, toolCall, options } });
  // A sidebar that never answers fails the test instead of hanging it.
  const result = await Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve(null), 15000))]);
  log({ event: "permission", asked: tag, outcome: result?.outcome ?? null });
  return /^allow/.test(result?.outcome?.optionId ?? "");
}

/**
 * A tool call of the model's, agy's whole way (the file's header). False
 * when the client refused it, which ends agy's turn.
 */
async function geminiCall(sessionId, name, args, said, { hooks = true } = {}) {
  const call = { id: `call_${nextId++}`, name, args };
  const fields = { toolCallId: call.id, name, args, ...shape(name, args), rawInput: args };
  log({ event: "call", name, args });
  update(sessionId, { sessionUpdate: "tool_call", status: "in_progress", ...fields });
  const answer = hooks ? hooked(sessionId, call, said) : { decision: "ask" };
  if (hooks) {
    log({ event: "hook", name, args, decision: answer?.decision ?? null });
  }
  const end = (status, text) =>
    update(sessionId, { sessionUpdate: "tool_call_update", status, ...fields, ...(text === undefined ? {} : { content: [{ type: "content", content: { type: "text", text } }], rawOutput: text }) });
  if (answer?.decision === "deny" || answer?.decision === "deny_unless_prior_grant") {
    end("failed", `tool call denied by pre-tool hook: ${answer.reason}`);
    return true;
  }
  const own = answer ? null : ownRule(sessionId, call);
  if (own) {
    log({ event: "own", name, args, decision: own });
  }
  if (own === "deny") {
    end("failed", `permission check failed for ${name} "${args.Path}": Permission denied for ${name}(${args.Path}). Matches hardcoded system protection boundary rule.`);
    return true;
  }
  if ((own ?? answer.decision) !== "allow") {
    update(sessionId, { sessionUpdate: "tool_call_update", status: "pending", ...fields });
    if (!(await permission(sessionId, { sessionUpdate: "tool_call", status: "pending", ...fields }, name === "call_mcp_tool" ? `${args.ServerName}/${args.ToolName}` : name))) {
      end("failed");
      return false;
    }
    update(sessionId, { sessionUpdate: "tool_call_update", status: "in_progress", ...fields });
  }
  if (name === "ask_question") {
    update(sessionId, { sessionUpdate: "tool_call_update", status: "pending", ...fields });
    const answer = await form(sessionId, call.id, args.questions);
    update(sessionId, { sessionUpdate: "tool_call_update", status: "in_progress", ...fields });
    log({ event: "ran", name, args, answer });
    end("completed");
    return true;
  }
  log({ event: "ran", name, args });
  if (name === "read_file") {
    try {
      const text = readFileSync(args.Path, "utf8");
      end("completed", `Showing lines 1-${text.split("\n").length} of ${text.split("\n").length}\n${text}`);
    } catch (e) {
      end("failed", e.message);
    }
    return true;
  }
  end("completed", "done");
  return true;
}

/** Ask the client for the answers to ask_question's questions, or for the form fields given: its answer, or null. */
async function form(sessionId, toolCallId, questions, properties = null, meta = null) {
  const id = nextId++;
  const outcome = new Promise(resolve => waiting.set(id, resolve));
  const fields = (questions ?? []).flatMap(({ question, options, is_multi_select }, i) => {
    const choices = options.map((title, n) => ({ const: String(n + 1), title }));
    return [
      [`q${i + 1}`, is_multi_select ? { type: "array", title: question, items: { anyOf: choices } } : { type: "string", title: question, oneOf: choices }],
      [`q${i + 1}_other`, { type: "string", title: "Other", description: `Optional free-form answer to: ${question}` }],
    ];
  });
  const message = questions?.length > 1 ? `The agent has ${questions.length} questions.` : "The agent has a question.";
  const schema = { type: "object", properties: properties ?? Object.fromEntries(fields) };
  send({ id, method: "elicitation/create", params: { sessionId, ...(toolCallId ? { toolCallId } : {}), ...(meta ? { _meta: meta } : {}), mode: "form", message, requestedSchema: schema } });
  return Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve(null), 15000))]);
}

/** FORM's: a form in a call of the tool named, or in none. */
async function givenForm(sessionId, { in: name, unshown = false, properties, _meta }) {
  const toolCallId = name ? `call_${nextId++}` : null;
  if (name && !unshown) {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId, status: "in_progress", name, args: {}, ...shape(name, {}), rawInput: {} });
  }
  log({ event: "form", in: name, answer: await form(sessionId, toolCallId, null, properties, _meta) });
  if (name && !unshown) {
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
  }
}

/** CALL's: a call and its permission request in the shapes the test gives. */
async function givenCall(sessionId, { shown, asked, options }) {
  const toolCallId = `call_${nextId++}`;
  log({ event: "call", name: "CALL", args: { shown, asked, options } });
  if (shown) {
    update(sessionId, { sessionUpdate: "tool_call", toolCallId, status: "in_progress", ...shown });
  }
  const allowed = await permission(sessionId, { sessionUpdate: "tool_call", toolCallId, status: "pending", ...(asked ?? shown) }, "CALL", options);
  if (allowed) {
    log({ event: "ran", name: "CALL" });
  }
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" });
  return allowed;
}

/** The arguments agy gives a call of zenius's server, by its tool, with agy's own summary. */
const ZENIUS_ARGS = new Map([
  ["mcp_zenius_docs", { topic: "agents" }],
  ["mcp_zenius_open", { url: "https://example.com/" }],
]);

/** The calls a prompt asks agy's model for, one a line, until the client refuses one. */
async function geminiCalls(sessionId, prompt) {
  const text = prompt.map(block => block.text ?? "").join("\n");
  for (const line of text.split("\n")) {
    const tool = /\bTOOL:(\S+)(?: (\{.*\}))?/.exec(line);
    const given = /\bCALL:(\{.*\})/.exec(line);
    const asks = /\bFORM:(\{.*\})/.exec(line);
    const read = /\bREAD:(\S+)/.exec(line);
    const wanted = /\bPERMISSION:(\S+)/.exec(line);
    let went = true;
    if (tool) {
      went = await geminiCall(sessionId, tool[1], JSON.parse(tool[2] ?? "{}"), text);
    } else if (given) {
      went = await givenCall(sessionId, JSON.parse(given[1]));
    } else if (asks) {
      await givenForm(sessionId, JSON.parse(asks[1]));
    } else if (read) {
      went = await geminiCall(sessionId, "read_file", { Path: join(folders.get(sessionId), read[1]) }, text);
    } else if (wanted) {
      went = await geminiCall(sessionId, wanted[1], { toolSummary: "A call", ...ZENIUS_ARGS.get(wanted[1]) }, text, { hooks: false });
    }
    if (!went) {
      return false;
    }
  }
  return true;
}

/** Whether agy is signed in, by the files of its home (MOCK_AGY_SIGN_IN). */
function signedIn() {
  const read = name => (existsSync(join(STATE, name)) ? readFileSync(join(STATE, name), "utf8") : null);
  return !process.env.MOCK_AGY_SIGN_IN || (read("antigravity-oauth-token-unified")?.startsWith("unified ") ?? read("antigravity-oauth-token")?.startsWith("old ") ?? false);
}

// --- Every agent ------------------------------------------------------------------

async function ask(sessionId, tool) {
  const id = nextId++;
  const outcome = new Promise(resolve => waiting.set(id, resolve));
  const toolCall = { toolCallId: `t${id}`, title: tool, kind: "execute", rawInput: {}, _meta: { claudeCode: { toolName: tool } } };
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", status: "pending", ...toolCall } } });
  send({
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall,
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    },
  });
  // A sidebar that never answers fails the test instead of hanging it.
  const result = await Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve(null), 15000))]);
  log({ event: "permission", asked: tool, outcome: result?.outcome ?? null });
  const allowed = result?.outcome?.optionId === "allow";
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: allowed ? "completed" : "failed" } } });
  return result;
}

async function prompt(id, params) {
  const text = (params.prompt ?? []).map(block => block.text ?? "").join(" ");
  const wanted = /PERMISSION:(\S+)/.exec(text);
  let reply = "ok";
  const notice = /\bNOTICE(?::(\w+))?\b/.exec(text);
  if (notice) {
    const severity = notice[1] ?? "warning";
    const [title, description] =
      severity === "error" ? ["API error", "529 Overloaded. Try again in a moment."] : ["`[features].multi_agent` is deprecated."];
    send({
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: notices
          ? { sessionUpdate: "notice", severity, title, ...(description ? { description } : {}) }
          : { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Warning: ${title}\n\n` } },
      },
    });
  }
  const mode = GEMINI ? /\bMODE:(\S+)/.exec(text) : null;
  if (mode) {
    modes.set(params.sessionId, mode[1]);
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: mode[1] } } });
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "config_option_update", configOptions: geminiOptions(params.sessionId) } } });
    // Time for the sidebar to stop this process before the answer.
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  if (GEMINI) {
    const kept = conversation(params.sessionId);
    const title = /\bTITLE:([^.]+)/.exec(text)?.[1].trim() ?? kept.title;
    const step = `step-${(kept.turns.length + 1) * 2}`;
    if (title && process.env.MOCK_AGY_TITLES !== "list") {
      update(params.sessionId, { sessionUpdate: "session_info_update", title });
    }
    // A call the client refused ends agy's turn, with no answer.
    if (await geminiCalls(params.sessionId, params.prompt ?? [])) {
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply }, messageId: step });
    }
    keepConversation(params.sessionId, { ...kept, turns: [...kept.turns, step], title });
    answer(id, { stopReason: "end_turn" });
    return;
  }
  if (wanted) {
    const result = await ask(params.sessionId, wanted[1]);
    reply = `permission outcome: ${JSON.stringify(result?.outcome ?? null)}`;
  }
  send({
    method: "session/update",
    params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } },
  });
  answer(id, { stopReason: "end_turn" });
}

/** agy 1.6.1's session options, with the session's mode. */
function geminiOptions(sessionId) {
  const select = (id, name, start, choices) => ({
    id,
    name,
    category: id,
    type: "select",
    currentValue: picked.get(`${sessionId} ${id}`) ?? start,
    options: choices.map(([value, label]) => ({ value, name: label ?? value })),
  });
  return [
    select("model", "Model", "gemini-4-neon", [
      ["gemini-4-neon", "Gemini Neon"],
      ["gemini-4-carbon", "Gemini Carbon"],
      ["gemini-helium", "Gemini Helium"],
      ["gemini-3-pro", "Gemini 3 Pro"],
      ["gemini-pro-orchestrator", "Orchestrator (Carbon)"],
      ["claude-opus-5-5", "Claude Opus 5.5"],
      ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
    ]),
    select("thought_level", "Thinking Level", "high", [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra"]]),
    { ...select("mode", "Mode", "default", MODES.map(id => [id])), currentValue: modes.get(sessionId) },
  ];
}

/** Waits while the test holds a new session's answer (MOCK_AGY_HOLD), and ends with its stdin meanwhile, as when Zen crashed. */
async function released() {
  const busy = () => {};
  process.on("SIGTERM", busy);
  while (process.env.MOCK_AGY_HOLD && existsSync(process.env.MOCK_AGY_HOLD)) {
    await new Promise(resolve => setTimeout(resolve, 20));
    if (process.stdin.readableEnded) {
      process.exit();
    }
  }
  process.off("SIGTERM", busy);
}

/** What agy answers a session it opens or reopens. */
function geminiSession(sessionId) {
  if (!modes.has(sessionId)) {
    modes.set(sessionId, process.env.MOCK_AGY_MODE || "default");
  }
  return {
    sessionId,
    modes: { currentModeId: modes.get(sessionId), availableModes: MODES.map(id => ({ id, name: id })) },
    configOptions: geminiOptions(sessionId),
  };
}

createInterface({ input: process.stdin }).on("line", async line => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === undefined) {
    // A response to one of our requests.
    waiting.get(message.id)?.(message.result);
    waiting.delete(message.id);
    return;
  }
  log({ event: "request", method: message.method, params: message.params });
  switch (message.method) {
    case "initialize": {
      const declared = message.params?.clientCapabilities?.session?.notices;
      notices = typeof declared === "object" && declared !== null && !Array.isArray(declared);
      answer(
        message.id,
        GEMINI
          ? {
              protocolVersion: 1,
              agentCapabilities: {
                loadSession: true,
                promptCapabilities: { image: true, audio: true, embeddedContext: true },
                sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} },
                mcpCapabilities: { http: true },
                auth: { logout: {} },
                _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true, turnUsage: true } },
              },
              agentInfo: { name: "Antigravity ACP Server", version: process.env.MOCK_AGY_VERSION || "1.6.4" },
            }
          : {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, fork: {}, ...(NO_CLOSE ? {} : { close: {} }) } },
              agentInfo: { name: "mock-acp", version: "1" },
            }
      );
      break;
    }
    case "session/new":
    case "session/fork": {
      if (!GEMINI) {
        const sessionId = HOLDS ? `mock-${process.pid}-${nextSession++}` : `mock-${nextSession++}`;
        hold(sessionId);
        answer(message.id, { sessionId });
        break;
      }
      if (!signedIn()) {
        send({ id: message.id, error: { code: -32000, message: "Authentication required" } });
        break;
      }
      // agy's fork goes on after the turn the message its _meta names is in.
      let kept = { turns: [], title: null };
      if (message.method === "session/fork") {
        const source = conversation(message.params.sessionId);
        const turn = source?.turns.indexOf(message.params._meta?.jetbrains?.air?.fork?.messageId) ?? -1;
        if (turn < 0) {
          send({ id: message.id, error: { code: -32602, message: "unknown messageId" } });
          break;
        }
        kept = { ...source, turns: source.turns.slice(0, turn + 1) };
      }
      const sessionId = randomUUID();
      folders.set(sessionId, message.params.cwd);
      keepConversation(sessionId, { ...kept, started: Date.now() });
      await released();
      answer(message.id, geminiSession(sessionId));
      break;
    }
    case "session/resume":
    case "session/load":
      if (GEMINI && !conversation(message.params.sessionId)) {
        send({ id: message.id, error: { code: -32002, message: "Resource not found" } });
        break;
      }
      if (heldElsewhere(message.params.sessionId)) {
        send({ id: message.id, error: { code: -32600, message: "Invalid request: This Codex session is in use by another Codex client (the Codex app, the CLI or an IDE extension)." } });
        break;
      }
      hold(message.params.sessionId);
      folders.set(message.params.sessionId, message.params.cwd);
      answer(message.id, GEMINI ? geminiSession(message.params.sessionId) : {});
      break;
    case "session/set_config_option":
      if (!GEMINI) {
        send({ id: message.id, error: { code: -32601, message: `${message.method} isn't mocked` } });
      } else {
        if (message.params.configId === "mode") {
          modes.set(message.params.sessionId, message.params.value);
        } else {
          picked.set(`${message.params.sessionId} ${message.params.configId}`, message.params.value);
        }
        answer(message.id, { configOptions: geminiOptions(message.params.sessionId) });
      }
      break;
    case "session/prompt":
      prompt(message.id, message.params);
      break;
    case "session/list":
      if (!GEMINI) {
        send({ id: message.id, error: { code: -32601, message: `${message.method} isn't mocked` } });
      } else {
        // agy's sessions that had a turn, newest first, a page at a time.
        const size = Number(process.env.MOCK_AGY_LIST_PAGE) || 50;
        const from = Number(/^p(\d+)$/.exec(message.params?.cursor ?? "")?.[1] ?? 0);
        const all = readdirSync(join(STATE, "conversations"))
          .map(name => ({ sessionId: name.replace(/\.db$/, ""), kept: conversation(name.replace(/\.db$/, "")) }))
          .filter(({ kept }) => kept?.turns.length)
          .sort((x, y) => y.kept.started - x.kept.started);
        const sessions = all.slice(from, from + size).map(({ sessionId, kept }) => ({ sessionId, cwd: folders.get(sessionId) ?? null, title: kept.title }));
        answer(message.id, { sessions, ...(from + size < all.length ? { nextCursor: `p${from + size}` } : {}) });
      }
      break;
    case "session/close":
    case "session/cancel":
      if (message.method === "session/close") {
        folders.delete(message.params?.sessionId);
      }
      if (message.id !== undefined) {
        answer(message.id, {});
      }
      break;
    default:
      if (message.id !== undefined) {
        send({ id: message.id, error: { code: -32601, message: `${message.method} isn't mocked` } });
      }
  }
});
