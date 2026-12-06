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
// --gemini: agy 1.5's ACP server in the shapes agy 1.5.21 sends: its name
// and version (MOCK_AGY_VERSION, else 1.5.21), the _meta capability that
// takes a system prompt, a mode option that starts as MOCK_AGY_MODE (else
// "default") and set_config_option changes, and a call named agy's way
// (PERMISSION:mcp_zenius_docs, PERMISSION:run_command), which agy shows
// before it asks. A call of zenius's server may name its server's id, as
// agy 1.5.24 may (PERMISSION:mcp_zenius_4b7e19c2_open), and takes that
// tool's arguments either way (geminiInput). MODE:<id> in a prompt
// switches the session's mode before the answer, as agy would tell its
// client. READ:<name> reads a file of the session's folder as agy's
// read_file shows it, titled by its path from the process's folder.
// TITLE:<words> (up to a full stop) titles the session as agy titles its
// conversations itself: session/list has the title, newest session first
// (MOCK_AGY_LIST_PAGE a page, else 50), and no session_info_update says so.
// agy's own arguments follow --gemini, as a wrapper named agy passes them.
//   node mock-acp.mjs LOG [--no-close] [--gemini ...agy's arguments]
import { appendFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";

const LOG = process.argv[2];
const NO_CLOSE = process.argv.includes("--no-close");
const GEMINI = process.argv.includes("--gemini");
const MODES = ["default", "accept-edits", "auto", "plan"];
const modes = new Map(); // each session's mode, for --gemini
const picked = new Map(); // "<session> <option>" -> its value, for --gemini
const folders = new Map(); // each session's cwd, for --gemini's READ
const titles = new Map(); // each session's title, for --gemini's session/list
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

// The arguments agy gives a call of zenius's server, by its tool.
const ZENIUS_ARGS = new Map([
  ["docs", { topic: "agents" }],
  ["open", { url: "https://example.com/" }],
]);

/**
 * agy's rawInput for a call: its own toolSummary, and for a call of zenius's
 * server, by either of agy's names for it (mcp_zenius_open, or with the
 * server's id, mcp_zenius_4b7e19c2_open), that tool's arguments.
 */
function geminiInput(tool) {
  const zenius = /^mcp_zenius_(?:[0-9a-f]{8}_)?([a-z_]+)$/.exec(tool)?.[1];
  return { toolSummary: "A call", ...ZENIUS_ARGS.get(zenius) };
}

async function ask(sessionId, tool) {
  const id = nextId++;
  const outcome = new Promise(resolve => waiting.set(id, resolve));
  const toolCall = GEMINI
    ? { toolCallId: `call_${id}`, name: tool, title: `Run ${tool}`, kind: "other", rawInput: geminiInput(tool) }
    : { toolCallId: `t${id}`, title: tool, kind: "execute", rawInput: {}, _meta: { claudeCode: { toolName: tool } } };
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", status: GEMINI ? "in_progress" : "pending", ...toolCall } } });
  send({
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall: GEMINI ? { sessionUpdate: "tool_call", status: "pending", ...toolCall } : toolCall,
      options: GEMINI
        ? [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ]
        : [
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
  if (wanted) {
    const result = await ask(params.sessionId, wanted[1]);
    reply = `permission outcome: ${JSON.stringify(result?.outcome ?? null)}`;
  }
  const title = GEMINI ? /\bTITLE:([^.]+)/.exec(text) : null;
  if (title) {
    titles.set(params.sessionId, title[1].trim());
  }
  const read = GEMINI ? /\bREAD:(\S+)/.exec(text) : null;
  if (read) {
    const path = join(folders.get(params.sessionId) ?? process.cwd(), read[1]);
    const call = { toolCallId: `call_${nextId++}`, title: `File ${relative(process.cwd(), path)}`, kind: "read", rawInput: { Path: path }, locations: [{ path }] };
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", status: "in_progress", ...call } } });
    send({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: "completed" } } });
  }
  send({
    method: "session/update",
    params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } },
  });
  answer(id, { stopReason: "end_turn" });
}

/** agy 1.5.21's session options, with the session's mode. */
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
      ["gemini-4-neon", "Gemini 4 Neon"],
      ["gemini-4-carbon", "Gemini 4 Carbon"],
      ["gemini-3-pro", "Gemini 3 Pro"],
      ["gemini-pro-orchestrator", "Gemini Pro Orchestrator"],
      ["claude-opus-5-5", "Claude Opus 5.5"],
      ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
    ]),
    select("thought_level", "Thinking Level", "high", [["low"], ["medium"], ["high"], ["xhigh"]]),
    { ...select("mode", "Mode", "default", MODES.map(id => [id])), currentValue: modes.get(sessionId) },
  ];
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

createInterface({ input: process.stdin }).on("line", line => {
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
                promptCapabilities: { image: true, audio: false, embeddedContext: true },
                sessionCapabilities: { resume: {}, close: {}, load: {} },
                _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
              },
              agentInfo: { name: "Antigravity ACP Server", version: process.env.MOCK_AGY_VERSION || "1.5.21" },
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
      const sessionId = `mock-${nextSession++}`;
      folders.set(sessionId, message.params.cwd);
      answer(message.id, GEMINI ? geminiSession(sessionId) : { sessionId });
      break;
    }
    case "session/resume":
    case "session/load":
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
        // agy's undeclared session/list: its sessions, newest first, a page at a time.
        const size = Number(process.env.MOCK_AGY_LIST_PAGE) || 50;
        const from = Number(/^p(\d+)$/.exec(message.params?.cursor ?? "")?.[1] ?? 0);
        const all = [...folders.keys()].reverse();
        const sessions = all.slice(from, from + size).map(sessionId => ({ sessionId, cwd: folders.get(sessionId), title: titles.get(sessionId) ?? null }));
        answer(message.id, { sessions, ...(from + size < all.length ? { nextCursor: `p${from + size}` } : {}) });
      }
      break;
    case "session/close":
    case "session/cancel":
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
