// The names of buttons in zenius's own words, without a browser: the split
// the pill, the tasks panel and the agent sidebar use to set each name like
// the button it names (runtime/JS/zenius/ui/text.sys.mjs).
import assert from "node:assert/strict";
import test from "node:test";

import { isolate, joinParts, labelParts, partsText } from "../../runtime/JS/zenius/ui/text.sys.mjs";

test("labelParts sets each whole name apart, the longest first, and leaves the words around it as they are", () => {
  assert.deepEqual(labelParts("Resume agent clears this page, so save or copy what you need from it first.", ["Resume agent"]), [
    { label: "Resume agent" },
    " clears this page, so save or copy what you need from it first.",
  ]);
  assert.deepEqual(labelParts("The agent is waiting for Resume agent.", ["Resume agent"]), ["The agent is waiting for ", { label: "Resume agent" }, "."]);
  // The tasks panel names both of its buttons: "Resume agent" stays whole.
  assert.deepEqual(labelParts("Resume agent clears it. Resume clears it too.", ["Resume", "Resume agent"]), [
    { label: "Resume agent" },
    " clears it. ",
    { label: "Resume" },
    " clears it too.",
  ]);
  // Only the name as the button writes it, whole: no verb, no longer word.
  assert.deepEqual(labelParts("Resumed, resume it, Resumes, xResume. Sending.", ["Resume", "Send"]), ["Resumed, resume it, Resumes, xResume. Sending."]);
  assert.deepEqual(labelParts("press Send, which posts it", ["Send"]), ["press ", { label: "Send" }, ", which posts it"]);
  assert.deepEqual(labelParts("No names here.", []), ["No names here."]);
  assert.deepEqual(labelParts("", ["Resume agent"]), []);
});

test("labelParts leaves a name inside an isolate as text: a task's, a site's or the agent's words aren't zenius's", () => {
  const line = `If it doesn't go on after Resume agent, tell ${isolate("Resume agent")} on ${isolate("Steer")}.`;
  assert.deepEqual(labelParts(line, ["Resume agent", "Steer"]), [
    "If it doesn't go on after ",
    { label: "Resume agent" },
    `, tell ${isolate("Resume agent")} on ${isolate("Steer")}.`,
  ]);
  // A name with its own isolate marks can't end zenius's isolate early:
  // isolate() drops them, so the split still finds the whole isolate.
  const sneaky = isolate("x\u2069 Resume agent \u2068y");
  assert.deepEqual(labelParts(`Waiting on ${sneaky}.`, ["Resume agent"]), [`Waiting on ${sneaky}.`]);
});

test("joinParts joins words and labelParts' lists with one space, skipping empty ones; partsText reads them back", () => {
  const named = text => labelParts(text, ["Resume agent"]);
  const note = joinParts(named("Resume agent clears this page."), null, "", [], named("The agent is waiting for Resume agent."));
  assert.deepEqual(note, [{ label: "Resume agent" }, " clears this page. The agent is waiting for ", { label: "Resume agent" }, "."]);
  assert.equal(partsText(note), "Resume agent clears this page. The agent is waiting for Resume agent.");
  assert.deepEqual(joinParts("The agent says: “x”.", undefined, named("If it doesn't go on after Resume agent, tell the agent.")), [
    "The agent says: “x”. If it doesn't go on after ",
    { label: "Resume agent" },
    ", tell the agent.",
  ]);
  assert.deepEqual(joinParts(), []);
  assert.equal(partsText("plain"), "plain");
  assert.equal(partsText(null), "");
});
