// The upload card's scene (chrome.mjs scene-upload.js; docs/agent-sidebar.md,
// "Attachments a Work script uploads"): Work tasks whose script asked to
// upload the user's attachments, for shots.mjs's Work shots. Needs no agent
// and no page: the cards are AgentService's, as zenius's attachment upload
// asks them (AgentService.askUpload), and nothing they'd upload goes
// anywhere.
//
//   - "Visa form": the user's question with a photo and a PDF, a permission
//     card still open (the agent's tool permission, for the look beside
//     it), and an open card for one file. This task is the one shown.
//   - "Job application": an open card for two files into a frame of
//     another site (the frame line), after the steps of the script that
//     asked (its ask line under it) and of the agent's wait for the answer.
//     It has a zenius task of its own. zenius's strip's tooltip says it
//     needs your OK to upload; zenius's tasks panel shows that task's own
//     row ("Agent needs you"), as for any wait of a task with a zenius
//     task, and "Needs your OK to upload in the agent sidebar" only for a
//     chat with no zenius task. Its card is its Needs you, the directory's
//     line for it.
//   - "Upload results": each settled line: Uploaded, Don't upload, the
//     user's Stop, the task's end, the page's change, and a failure; and a
//     script's step with the ask lines of an input and of a file chooser.
//
// `arg.state`, when given, shows one task: "open" (Visa form), "frame"
// (Job application) or "settled" (Upload results).
const g = win.ucAgentSidebar;
const A = g.AgentService;
const picture = (w, h, from, to) => {
  const c = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d");
  const grad = x.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, from);
  grad.addColorStop(1, to);
  x.fillStyle = grad;
  x.fillRect(0, 0, w, h);
  x.fillStyle = "rgba(255,255,255,0.85)";
  x.beginPath();
  x.arc(w / 2, h * 0.42, h * 0.2, 0, Math.PI * 2);
  x.fill();
  x.fillRect(w * 0.22, h * 0.7, w * 0.56, h * 0.3);
  return c.toDataURL("image/png");
};
const photo = { name: "passport-photo.jpg", kind: "image", info: "1200×1600", thumb: picture(96, 96, "#6d8fd6", "#2b3f73"), size: 412345 };
const scan = { name: "passport-scan.pdf", kind: "pdf", info: "2 pages", thumb: null, size: 1.8 * 1024 * 1024 };
const cv = { name: "Curriculum vitae (2026).pdf", kind: "pdf", info: "3 pages", thumb: null, size: 245 * 1024 };
const letter = { name: "cover letter.txt", kind: "text", info: "4 KB", thumb: null, size: 4100 };
const task = (title, question, files = []) => {
  const c = A.createTask({ source: "new", harness: "mock" });
  c.push({ role: "user", text: question, selection: "", files, attachments: [], page: null, source: null, attached: null, after: null });
  A.addTask(c, question);
  c.title = title;
  return c;
};
const ask = (c, files, host, frameOf = null) =>
  A.askUpload(c, { files, host, frameOf, perform: async () => {}, onSettle: () => false });

const visa = task("Visa form", "Fill in the visa form on visa.example with my details, and upload my passport photo.", [photo, scan]);
visa.push({ role: "assistant", text: "I filled in your details. The form asks for a passport photo next.", state: "done" });
visa.push({
  role: "permission",
  rpcId: -1,
  conn: { respond() {} },
  title: "Run zenius's script tool on visa.example",
  options: [
    { id: "allow", name: "Allow", kind: "allow_once" },
    { id: "reject", name: "Reject", kind: "reject_once" },
  ],
  answer: null,
});
ask(visa, [photo], "visa.example");

// A step as the chat draws a tool call's: its line, its mark, and a
// script's own lines under it.
const step = (c, text, zen, status, more = {}) => c.push({ role: "tool", status, zen, step: text, ...more });

const job = task("Job application", "Apply to the design role at careers.example with my CV and cover letter.", [cv, letter]);
job.push({ role: "assistant", text: "The application form is open. It takes your CV and a cover letter.", state: "done" });
// The script ended before the user answered (ZEN_UPLOAD_PENDING); the
// agent's wait came back with the card still open.
step(job, 'Run a script: "Attach the CV and the cover letter"', "script", "failed", {
  lines: [{ id: 1, text: 'Ask to upload 2 attached files to "Documents"', outcome: "ok" }],
  moreLines: 0,
});
step(job, "Wait for the user's answer to the upload", "wait", "completed", { args: { upload: true } });
const jobTask = await A.zenius().spaces.create({ name: "Job application", source: { sidebar: job.uid } });
A.linkZen(job, jobTask);
ask(job, [cv, letter], "upload.jobboard.example", "careers.example");

const done = task("Upload results", "Upload my documents where each form asks for them.", [photo, cv]);
step(done, 'Run a script: "Upload the photo and the CV"', "script", "completed", {
  lines: [
    { id: 1, text: 'Ask to upload 1 attached file to "Passport photo"', outcome: "ok" },
    { id: 2, text: "Ask to upload 1 attached file", outcome: "ok" },
  ],
  moreLines: 0,
});
const settle = async (files, host, how) => {
  const failing = how === "failed";
  const m = A.askUpload(done, {
    files,
    host,
    perform: async () => {
      if (failing) {
        throw new Error("the page's file input was disabled");
      }
    },
    onSettle: () => false,
  });
  if (how === "upload" || failing) {
    await A.answerUpload(done, m, true);
  } else if (how === "skip") {
    await A.answerUpload(done, m, false);
  } else {
    A.settleUpload(done, m, how);
  }
};
await settle([photo], "visa.example", "upload");
await settle([cv], "careers.example", "skip");
await settle([photo], "photos.example", "stopped");
await settle([cv, photo], "forms.example", "ended");
await settle([photo], "visa.example", "page_changed");
await settle([cv], "careers.example", "failed");

await S.openPanel();
g.setMode("work");
const which = typeof arg === "undefined" ? undefined : arg?.state;
const shown = { open: visa, frame: job, settled: done }[which ?? "open"] ?? visa;
g.showTask(shown);
await S.until(() => win.ucAgentSidebar.currentTask === shown);
return { shown: shown.title, tasks: [visa.uid, job.uid, done.uid], spaces: [jobTask.id] };
