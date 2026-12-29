# The agent sidebar

zenius's in-browser agent: its agent sidebar (Claude Code, Codex or Gemini
over ACP, in Zen's sidebar, ⌘⇧A), with two modes. This page is the contract
tests go by: the names below stay stable, and a change to one changes its
tests in the same commit.

- **Chat**: one conversation per tab, about its page (the sidebar as it was).
  - A PDF in Firefox's viewer goes once per chat. An agent that reads PDF
    files (`PDF_READERS`) gets the file itself, so it sees figures and
    scanned pages too, when the PDF has at most 30 pages and 16 MB
    (`PDF_FILE`); the child reads it from pdf.js once pdf.js has it whole.
    Claude Code gets it in the prompt. For Gemini, zenius writes it into the
    chat's own folder (`geminiPdf`), and the PDF's text, which goes too,
    names the file for agy's `read_file`, which shows the model its pages as
    images. (agy's prompts carry a PDF since 1.5.27; zenius doesn't use that
    yet.) A larger PDF goes as its
    text, and so does every PDF to Codex, whose prompts can't carry a PDF
    file yet: a note in the chat then says what the agent can't see,
    Codex's citing openai/codex#1797 as a link (`pdfTextNote`, the note's
    `link`) and naming the agents here that read PDF files (`pdfReaders`).
    A PDF with no text (a scan) says so to the agent. The URLs in a PDF's
    text still join Chat's fetch list when the file goes.
  - A question takes the page's text as the user sees it (the child's
    GetPageText), with the text of each large frame on it in the frame's
    place (`#frameToRead`): an `<iframe>` or `<frame>` the user can see,
    about half the window's width and half its height or more (45%), as a
    document viewer's sandboxed frame is. Ads and players are smaller, and
    a frame the page hides stays out. A PDF in such a frame goes as its
    pages' text, as a PDF tab's does but without its file (a scan's,
    nothing). The parent reads them (`AgentSidebarParent`'s
    `readPage`): only frames of the page it reads, and the frames in them,
    three deep and eight in all, within 2 s of the page's own read and
    within its bound. A frame that doesn't answer in time goes without its
    text, and the frames' links join the page's.
  - When none of the page's text comes (a page drawn as pictures or on a
    canvas, a read that failed or took too long), the question goes with
    the page's title and address alone, once a session (`addressBlock`),
    and the chat says "No text could be read on this page, so only its
    title and address went with the question.", or for a slow page "The
    page took too long to read, so only its title and address went with
    the question.". The page's text goes as its first once a read brings
    it. Chat's instructions say what an address alone means, and that no
    setting attaches the page.
- **Work**: a chat bound to a task instead of a tab, so it stays while the
  user switches tabs. The address bar's '>' row and '+ New task' start one.
  The agent works in a zenius task of its own, in the Agents space; the chat
  follows that task's name, tabs and hand-offs. It links to a task only by
  the id of the one its own zenius open started: a task zenius created
  while that call ran, with the name open's result gives it. A name in a
  shell command or its output, the name the agent asked for, or any task
  from before the call never links it. On resume the id goes to the agent's
  zenius server (`ZENIUS_TASK_SPACE`), which works on in that task. Codex's
  server gets it from `CODEX_CONFIG`, so each Codex Work chat has a codex-acp
  process of its own, and one from before the chat's task is replaced
  before the chat's next session.
  - A task's name, in the header, the directory and its search, the panel's
    notes and the file names of what the user saves from it: the user's own
    (Rename, below); else the one its first round settled
    (`AgentService.settleName`): the name the agent gave its first zenius
    task; else the agent's own title for its session; else its first
    question cut short (`shortName`). A task another program drives has the
    name its program gave. Round one settles the name as its first zenius
    task starts; else at the end of a turn, once the agent has given a
    title, or at the title itself where it comes after that; else as the
    user's second message goes out. After that only a Rename changes it: no
    later zenius task, title or compaction does, nor an edit of the first
    question. The name is saved with the task or the chat (`settledName`),
    and one 0.3.0 or an older release saved keeps the name it showed there.
    Why: a chat took the name of each zenius task its agent started, so it
    changed with nearly every question. A Chat's name settles by the same
    rule, on its title or its question.
  - A finish ends a round, not the task: the user has one task from its
    first question until New task. A later round's open may start another
    zenius task, once a finish left no tab. zenius shows that one by the
    chat's name too, their Rename or the settled one, in its strip, Watch,
    its cards and the tabs' tags, and the phone has it (`nameZen`, the
    core's `setDisplayName`). It only shows: the zenius task keeps the name
    its agent gave it (Rename, below), and its own start, tabs and end.
  - Where a title comes from: the agents
    title their sessions themselves, in the language of the first question,
    and say so over ACP (`session_info_update`): Claude Code's title comes a
    few seconds into the first turn, agy 1.6's a second or two into a turn,
    and Codex's once the first turn has ended. agy's session list
    (`session/list`) has its titles too, and the sidebar reads it as each of
    agy's turns ends, for one it didn't hear. The title is saved with the
    task or the chat (`sessionTitle`), and a chat that starts over drops it.
    It is only a name: it never links a chat to a zenius task nor renames
    one. The agent makes it from the question's text, which can hold the
    user's selection or an earlier chat, so a page's words can reach it as
    they can reach an answer; it shows on one line, at most 80 characters. A
    title that is only a question the user asked, whole or cut with an
    ellipsis, as Claude Code's is when it can't make one, names nothing
    (`questionAgain`). Nor does one that is a part of the prompt, as Claude
    Code's is then when the prompt began with something else: the page's
    address (whose query may hold a token) or an attached file's link
    (`sessionTitleOf`), even one a tasks or chats file kept. A title's
    fork marks don't count: Claude Code titles a session it forks, as an
    edit does (Editing a message, below), as its source with " (fork)"
    added, which newer builds number ("(fork 2)"), so a chat keeps its name
    through an edit, and a title a file kept with the marks comes back
    without them (`FORK_MARKS`). A question cut
    short is its first line's first sentence, at most 28 columns wide (a CJK or
    other wide character takes two), cut at a clause's end (a CJK clause
    mark, or a comma, semicolon or colon before a space), else at a word's,
    with "…" (`shortName`); a task keeps its first question as asked, line
    breaks and all, its first 400 characters, with it in the tasks file
    (`question`). The name's tooltip has the first question, its first 200
    characters on one line, after the name when the name is another
    (`taskTip`), and the directory's search reads it too. An
    external agent names its zenius task itself: open's `task` asks for two
    to four words in the user's language, and the skill's `taskSpace`
    example names one so. An agent reads these words as its session starts,
    or as it runs `zenius skill`: one that read them before an update names
    its tasks as the older words asked.
  - The header's ⋯ menu is short, so it reads at a glance: New,
    Rename, Archive, and Close with its key, ⌘⇧A, each with a tooltip that
    says what it does. New is the mode's: a new chat for this tab in Chat,
    a new task in Work. Rename and Archive are Work's. Close stays: the
    sidebar hides the browser's own header, and its close button with it.
  - The user can rename a task: the header's
    ⋯ menu has Rename, and a double-click on the task's name does the
    same. The name turns into a field in place. Enter, or a click outside,
    keeps what it says, and an empty one gives the task its own name back
    (`ownTaskName`), the one round one settled, which the field shows as its
    placeholder; a name left as it was renames nothing, so round one can
    still settle it.
    Esc leaves the name as it was. The user's name (`userTitle`, saved with
    the task) shows in Zen only, as typed: in the header, the directory and
    its search, for each of the task's zenius tasks in zenius's strip,
    Watch, cards and the tabs' tags, and on the user's phone. Nothing later
    changes it: not the first question, nor the agent's title for its
    session, nor the agent's name for a zenius task
    (`AgentService.renameTask`, `nameZen`). A zenius task keeps the name its
    agent gave it, and nothing is looked up by a name that only shows, so
    another task or Space may have the same: a script resumes a task by its
    id or by the agent's name for it (`taskSpace`), not by the Rename. 0.3.0
    and older gave the Rename to the zenius task itself. One still live then
    keeps it, until the user renames the task again or empties the name:
    then it gets its agent's name back, with a number while another live task
    has that name (`returnZenName`). A task
    another program drives keeps its program's name, with no Rename: a
    script finds its task by that name (`taskSpace(name)`), and zenius
    shows it.
  - The ⋯ menu's Archive (in place of Remove task) moves the task out of the
    list to Archived, the directory's last group, and the panel to the
    newest task, else a new one. Its tooltip says what else happens. A turn
    that's running stops, as with Stop, and the session is parked for a
    later question. The task's zenius tasks, which nothing drives now, end
    as the strip's Stop ends one, and their tabs stay open, the user's: the
    one the chat follows, and any its agent started that the chat hasn't
    linked yet, by their `source.sidebar`, such as the first open's while
    its page still loads, or one zenius creates after the click from a call
    the Stop cut (`liveZenTasks`, ended again at the turn's end and on
    zenius's `spaceCreated`). That late pass ends only the tasks whose
    `source.sidebar` names the chat: the one it follows ended at the click,
    so if it runs again, a program claimed it on the user's yes, with a
    source of its own. Opened from Archived, a task reads as it was, without
    a box or an open question editor: `#archived-bar` says since when, with
    Unarchive, which brings it back to the list, as the menu's Unarchive
    does. A new turn would bring it back too: nothing runs in Archived, and
    an archived task never counts as needing the user, so past MAX_TASKS
    (100) it goes as if finished, whatever state it was left in
    (`AgentService.archiveTask`, `unarchiveTask`, `archivedAt`, saved with
    the task). A task another
    program drives can be archived only once it ended. It stays in Archived
    while zenius's feed keeps it as it ended, a day, past a restart
    (`archivedSpaces`, `archivedAtOf`); one that another program claims
    again, with the user's OK, or a new task zenius gives its id, is listed
    as any other, running or ended.
  - `AgentService.removeTask`, the menu's Remove task until Archive, stays
    for programs and tests: it forgets the task and ends its zenius tasks,
    linked or not, as Archive does, and they stay out of the directory for
    a day, as they ended (`wasRemoved`).
- **Directory**: the tasks, over the page beside the sidebar, in three
  groups. Needs you: a permission, a hand-off or a wait for the user, the
  user's own Take over ("You have control"), a Take over zenius couldn't
  begin ("Can't take over this page", from zenius's taskBadge), a question
  the answer ends with, an error, or Zen quitting mid-task. A question
  right before the answer's closing list of choices counts too, whatever up
  to three lines follow the list, and so does a last sentence that waits on
  the user, with or without a question mark: the agent's next step
  once the user picks ("Once you
  pick, I'll …", "I'll book it once you pick"), or "Let me know which …",
  in Chinese too ("你选好后我再…", "请告诉我…哪…"). The sign-offs that end
  many finished tasks don't count ("Let me know what you think", "… how it
  goes", "… if you need anything else"), but a question followed only by a
  bare closing does ("Which works for you? Let me know.", on its line or
  the next). The rule leans to Needs you: a
  missed one leaves a task waiting unseen, and a false one costs the user a
  glance. A list with no question right before it reads as a result.
  Working: a prompt runs. Done: finished, or stopped by the user. Then
  External agents, the tasks another agent or a script drives (a terminal's
  Claude Code, say; `external.sys.mjs`), apart from the tasks the user
  started in the sidebar: the running ones first, then the ended, newest
  first. One that needs the user is in Needs you instead, and a pinned one
  in Pinned. Then Archived, the tasks the user archived, last archived
  first. External agents and Archived are folded: collapsed each time the
  directory opens, with a count, and open on their own when the panel
  shows one of their tasks, as the directory opens or as the task moves
  there. A search shows their matches too.
- **Pinned, and each row's menu**, so a right-click on any task offers at
  least Pin and Rename: a right-click on a row, or
  the context-menu key or Shift+F10 on the row the arrow keys are on,
  opens its menu, a XUL menu under that row for the keys: Pin or Unpin,
  Rename, then Archive or Unarchive, in the ⋯ menu's words and tooltips
  (`taskmenu.sys.mjs`, which
  the ⋯ menu shares). Pin puts the task in Pinned, the first group, the
  last pinned first; a pinned task keeps its state, so one that needs the
  user keeps the Needs you tint. At most 20 are pinned (`PIN_CAP`): then
  Pin shows disabled, its tooltip saying to unpin one first. A pinned task
  never goes past MAX_TASKS, which counts only the unpinned. Archive
  unpins, and Unarchive doesn't pin again; an archived task has no Pin.
  Rename makes the row's name a field, as the header's Rename does: Enter
  or a click outside keeps it, Esc leaves it, an empty one gives the task
  its own title back, and an IME composition's keys only compose; the list
  waits while it's out (`AgentService.renameTask`). A name left as it was
  renames nothing. A task another program drives has Pin, Rename and, once
  it ended, Archive. Its Rename names it in the sidebar only, and its zenius
  task keeps its program's name, which a script finds it by and zenius's
  strip and tags show; a search finds either. An empty name, or the
  program's own, shows the program's names again, its later ones too. Its
  pin and name are kept by its id and start, so they hold while
  zenius's feed keeps the task, through a restart, and a new task given its
  id later takes neither (`pins.sys.mjs`, `AgentService.pinTask`,
  `unpinTask`, `labelTask`, `marks`).
  - The user's phone has a Work task's Pin or Unpin, Rename, and Archive or
    Unarchive too (zenius's hub socket, `hub.pin`, `hub.rename` and
    `hub.archive`: PROTOCOL "Hub"), a remote task's included, through the
    same calls and so with the same rules: no Pin past `PIN_CAP` or for an
    archived task, and a name left as the task shows it renames nothing.
    Nothing else on the screen changes: a panel that shows the task shows
    it archived, where the menu's Archive moves its own window's panel on
    (`leaveTask`). Why: the user isn't at that window.
- **The agent's own ask**: Work's agent asks with its own tool, Claude
  Code's AskUserQuestion or Codex's request_user_input, which its adapter
  turns into ACP's `elicitation/create`, as agy does its `ask_question`,
  which Gemini has in Chat too. The sidebar declares
  form elicitation in `initialize`, never url mode, so no agent can have it
  open a link. An ask holds the turn as a message of role `ask` (the
  agent's tool step gives way to it) and the task needs the user, with its
  first question's words; `AgentService.answerAsk` sends the picks and
  words back in the request's own shape, Skip declines, and Stop, the
  turn's end, a closed chat or the agent's own `$/cancel_request` settle it
  as not answered. A secret's words reach the agent but stay out of the
  message and the saved tasks, and the card shows "••••". An ask for a
  password or a code (`isCredentialAsk`: a secret, a field labelled just
  "Code", or such words in its title, a question or a field's label, in
  English or Chinese, a one-time code among them as agents ask for one: by
  its digits, from an email, a text or an authenticator app, a sign-in or
  confirmation code, MFA; a bare "code", as in a code style or a zip code,
  doesn't count) masks every field of words, keeps all of its
  answer out the same way, and the card says in a fixed line that passwords
  and codes go into the site through Take over. A masked field comes right
  under its question, with the question's options after it as a row of
  quiet pills, each one's description its tooltip:
  Claude Code's AskUserQuestion brings 2 to 4 options even for a code, and
  Work's rule offers options only for real choices. An MCP server's
  own form shows the same way, as that server's. zenius's server sends
  none, so only a script in its process could send one, under zenius's
  name and reading the answer: a form from it is declined unseen, and so
  is a form of any shape that comes in one of zenius's tool calls, whose
  step stays. In Work, a form that comes with no tool call id counts as
  zenius's, the session's only server, whatever its `_meta` or message
  say: only the adapter sets that id, for the agent's own ask, and both
  adapters pass a server's form on without one (codex-acp with the
  `_meta` Codex hands it, which may be the server's own). From agy, only
  a form with the fields of its own `ask_question`, in a call of it that
  the chat shows, is Gemini's ask: any other is declined unseen, in Chat
  and in Work, also one that looks like Claude Code's or Codex's ask. This
  rests on the pinned shapes, the adapters' and agy's, checked again at
  each update. Url mode, a field the card can't show, and an ask outside
  a turn are declined unseen too. Codex 0.169.0 offers request_user_input
  in its Default mode only with its feature
  `default_mode_request_user_input`, which Work's process turns on. The
  text rule above stays as the fallback.
  - The user's phone can answer an open ask too, or Skip it (zenius's hub
    socket, `hub.answer`: PROTOCOL "Hub"), by the card's rules (a pick or
    words for every question, one pick unless it's a several-pick, words
    only where the card has a field) and through `answerAsk`, so the agent
    and the card get it as from the card. Never an ask for a password or a
    code (`isCredentialAsk`), Skip included: that one waits for the
    computer, where the card says where passwords and codes go.
- **zenius's strip agrees**: the sidebar tells zenius each task's word
  (`ZeniusUI.noteSidebarTask`): working while its turn runs, and needing
  the user for the reasons only the sidebar knows (a permission, a
  question, an error, Zen quitting mid-task). zenius knows hand-offs and
  Take over itself. zenius's way to a task (its tasks panel's Open and tab
  names, a notification's click, the strip's click while it names one
  waiting task) opens the sidebar on the Work chat that drives the task,
  or, for a task another agent drives, on that task's read-only view, with
  its hand-off card while it waits (`openChatOfSpace`). It never leaves the
  chat the sidebar showed before, where a reply would reach another agent.
  A chat that needs the user before any
  zenius task says so goes to zenius with why it waits
  (`AgentService.noteWaiting`): the strip names it when it waits alone, and
  the tasks panel has a row for it with Open. It goes again whenever why it
  waits changes, as when the user answers one of two cards and the chat
  waits on the other.
- **Queue and steer**: while the agent works, Enter queues a message
  (`AgentService.enqueue`), which goes out when the turn ends, in order, in
  the same session; a queued Chat question reads its tab's page as it is
  then. Cmd+Enter or Steer (`steer`) sends one into the running turn at
  once: it shows in the chat where it was sent (`steered: true`), the answer
  it cut closes, and the agent's next message starts a new one. The cut
  answer's words still on their way when the steer went (its `messageId`,
  which both adapters stamp on each chunk) go on in its bubble, above the
  steer, where they can't read as the answer to it (`conv.cutReply`). Both
  adapters take `_session/steering` (claude-agent-acp 0.107.0, codex-acp
  2.6.0), with `idleBehavior: "promptRequired"`, so a steer
  that meets the turn's end goes as the next question. For an agent that
  doesn't steer, the turn stops for it (session/cancel, with no
  "Stopped."), and it goes next. A steer during a permission declines it
  first (its reject option; the card reads as replied). After the user's
  Stop, or a turn that failed, nothing that waits goes out: the queue goes
  back into the box (`conv.draft`, `{type: "draft"}`), in order, before
  what it holds, with its files; the box's selection stays, else the
  first queued one's, and others become "> " quotes. A send that still
  waits for its files to be read then is off, whichever chat the panel
  shows meanwhile and whatever other chat's send waits too (each chat counts
  these comebacks, `conv.backToBox`): the box waits for the user's next
  Enter, which sends it all once the files are read, also when pressed
  before. The panel hears `{type: "queue"}` on each change of
  `conv.queue`, its queued rows; a steer on its way waits in `conv.steers`,
  and one that never reached the agent leaves the chat when it goes back
  into the box.
- **A queued row's buttons**: Steer sends its message into the running
  turn now, Edit takes it back into the box, and ✕ drops it, with the bytes
  its files kept.
  - Edit is the pencil a sent message's Edit is. It puts back that message
    alone, the way Stop puts back the whole queue
    (`AgentService.queueToDraft(conv, only)`): with its files, bytes and
    all, and its selection, before what the box holds. The box gets the
    focus, with the caret at the message's end, and a chat at its end stays
    there as the box grows.
  - The other messages stay queued, in order. The one taken back goes
    nowhere until the user sends it again, also when the turn ends
    meanwhile, and then it goes like any message: to the queue's end while
    the agent works, at once when it's idle.
  - On a message that has just gone out, Edit does nothing.
  - A double click on any of the three buttons counts as one press: the rest
    of it does nothing, wherever it lands. The row is gone by then, so it
    would land on another row's button, or after Edit on the ✕ of a file that
    just came back, on the box's words, which it would select, or on the
    chat, which would take the focus off the box. The ✕ of the box's
    selection and of a file are the same (panel.js's `onePress`): the box
    shrinks, and a queued row comes down under the pointer. A press over a
    second after the last one works again, whatever its count.
  - An Enter that pressed Edit and is still held down sends nothing: the box
    takes one Enter a press.
  - A row is one line, until its text would get under 4em: then the
    buttons take a second line, under the text, as in Zen's narrowest
    sidebars.
  - To a screen reader, each button is described by its row's message.
- **Sending follows the answer**: a message
  the user sends takes the chat to its end, even from an earlier answer
  they scrolled up to read, since they want the answer: Enter, Send,
  Cmd+Enter and Steer, a queued one (the list doesn't change, so at once,
  with the queue's row in), a queued row's Steer, an answer to the agent's
  ask, and an edited question. The view then follows the answer as from
  the end, through what moves the end meanwhile (the queue's row, a box
  the next message grows), until the user scrolls up: from there it stays
  where they put it, as before (panel.js's `followUp`, `following`). The
  move is instant. A wheel or trackpad scroll up counts at once, however
  small (`scrolledUp`): a trackpad's slow scroll moves less than 40 px
  between two drawings, so by position alone each drawing would take the
  view back to the end. A task another agent drives keeps such a scroll
  the same way at its next step. Scrolling back near the end, a send, or
  another chat shown lets the view keep to the end again.
- **Editing a message**: Edit on any of the user's messages, a steer's too,
  asks again from there. The message and everything after it leave the
  chat. The agent's session goes back with `session/fork` to a point before
  it (`AgentService.editPlan`), in a new process for a Work chat, and the
  old session is closed.
  - The fork copies the session up to the whole API message its point
    names. claude-agent-acp keys that message by the id its text chunks
    carry, and its thinking chunks too, but never a tool call.
  - So a point is an answer, or with Claude Code a thought (saved with its
    `messageId`), of a session the chat's descends from, in a turn that
    ended. Until the user's next message, nothing may follow it but
    thoughts, notes and steps that never finished: cut short (by a Stop,
    a message or the session's end) or moved to the background.
  - Why: a finished step's result would be lost. A step in the point's own
    API message would come back as cut short by the session's end, so the
    agent might do it again.
  - The newest point keeps everything the agent did before the edited
    message when nothing else lies between them: a question after an
    ended turn, or a steer that cut the step it came during.
  - Otherwise, as for a steer sent after the agent's own steps (issue #3),
    the edit box says under the box what the agent forgets: "Sending this
    edit takes the agent back before the last 3 steps and 2 messages above,
    and it forgets them. The pages stay as they are. To keep them, send a
    new message instead." The edit goes back to the newest point, or, with
    none, starts a new session. A note where the edit goes says the same,
    since those steps and messages stay on screen.
  - The user's phone can edit a question too (zenius's hub socket:
    `hub.editLoss` gives the edit box's line, word for word, and `hub.edit`
    sends the edit: PROTOCOL "Hub"), never while a turn runs or in an
    archived task, as the panel's Edit. It keeps the question's passage,
    files and carried chat as the panel's does, and a Chat's goes with the
    page its tab shows then. Unlike the panel's, it stays marked as from
    the phone, so the panel says "from your phone" over it and a Work turn
    hears the phone's rules, and it gives back a task that had ended as the
    user's Enter does.
- **What AgentService keeps holds no panel**, or the panel would leak. An
  object a panel made keeps that panel's whole window, about
  0.9 MB, for as long as anything holds it. So AgentService keeps its own
  copies of what a panel hands it: a question's files and an ask's answers
  (`own`), and the box's draft with its files (`setDraft`). A file the user
  attaches is AgentService's from the start (`newDraftFile`), and the
  panel's read fills it in (`fileRead`, `fileFailed`). A send waits on
  AgentService's word that each read ended (`fileSettled`). A panel that
  closes fails the reads it hasn't finished, so a send from the next panel
  doesn't wait on a dead read: the file says it wasn't read and stays out.
  When a read ends, every sidebar showing that draft draws its files again
  (`{type: "files"}`), another window's on the same task too. Only the
  files are drawn again, so the box there keeps what's typed and its caret.
- **Thinking**: from the moment a question goes out until the agent's
  first words, a step the user sees, or a question for the user, the chat
  shows a row "Thinking for 12 s, <what it's on>". So does every later
  stretch of thinking that has words: Claude Code thinks between parts of
  its answer, and both agents think after their steps.
  - The part after the comma is the latest title of Codex's reasoning summary
    (`agent_thought_chunk`). For Claude Code's prose summaries, it's the
    first sentence of their latest paragraph that has a whole one.
  - It wraps to two lines at most, the seconds right after "Thinking", and
    the row's tooltip has all of it.
  - Claude Code's thinking has words only with
    `CLAUDE_CODE_THINKING_DISPLAY=summarized`. The sidebar sets it in its
    own Claude Code process's env (`claudeEnvironment`).
  - Once a stretch ends, its row turns into "Thought for 23 s", which opens
    to what the agent thought. A stretch with no words, or one under a
    second, leaves nothing behind (AgentService's
    `startThought`/`endThought`, a message of role `thought`, saved with its
    words and time). A hidden step (ToolSearch) doesn't end it.
  - After a step, the row is a line of the steps' box, and the steps after
    it go on in the same box.
  - **Why:** Codex at xhigh thought for 23 s before its first word, with
    only the box's "Thinking…" on screen, and then its first sentences came
    in one piece, which looked like a stall.
- **Copy and save**: a turn's answer gets one copy and save row, on its
  last part, once the turn has ended.
  - It copies or saves the Markdown of all the turn's parts, joined by a
    blank line, without thoughts, steps, asks or notes. Save names the file
    after the answer's first heading.
  - A steer starts a turn of its own.
  - Each code block keeps its own buttons.
- **Continue in Work**: Chat hands its thread to a Work task, whose agent
  acts where Chat's only reads. Two ways in, both Chat's, and both act only
  on the user's own click (`event.isTrusted`), as Open chat and Open task
  do:
  - Each answer's row has a ⋯ (`.actions .more`) with Retry and Branch into
    Work (`#answer-menu`). Retry asks that answer's question again, as Edit
    with the same words does: the answer and everything after it go, and
    it waits while the agent works. It's Chat's alone, since in Work a
    retry could repeat what the agent did, such as a booking. Branch into
    Work hands the chat, up to the end of that answer's turn, to a new task.
  - When the user asks for something only Work can do, such as clicking,
    filling in a form, buying, booking, signing in or sending, Chat's agent
    calls zenius's `offer_work`, a tool with no arguments that changes
    nothing else (docs/mcp.md), and the panel offers Continue in Work over
    the box (`#offer`, `AgentService.offerWork`), in a window that can open
    Work: not the self-check window. Its step doesn't show. The offer never
    holds the answer back, which goes on as usual. It stays until the user
    takes it (here, or by Branch into Work on the answer it came with: a
    turn starts one task either way), dismisses it (✕) or asks on, with a
    question or a steer, and Enter never takes it. Branch into Work on an
    earlier answer leaves it up. Why: ChatGPT's offer drew complaints
    (openai/codex #45743, #52717): it held Chat up, declining it led to
    false "can't do that in Chat" answers, and its card folded away before
    the user chose.
  - Either way the window's new task opens in Work, as '+ New task''s does,
    and its first question goes at once, as a typed one does
    (`AgentService.continueInWork`, the glue's `branchIntoWork`): the
    turn's question as it was, then `Continue in Work.` on a line of its
    own, which asks the agent to go on with that question in Work, the
    same line for both ways in. The question's bubble shows both lines, as
    the agent got them, and a name cut from the question (`shortName`)
    comes from its first line; Claude Code's title when it can't make one,
    both lines on one, names nothing, however short (`questionAgain`). It
    runs on the agent of the window's new task, with that agent's model and
    effort, as a question typed there would. The box is left empty and
    focused, for the next message. Why: with the question in the box,
    selected, for the user to send, Continue in Work was an edit of a
    message they had already sent.
  - Words, a passage or files the user put in the window's new task and
    hasn't sent stay there, unsent, where '+ New task' shows them: Continue
    in Work then starts a new task of its own, on that one's agent.
  - The task's first question carries the chat (`carriedChat`): its
    questions, with their pages, passages and files' names, and its answers,
    as the panel shows them, each cut to 20,000 characters and its passage
    to 10,000, the newest that fit in 40,000. It's taken as the chat is at
    the press: an answer still coming goes as far as it got, and Chat's
    turn goes on as usual. The agent hears it before the question, in a
    block of its own (`carriedRecord`, `<chat_before_task>`): the user's
    lines as theirs; the passages they selected and Chat's answers quoted,
    for reference, since a page wrote the passages and may have put words
    in the answers; and the page's address, to open in a tab of its own
    when the task needs it. An edit of that question carries the chat
    again; a later question doesn't, unless the first one's turn failed.
  - Over that question, a card says "From your chat about “<page>”", with
    the count, Show (its lines, a few each) and Open chat, which brings the
    chat back in its tab while it's kept (`glue.openChat`).
  - The chat ends with "Continued in Work: <task>" and Open task (a note
    with the task's uid, `CONTINUED_NOTE`, saved with the chat), at the
    turn's end if one is running. Once the task is removed, a click on Open
    task leaves the note without it, as the note shows after a restart. A
    private window's chat goes along too, with no Open chat, since it isn't
    kept; the task, as every task, is.
  - The offer can be taken from the user's phone too (zenius's hub socket,
    `hub.continue`: PROTOCOL "Hub"), for a chat a tab shows, never in a
    private window. The task starts in the window of the chat's tab, with
    the offer's question and the chat, as the press's does, and nothing on
    the screen changes (the glue's `continueFromPhone`): the panel doesn't
    open or change its mode, no window or tab comes forward, and the
    window's new task stays as it is, since Work may show it, so the task
    is a new one on that one's agent. A panel that shows the chat goes on
    showing it, with its note, and the directory lists the task as it does
    any new one. The task's first question says "from your phone", and its
    turn hears the phone's rules (`PHONE_NOTE`), as a Work message from the
    phone does. Why: the user may be at the computer, at something else,
    when they press it on the phone.
- **Steps**: each tool call is one line the user can read. A zenius MCP
  tool's line is the first line of its result ("Open example.com", "Click
  "Search""), from claude-agent-acp's content or codex-acp's
  `rawOutput.result`; until the result comes, the call's own arguments say it.
  A step the user's Stop cut short shows as stopped, not failed: one whose
  failure isn't the server's own words (claude-agent-acp's "The turn was
  cancelled before this tool call returned a result."), or that failed with
  no result at all (codex-acp's, when Codex gives an interrupted call none).
  The mock's held steps end on Stop as claude-agent-acp's do. Such a step
  stays stopped after the user's next message and after a restart: each
  step of the turn the Stop ended keeps it (`keepStop`, a tool message's
  `stopped`, saved with it), so a step that failed in an earlier turn
  stays failed, and one its harness never ended reads neither running nor
  waiting. A tasks file from 0.1.8 or earlier kept the Stop on the task
  alone; as it loads, its last turn's steps take it.
  - An image in a result, which `look_at_page` returns ("Look at the page",
    "Look at "Search"", "Look at part of the page", "Look at the whole
    page"), goes to the agent, not the chat. The step takes the result's
    text and nothing else (`resultText`), so no image shows in the chat, is
    saved with it or reaches the phone. Nor does the JSON that codex-acp
    puts in place of a result that's too large, cut in the middle.
  - Claude Code's own words for a call it ended or moved are never a step's
    text (`harnessWords`; Claude Code 2.1.332's texts, and
    claude-agent-acp's `nonExecutionKind` `interrupted` or `cancelled`). The
    step keeps the call's own text, with those words folded under it.
  - A call ended short of its result shows as stopped, whoever ended it:
    the user's message ("The tool call was interrupted before a result was
    received..."), a message delivered at the turn's end, or the end of the
    session that ran it.
  - A call Claude Code moved to the background ("MCP tool ... was moved to
    the background as task ...") goes on in the server. Its step shows as
    done, except a wait for the user, which shows as waiting while the task
    is the user's. Its result comes back later as the agent's own work
    (below), and its session stays in use meanwhile (Sessions, under State).
  - **A script** (zenius's `script` tool, where the server offers it) is
    one step: `Run a script: "<purpose>"`, the agent's words, quoted with
    their own quote marks turned into apostrophes, from the call's
    arguments until the result's first line says the same. The chat never
    shows or saves its code. The result's text after that line is the
    script's output, for the agent: only finish's indented lines are ever
    lines of a step.
    - **Its lines** are the runtime's steps of that script, as they happen.
      AgentService listens to the input layer's `onStep`. The script step that
      begins in the chat's task, or in a task whose `source.sidebar` is the
      chat's when the script starts one, is the chat's oldest running
      script call's (the server runs a session's calls in order), and each
      step `within` it is a line under the call. They're drawn as the
      directory's view draws a task's steps, each quoted name in its own
      isolate, without the time.
    - The newest 12 show, under one row, "N earlier steps", that opens to
      the rest. The chat keeps the first 10 and the last 40, with a row
      counting those between ("15 more steps"), and saves them with the
      step. A line still running once its script isn't reads stopped.
    - A hand-off's line reads as the hand_off step does, `Ask the user:
      "<message>"`, with the task's message once it went through. A call
      refused because the user has the task
      (ZEN_TASK_SPACE_USER_IN_CONTROL) shows as stopped, line and step,
      and the step folds the server's words on what the agent does next. A
      one-step call refused that way shows as stopped too.
    - A failure folds why, never the script's output ("Its output before
      that:").
    - **Its files** come at its end, from the result's second block, the
      server's own, which the script can't write: `Read ...`, `Listed
      ...`, `Wrote ...`, `Deleted ...`, `Uploaded ... to <origin>`, as
      records with no mark. A result in one block names none. The task a
      script started links the chat from that block's `Started the task
      "..."` line, as open's result does.
    - **The user's Stop** stops each running script of the chat in the
      runtime (the input layer's `stopScript`, with its step's id), whatever the
      agent's client does with the call.
- **The agent's own work**: updates that come while no turn of the
  sidebar's is open show in the chat as they come, as a turn's do. Claude
  Code sends them when a call it moved to the background ends: its
  notification starts a cycle of Claude Code's own, which claude-agent-acp
  streams with no prompt open. Meanwhile the chat counts as working
  (`conv.ownWork`: running steps, the directory, zenius's strip), until the
  `usage_update` claude-agent-acp sends with Claude Code's result ends the
  cycle. Without one, it ends after 2 minutes with no update and no call of
  it running, at most 11. The user's next message takes it over as its
  turn. Not while a session opens (a load replays its history as updates),
  nor after the user's Stop.
- **Pages reloaded at the task's end**: zenius loads afresh each page of an
  ending task that stays open with what the agent's code left hooked in it
  (`reloadHookedAfterTask`), which drops whatever the page hadn't saved.
  The core's `pagesReloaded` names them, and the chat whose task it was
  (`conv.zen`) adds a note: "Reloaded example.com/editor to undo the
  agent's changes. Anything the page hadn't saved is gone.", or for several,
  "Reloaded 3 pages to undo the agent's changes: <page>, <page> and 1
  other page. Anything they hadn't saved is gone." Each page shows as its
  host and path, never its query or fragment. Of several, the list names
  the web pages first, at most four past five pages, and counts the rest
  at its end; one page that isn't a web page is "a page". While the agent
  answers or works on its own, the note waits for that to end
  (`laterNote`), so the agent's last words stay in one bubble.
- **Live card, Watch and Take over**: at the end of a work chat, once its
  task has a tab, a picture of the page the agent is on (zenius's front tab
  of the task): one when the card appears (or the task moves to another
  tab), then one every 2 s while the agent works there. It is drawn only
  while the user can see it: never while it's scrolled out of the thread,
  in Chat, with the panel's document hidden, or with the sidebar closed
  (which unloads the panel). Each picture is painted in the page's own
  process (the AgentSidebarPicture actor: drawWindow, only the rows the
  card shows, at the card's scale) and comes back as raw pixels of exactly
  the size asked, which the panel copies in, so a page that is costly to
  paint can't stall the user's browser through the card, and nothing that
  process made goes through an image decoder in the parent. After a picture
  that took over 50 ms to come (timed by the panel, the whole ask), the
  next waits 40 times as long (at most 30 s); after one over 1 s, or one
  the page's process doesn't answer within 5 s, the card keeps it until it
  appears again. It paints only an agent's page of the chat's own zenius
  task while the agent has it, checked before the actor is made: never a
  user's tab, a tab the user opened in the task, another task's page, or
  the task's pages while the user holds them (a hand-off or Take over),
  when the card keeps its last picture. An iframe from another site is blank in the card. Watch is
  zenius's watch (`ZeniusUI.watch`, as its tasks panel's Open is): the
  window shows the task's Space and tab and keeps the panel on the task.
  zenius's strip reads "Watching <task> [⌃Tab]", or, where the strip can't
  be read (a collapsed sidebar, compact mode), a small chip in the shown
  page's top left corner (in a split, the selected pane's; below any toolbar
  Zen puts above the page) says the same, never over the page's top middle
  and cut past 280 px or 40 % of that page's width. Every click on it reaches
  the page under it. ⌃Tab returns to the Space and tab the user watched
  from: while watching, the card shows "⌃Tab back to your tabs" where Watch was,
  since ⌃Tab is the way back, and keeps Take over.
  ⌃Tab does that only while watching; elsewhere it stays Zen's. Picking a
  tab outside the task, or another Space, ends the watch where the user
  went. Take over is zenius's (as its tasks panel does it), then a watch:
  the agent waits until the user presses zenius's Resume agent.
  - **A send can be that press.** While the user holds the task by Take
    over and this window shows one of its pages, on a site the task had at
    the Take over (`ZeniusUI.sendHandBack`), a line over the box says
    "Sending gives <site> back to <agent>. Password, card and code fields
    there are cleared, so submit what you type first." It offers Keep
    control, which lasts for this hold (`AgentService.setKeepControl`).
  - The user's own Enter, Send or Steer on a message that goes now then
    runs Resume agent's path (`handBackBySend`). The message goes once that
    is done, with a note that tells the agent which page the user watches
    (`handBackNote`), and the chat says what was given back. While the
    agent's turn runs, Enter queues the message, so the line says that
    Steer gives the task back now and Enter gives nothing back. A press
    during a hand back waits for it, so the first message goes first, with
    the note.
  - Elsewhere the line says that only Resume agent on the page's card
    gives the task back. A queued message, the glue's `submit`, a remote
    task's send, an agent's hand-off and a permission hold give nothing
    back.
  - **A reply after the task's end** (since 0.1.9) gives it back too, with
    the pages it kept that the user hasn't touched since. The user's own
    Enter, Send or Steer in the composer marks the message (`USER_SEND`, a
    Symbol, so no RPC call's params can carry it), and the mark stays with
    it in the queue. As the marked message goes out, before the turn
    starts, the chat asks zenius (`resumeFinished`, ZeniusService's
    `resumeFinishedTask(space, { sidebar })`), which makes every check
    itself: this chat's task, ended in this Zen session, with kept tabs.
    A queued message asks once the turn before it has ended, and a steer
    that joins a running turn asks nothing. The agent's turn hears which
    pages came back, by their labels and addresses, and why the others
    didn't (closed, moved, navigated, clicked, typed), by their labels
    alone: their addresses now may be the user's own browsing. It hears
    what the change of control turned off or emptied there too
    (`resumeNote`), and the chat says so (`resumeChatNote`). When no page
    comes back, the task stays ended, and the agent's next open starts a
    new one. A click or key in a kept tab, as takeover counts them
    (`classifyInput`), reaches the core (`noteKeptInput`, through
    `finishedTaskOf(tab)`), so a page the user used stays theirs.
  - **The agent's hand-off** is a card in the ask card's look, before the
    live card (`#handoff`, `renderHandOff`, `AgentService.handOff`), while
    the task is the user's by the agent's hand_off. It shows:
    - what the task waits for, in zenius's strip's words ("Trip planner
      needs a sign-in", `waitLine`): the name goes in zenius's isolate,
      whose own bidi controls go first, so nothing in a name reorders the
      words around it;
    - the agent's whole message, as its words: the task's own
      (`stateText`, which a hand-off made in a script sets too), else the
      hand_off call's;
    - what Resume agent clears first, in zenius's tasks panel's words;
    - on a task another agent drives, zenius's line on what comes after
      Resume agent, as its pill ends (`ZeniusUI.afterResume`, the task
      row's `afterResume`): "If it doesn't go on after Resume agent, tell Claude
      Code in zenius-eval." (or "on laptop/t5x" for an hc terminal, "the
      agent" with no name), which holds either way, since an agent starts
      its wait in its next call. While a wait for control is attached
      (`zenius wait`, or MCP's `wait`): "The agent is waiting for Resume
      agent. If it doesn't go on, tell Claude Code in zenius-eval.", since
      a wait doesn't say that the agent's host wakes it when the wait ends
      (issue #5). It follows a wait as it comes and goes. A Work chat's
      card has none: its agent hears its Resume through the sidebar, in a
      turn of its own if its last had ended (below);
    - "This step shows a secret" (`#handoff-secret`), the user's own mark
      of the step as a secret one when the agent didn't mark it, as on
      zenius's pill (`ZeniusUI.secretToggle`; `AgentService.markSecret`
      calls `ZeniusUI.markSecretByUser`). Ticked, what Resume agent clears
      says "Resume agent clears the page the agent handed you, so save or
      copy what you need from it first. Until then, the agent can't take it
      back."
      When the agent marked the step, it shows ticked at full strength with
      a "set by the agent" chip, and a click changes nothing; the user's
      own is dimmed from the card's Resume agent on. Only a trusted click or Space
      reaches it. Without the core's `markSecretByUser` it's hidden;
    - Show tab (zenius's `goToTask`, the task's page) and Resume agent
      (zenius's own path, `ZeniusUI.handBackByUser`).

    Where zenius's lines on the card name its Resume agent (what it
    clears, what comes after it), the name is set like that button, in
    the accent, bold, so it doesn't read as more of the line's words
    (`labels.mjs`, with zenius's `labelParts`). The sidebar's other words
    that name a button do the same: Steer, and the page card's Resume
    agent in the panel's ink, in the line over the box; Take over in an
    ask for a password or a code; Send or Copy and open GitHub in the
    problem report card's lead. A name inside an isolate (a site's, an
    agent's, the agent's own words) stays text; the isolates in the line
    over the box come from zenius's `isolate()`, without bidi marks of
    their own, so none ends early. Where the accent colors text (these names, the accent
    buttons' labels, Open, an option's tick) it's a fixed blue, not the
    system's accent, at 4.5:1 or more on each background under it, hovered
    too, in Light and Dark (`--accent-text`): the system's own falls short
    there. So is the report card's filled Send, under white words
    (`--accent-fill`).

    A task another agent drives (a terminal's Claude Code, say) has the
    same card in its read-only view, from its zenius record alone: that
    agent's whole message goes in as text, as a Work chat's does. Whose
    the hold is comes from the record's `heldBy`, so a page's permission
    prompt and the user's own Take over show none: the view's stand-in
    keeps only the user's own hold, and that from the feed's next sync.

    It follows the task's state, not the agent's wait call, so it stays
    until Resume agent or the task's end, whatever becomes of that call: a
    harness may end it early for the user's message, or move it to the
    background. A page's permission prompt holds the task too, but shows
    no card: answering the prompt ends that hold.

    **Resume agent lets a Work chat's agent go on** (issue 11). An agent
    in a turn hears the press through its wait for the user, or at its
    next call. One whose turn had ended, its last wait over or never
    called, heard nothing until the user wrote. Now the press, on the
    card, zenius's pill or its tasks panel, gives it a turn
    (`AgentService.goOnAfterResume`, when zenius's `spaceChanged` says the
    user gave back the agent's hand-off). Its prompt is zenius's note
    (`resumedNote`): the user pressed Resume agent, the task is the
    agent's again, and what the hand back changed, in the words of a
    send's note. It goes as a user message the chat doesn't show
    (`hidden`, which the tasks file keeps, and which a new session's
    thread gives as zenius's note, not the user's words), and the chat
    shows "You gave the task back to <agent>.", as a send that gives a
    task back does. No such turn after the user's Stop, an error or Zen's
    quit, while a message of the user's is queued, while the agent works
    on its own or Claude Code may still run a call it moved, or in a
    remote task that ended.

  While zenius reports a Take over refused ("Can't take over this page"),
  the card hides Take over: zenius's card on the page holds the choices,
  with Try again only where it can work. A task's tab in the directory
  starts a watch on that tab.
  - **Attachments a Work script uploads** (issue #13). The files the user
    attaches to a Work task's questions, in the panel or from the phone,
    reach the agent as content, an image to see or a PDF's or text file's
    text, each named by its name in the task (`attachmentBlocks`: "File:
    <name>" goes before an image too). The agent never reads the files
    themselves, and they're never in the working folder or a script's
    folders. A script uploads one by that name
    (`page.setInputFiles(selector, { attachment })`, or a chooser's
    `setFiles`), and only after the user's click on the card below
    (PROTOCOL "Attachments a Work task uploads").
    - **The bytes** (`attached.sys.mjs`): AgentService keeps each file's
      original bytes, at most 50 MB (the panel takes no larger file), in
      `<profile>/zenius-attachments`, a 0700 folder with each file 0600
      under a random name, for that task alone: the draft's files as the
      panel reads them (`keepDraftFile`), and the phone's images as they
      came (`keepPhoneImage`). Each gets a name unique in the task
      (`uploadNames`, "photo (2).jpg"). They go when the user takes the
      file off the draft, discards the draft or a queued message (its ✕; its
      Edit keeps them), and at the task's end (zenius's `spaceChanged` to
      the user's), its archive, its removal, a reset, and Zen's quit; a
      start removes what a crash left (`sweepKept`). A Chat's files, and the
      names Continue in Work carries, are never kept.
    - **The card** (`.msg.upload`; `uploadcard.sys.mjs` holds every word
      it says): in the task's chat, as a permission prompt is, in the ask
      card's Needs you tint. "Upload <file> to <host>?" ("Upload 2 files
      to <host>?"), each file's name and size and an image's thumbnail,
      and "In a frame on <host>" when the input is in another site's frame
      of the tab. A long name is cut with an ellipsis in the title, never
      the host; the file's row has the whole name in its tooltip. The
      task's Needs you line and the phone's title put the host first,
      "Upload to <host>: <file>" ("Upload to <host>: 2 files"), each value
      in an isolate (`uploadLine`): the directory's row shows only the
      line's first 30 or so characters, and a cut at the end takes the
      name, never the host. The line cuts the name to stay within 100
      characters; the phone's title keeps it whole. Its
      buttons, Don't upload and Upload, arm 400 ms after
      the card shows and again each time the panel shows (`armUpload`),
      and take only a trusted click: the agent's code, a page's, or a
      click meant for something else that lands there presses neither.
      There's no "always": one click, one upload. While it's open the
      task is in Needs you, and zenius's strip says "<task> needs your OK
      to upload".
    - **The answer** (`answerUpload`): Upload has zenius put the files
      into the input or chooser it resolved, if the tab still shows that
      document and the agent's code hasn't run there since; the card then
      says "Uploaded to <host>." or why not, in its own words
      (`UPLOAD_FAILED`: the runtime's error text goes to the agent, not
      into the card). Don't upload says "Not
      uploaded: you said Don't upload." It waits with no time limit and no
      default. Stop, the task's end and Zen's quit count as no, and so do
      the page's own ends (another document, a closed tab, its chooser
      gone, the agent's code run there), each with its line
      (`settleUpload`, `UPLOAD_REASONS`). The phone answers it as a
      permission row (PROTOCOL "Hub").
    - **The agent hears it** in the call that asked, which waits for a
      while, or later in its wait for the upload. An answer no call heard
      gives a chat whose turn has ended a turn of its own, as Resume agent
      does (`goOnAfterUpload`, `uploadedNote`): the card outlives the turn.

## Files

| Path (`runtime/JS/`) | What |
|---|---|
| `agent-sidebar.uc.js` | Each window: the panel, ⌘⇧A, which chat the panel shows (Chat or Work), the directory, reading the tab |
| `agent-sidebar/AgentService.sys.mjs` | Shared: the agents (ACP), conversations, tasks and their state, the tasks file, the zenius link, steps |
| `agent-sidebar/AgentSidebar.sys.mjs` | The entry points other scripts import |
| `agent-sidebar/builtin.sys.mjs` | The built-in agents, when there's no config.json |
| `agent-sidebar/panel.{html,js,css}` | The panel, in the sidebar's own document |
| `agent-sidebar/directory.{sys.mjs,css}` | The directory drawer, in browser.xhtml |
| `agent-sidebar/taskmenu.sys.mjs` | What a task's menus offer and say: the ⋯ menu's and All tasks' row menu's |
| `agent-sidebar/pins.sys.mjs` | Pinned's cap, and the pins and sidebar names of the tasks other programs drive |
| `agent-sidebar/selfcheck.sys.mjs` | The post-install self-check's scenarios, in the core's window: `prepare`, `run`, `cleanup` (below) |
| `agent-sidebar/sidebarview.sys.mjs` | The panel and All tasks as a script reads and drives them, for the self-check's scenarios and `tests/ux` |
| `agent-sidebar/AgentSidebarPicture{Parent,Child}.sys.mjs` | The live card's pictures, painted in the agent page's own process |
| `agent-sidebar/AgentSidebar{Parent,Child}.sys.mjs` | The JSWindowActor that reads a tab's selection and text, its large frames' too (`readPage`) |
| `agent-sidebar/attachments.mjs`, `saving.mjs` | Attached files; copying and saving answers |
| `agent-sidebar/attached.sys.mjs` | The original bytes of a Work task's attached files, kept for its uploads (Attachments a Work script uploads) |
| `agent-sidebar/uploadcard.sys.mjs` | The upload card's words: its question, buttons and lines, which the panel, the strip and the phone's row use |
| `agent-sidebar/chatnames.mjs` | Where an answer names a chat its agent looked up, for the panel to make the name a link (Earlier chats, The link) |
| `agent-sidebar/labels.mjs` | The names of buttons in the sidebar's own words, set like those buttons (zenius's `labelParts`), and the isolates for those lines (zenius's `isolate()`) |
| `agent-sidebar/feedback.mjs` | The problem report card: a report from `zenius feedback` or a Work task's `report_problem`, sent, copied, left for the agent or discarded only on the user's click (below) |
| `agent-sidebar/pencil.svg` | The question's Edit icon, zenius's own drawing (outline strokes, painted as a mask in the text's color) |
| `agent-sidebar/send.svg` | Send's small up arrow, in the question box and the edit box: zenius's own drawing (a stem and a chevron, round strokes, painted as a mask in the button's text color) |
| `agent-sidebar/vendor/marked.esm.js` | marked, MIT (THIRD_PARTY.md) |
| `agent-urlbar.uc.js`, `agent-urlbar/AgentUrlbar.sys.mjs` | The address bar's '>' row |

## Entry points

`chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs`:

- `startWorkChat(win, { text, source = "urlbar" })` starts a work chat in
  `win`'s sidebar: a new task with `text` as its first request, shown in
  Work mode while the user stays on their page. It resolves, once the
  sidebar shows the task and before the agent answers, to the task's id
  (its uid). With no text, the new task waits to be typed. `source:
  "urlbar"` puts "from the address bar" over the request.

`window.ucAgentSidebar`, in each browser window but a popup (a window whose
toolbar isn't visible, such as a site's sign-in window, has no sidebar) and
Zen's little window (below):

| Name | What |
|---|---|
| `startWorkChat(text, { source })` | The same as the module's, for this window; resolves to the uid |
| `mode`, `setMode("chat"\|"work")` | Which chat the panel shows |
| `showTask(uid)` | Work mode on a task (a conversation works too) |
| `newTask()` | Work mode on a new task, ready to type |
| `newChat()` | Chat mode on the selected tab's chat, started over as More > New does (its thread stays saved, except in a private window, which keeps no chats), ready to type |
| `toggleDirectory()`, `closeDirectory()`, `directoryOpen` | The directory |
| `watch(uid, { tab })` | Watch a task (on `tab`, one of its tabs, if given) with zenius's `ZeniusUI.watch`; resolves to whether the window shows it. Watching another task keeps the way back. Where Zen's Space lock hides the task, it resolves once the user answers Zen's unlock prompt; a lock during the watch suspends it |
| `stopWatching({ back = true })` | End the watch; with `back`, return to the user's Space and tab. Resolves to whether a watch ended |
| `takeOver(uid)` | zenius's Take over, then a watch; resolves to whether the user has the task |
| `openChatOfSpace(space, source)` | The sidebar open on the Work chat that drives zenius task `space` (`AgentService.chatOfSpace`), as zenius's tasks panel's Open, its tab names and a notification's click do, or on the task's read-only view when another agent drives it (`ExternalTasks.ofSpace`, after a `sync`); resolves to whether it shows the task |
| `watching` | The uid of the task this window watches, else null, whoever began the watch: the card, the directory, zenius's tasks panel or a notification |
| `currentTask` | The task Work mode shows |
| `conversationFor(tab)`, `submit(conv, { question, selection, attachments })` | A tab's chat, and asking in it (the dispatch tests) |
| `readAttachment(file)` | `file`, one of this window's Files, read as the panel reads one the user attaches (`attachments.mjs`, in this window's realm, which has the image decoder and the canvases it scales and thumbs with). zenius's hub socket reads the phone's images through it (`hub.reply`, `hub.edit`), so they come out as the panel's attached images do |
| `keepsChats`, `earlierChat()`, `chats(query)`, `openChat(uid, { question })`, `currentChat`, `chatOfTab(tab)`, `rebindTab(tab)` | Whether the window keeps chats (not a private window); the earlier chat the selected tab's empty chat offers back, `{uid, at, question, page, pages}` or null; the chats the directory lists, newest first, all of them or a search's matches (`AgentService.chats`; none where chats aren't kept); bring one to its tab, in any Space, or with `question` (a chip's) to that question's page, resolving to whether a tab shows it now; the uid of the chat the selected tab shows or keeps, in Chat mode; the chat a tab shows, else null (none is made); another window's `openChat` before it selects a tab here: an empty chat made for the tab gives way to the one it keeps |
| `openLink(url)`, `openChatPage(uid, question)` | A link in an answer: a web page only, in a new tab. A question's page link: that question's page as the chat keeps it (`AgentService.chatPageUrl`, an http(s): or file: URL), selecting the tab already on that very address among those the windows show (each its Space in view), this window's first, never an agent's (`AgentService.isAgentsTab`), else in a new tab; a private window's reads only the chat its panel shows (which has no uid: `null`), among its own tabs. Returns whether there was such a page |
| `panel.show(conv)`, `panel.compose(conv, { selection })` | The open panel |
| `AgentService` | `tasks` (uid → conversation), `taskList()`, `needsCount()`, `preferredHarness()` (the user's last pick in the sidebar, then config.json's default when it may run, then Claude Code), `setHarness(conv, id, { pick })` (`pick: false` for a switch zenius makes, which isn't kept as the user's pick) |

`AgentService.isHeld(conv)` says `"takeover"`, `"handoff"` or false: who
started a hold is the `source` of zenius's spaceChanged, kept in the task's
`zen.heldBy`, since zenius gives a hand-off without a reason Ego's default,
`manual_takeover`.

## Little windows

The panel never shows in Zen's little window (Zen 1.25: a small window for
opening a link or an address quickly, its root marked `zen-little-window`),
whatever the window it came from shows, and nothing brings it up there later:
the user's call. Every way in does nothing there, as Zen's own sidebar
commands do nothing there:

- The panel is registered there with `visible: false`, so the browser shows
  it by no way (`SidebarController._canShow`): not from the sidebar state a
  new window copies from the window that opened it (or, opened from none,
  the last window's), nor from Ctrl+Alt+Z's toggle or another window's
  `SidebarController.show`. On Zen 1.25 that state keeps naming the panel,
  so the window passes it on as it came: to a window opened from it, and as
  the last window to close, to the next one. Zen 1.27 keeps no sidebar state
  in a little window (to the sidebar it's a single-tab window,
  `SidebarController.inSingleTabWindow`), so it passes nothing on: a window
  opened from it starts without the panel, as the last window to close it
  leaves the saved state as it was, and the next regular window gets the
  panel from Zen's session, which reopens the last regular window closed.
- ⌘⇧A does nothing, "select, press, ask" included. Zen's own keys on the same
  keys stay off there, as in any window.
- The window has no `window.ucAgentSidebar` and isn't registered with
  `AgentSidebar.sys.mjs`, so, as for a popup, nothing outside it reaches its
  sidebar: its address bar has no '>' row ('>' input gets the address bar's
  own results), `startWorkChat(win)` throws "This window has no agent
  sidebar", and zenius's tasks panel, its notifications and another window's
  `openChat` open nothing there.
- It shows no remote task's arrival card. While a little window is in
  front, the card shows in the most recent window that isn't one, the
  regular window behind it, as if the little window weren't there; with no
  little window in front it shows in the front window, as always.

A regular window's panel stays as it is when a little window opens from it.
The little window's tab, moved into a regular window (Zen's open in a
Space), shows there as any tab does, with the panel there as usual.

## The self-check's scenarios

`selfcheck.sys.mjs` is the sidebar's half of the post-install self-check.
The core's runner (`runtime/JS/zenius/modules/selfcheck.sys.mjs`) has the
rest: the socket that `zenius selfcheck` calls, and the run's window. The
runner opens a window that isn't a browser window, so none of the three
`.uc.js` scripts load there, and hands it over:

- `prepare(win)` fills its `#zenius-selfcheck-host` with the panel (a
  chrome `<browser>` on `panel.html`, in a `#sidebar-box` 420 px wide, or
  narrower down to 300 px in a narrow window) and room beside it for All
  tasks' drawer, and gives the window a glue of its own
  (`win.ucAgentSidebar`, with `scope`). It adds one earlier task, done, so
  Archive has a task to move on to, and resolves with the run's scope once
  the panel shows. The panel takes the window's width less 280 px for the
  drawer, between 300 and 420 px: in the core's 720 x 760 window it has
  its full 420, and a 480 px window still works, with a 300 px panel.
- `run(win, {shot, checked, signal})` goes through the post-install checks in
  order, `menu` ("The ⋯ menu"), `archive` ("Archive, Archived and
  Unarchive") and `follow` ("Sending follows the answer"), and resolves to
  `{checks: [{id, title, ok, failedStep, error}]}`. Each step checks
  `signal` before it acts and ends with `shot("<check>/<step>", rect)`, the
  rect in the window's CSS pixels. A failing step fails its check (its
  `failedStep` is the step's name), and the next check still runs from a
  clean start. `checked()` hears each check as it ends.
  - `menu`: `new-task` (All tasks' `+ New task`, a question, its answer),
    `work`, `chat`.
  - `archive`: `tooltip`, `archived`, `group`, `row`, `opened`,
    `unarchived`.
  - `follow`: `answered` (More's New, 50 numbered lines), `sent` (from the
    first lines, the next message takes the chat to its end), `following`,
    `scrolled-up` (the view stays while the answer goes on), `ended`.
- `cleanup()` ends the run's tasks and agent and the window's glue, through
  `AgentService.closeScope`, never `removeTask`. It's safe to call again.

A check reads and drives the panel and All tasks through
`sidebarview.sys.mjs`'s `sidebarView(win)`, which `tests/ux` reads them by
too, so both go by one set of the sidebar's ids and classes.

What keeps the user's sidebar out of it is the scope
(`AgentService.openScope`). A scope's tasks are in `scope.tasks`, never in
`AgentService.tasks`, so they're never saved, never in `sidebar.status` or
`list`, never in zenius's waiting rows, and never listed in another window:
`taskList`, `directoryList`, `archivedTasks`, `taskByUid`, `needsCount`,
`subscribeTasks` and `harnessList` take the scope of the window they list
for (`glue.scope`, null in a browser window). Its conversations
(`conv.scope`) run the scope's agent, `SELF_CHECK_HARNESS`, an ACP
connection in this process with no tools, no permission requests and no
network, which is in no picker. `setHarness`, `pickModel`, `setOption` and
the options cache skip them, so a run writes no pref, file or draft of the
user's. Its answers are fixed by the question, and `holdAt(n)` pauses a
numbered answer after line n, so a check can scroll while it writes. No
synthetic chat is kept (`agent-sidebar-chats.json`), and none gets a zenius
task or a remote record.

Once a scope has ended, it fails closed. `createConversation` (and so
`createTask`) throws "the self-check has ended" for it, so a late show or
new task from its window's glue makes nothing. A panel whose window has no
glue, as after cleanup, stops as it loads, before it lists or subscribes
to anything: without `glue.scope` it would show the user's own tasks. A
scoped task's error never carries the user's agent's last exit.

## The problem report card

`feedback.mjs`, in every browser window's panel, never in the self-check's.
An agent's `zenius feedback "<one line>"`, or a Work task's call to
zenius's MCP tool `report_problem`, has the runtime compose a problem
report for zenius's GitHub issues and propose it (`feedback.compose` and
`feedback.propose`, PROTOCOL.md). The card shows it above the chat, in
either mode:

- **Who wrote it.** The card's first line names the task whose agent wrote
  the report, by the agent's name and the task's name as the sidebar shows
  them, when the report's source names one of the sidebar's Work chats
  (`AgentService.feedbackAuthor`). That source is `feedback.compose`'s
  `source.sidebar`, the task's uid, which the task's zenius server sends.
  Any other report, from `zenius feedback` or with an unknown uid, says "An
  agent wrote this." The source is the caller's claim: any local caller
  that knows such a task's uid could send it.

- **The text, as it would be posted.** The title and the body are both
  editable. The title is one line, wrapped to the card's width so all of
  it shows (Enter adds no line, and a pasted line break becomes a space).
  The body is the report's Markdown, as text.
- **With gh found: Send, Not yet and Discard.** Send first looks for an
  open issue with the same title. If there is one, the card asks once more:
  Add a comment to #N (the body only: the issue keeps its title), or Post a
  new issue. Then it says "Posted as #N", with Open #N.
- **Without gh, with gh not signed in, or after gh failed: Copy and open
  GitHub.** The runtime puts the body on the clipboard and opens GitHub's
  new issue form with only the title in its address, and the user pastes
  the body there.
- **Not yet** leaves the report for the agent to revise: nothing is sent,
  and the card goes. Its tooltip says so: "Not yet: nothing is sent. Keep
  refining it: tell the agent what to change, and its new version shows
  here." The agent hears `deferred`, and its new version is a new report,
  which shows as a new card at once.
- **Discard** drops the report and holds new ones off for a while, 10
  minutes (the runtime's cooldown), which its tooltip says: "Discard. No
  new reports for 10 min." The card then shrinks to one line, "Discarded.
  No new reports for 10 min.", with Undo, until the cooldown ends. Its
  minutes count down, and a screen reader hears the line once, not each
  minute. A report the cooldown keeps out changes the line to "Discarded.
  A new report couldn't show; reports open again in 7 min." Undo brings the
  discarded report back, with what the user had typed into it in that
  window, and ends the cooldown.

The agent hears only the outcome, and for a post or a comment the issue's
number and address: never the text the user sent, nor gh's messages.

Nothing goes out before the user's own click, and only the user can click:

- The card is chrome, in the panel's own document. zenius's methods act
  only in web pages (SPEC I5), and pages can't reach chrome.
- Its buttons act only on a trusted click inside the card. They arm 400 ms
  after they appear, and again when the window comes to the front or the
  panel shows again, so a click meant for something else doesn't land on
  Send, and a double click on Discard doesn't land on Undo. A new version
  of a report after Not yet is a new card, armed the same way.
- Undo is the line's own button: no method reaches it, so an agent can't
  bring a report back or end a cooldown. A refusal noticed while the line
  shows changes its words, not its Undo, so an agent that keeps proposing
  can't keep Undo from arming.
- The card takes no focus, and nothing opens the sidebar for it: the agent
  tells the user where the report waits.
- A report the card couldn't show exactly as it would be posted never
  shows: one with a control, format (bidi, zero-width) or line-separator
  character, a title of more than one line, or text past GitHub's limits
  (256 characters for a title, 65,536 for a body).
- One report waits at a time, and its text never changes under its id.

How the card and the runtime meet:

- The runtime notifies the observer topic `zenius-feedback` with `asked`
  once a report waits (proposed, or brought back by Undo), `settled` once
  it's posted, copied, left for the agent or discarded, `declined` when the
  cooldown keeps a report out, and `reopened` when the cooldown ends.
  `AgentService.init` observes it, which loads nothing of zenius's at the
  sidebar's start. With no observer, `feedback.propose`
  fails at once (`ZEN_UNSUPPORTED`, `data.reason: "no_sidebar"`), and the
  CLI writes the report to a draft file instead.
- On each notice, and as a panel opens, `AgentService.feedbackSync()` reads
  `service.feedback.pending()`, `{id, title, body, canPost, repo,
  cooldownMs, source?}` or null, through `feedbackOf`, which keeps of the
  source only a well-formed `sidebar` uid, and `service.feedback.cooldown()`,
  `{until, discarded, refused}` or null, through `feedbackCooldownOf`. It
  tells the panels when either changed (`subscribeFeedback`). The line comes
  from the cooldown, so every window's sidebar shows it, one opened later
  too, and it goes when the cooldown's time is up.
- The card's clicks go through `AgentService.feedbackAction(action, id,
  ...)` to `service.feedback`'s `send`, `postNew`, `comment`, `copyAndOpen`,
  `defer` (Not yet), `discard` and `undo` (with the cooldown's `discarded`
  id). A second action while one runs answers `{busy: true}`: in
  two windows, the first click wins, and the other card says the report is
  being sent from another window. Each window's card keeps its own edits,
  and every card goes once the report settles, but for the one whose click
  settled it, which shows the result until Close. A newer report waits
  behind that result and shows at Close: shown at once, it would put Send
  where the user just clicked.

## Stable hooks

The panel (`panel.html`, its own document, so bare ids):

| Hook | What |
|---|---|
| `html[data-mode="chat"\|"work"]` | The mode |
| `#header`: `#dir`, `#favicon`, `#title`, `#more`, `#menu` | `#dir` (`aria-expanded` while the directory is open; "Chats and tasks" in Chat where the window keeps chats, else "All tasks"), `#favicon` (Chat only), the title, the ⋯ menu. In Chat, the title is the page's (`pageTitle`), or for a page with none its address (`pageAddress`), and its tooltip adds the address when that differs: never the URL's query or fragment. `#menu`: `#new-chat` (Chat) or `#new-task` (Work), "New"; `#rename-task`, "Rename"; `#archive-task`, "Archive", or "Unarchive" on an archived task; `#close`, "Close" with `.kbd[data-shortcut]`, the sidebar's key as the window bound it (`uc.agent-sidebar.shortcut`; ⌘⇧A on the Mac, Ctrl+Shift+A on Linux and Windows by default), as the empty chat's `kbd[data-shortcut]` says it. In Work, `#rename-task`, or a double-click on `#title`, puts an `input` (`aria-label` "Task name", the task's own title as its placeholder) in `#title` until Enter, Esc or a click outside |
| `#handback`: `#handback-text`, `#handback-keep` | Over the box while the user holds the task by Take over: whether a send gives it back, and Keep control (`aria-pressed`); `#input` is described by the text |
| `#box`: `#input`, `#bar` | The question box: the text, and its bottom row |
| `#bar` > `#bar-start`, `#bar-end` | The row's two groups: `#attach` and `#switch`; then `#pickers`, `#stop` and `#send`. One row when both fit at their natural widths; otherwise `#bar-end` wraps whole to a second row, at the right, under `#bar-start`, and shrinks the pickers (an ellipsis) rather than run past `#box`. Nothing is hidden. In a box under 170 px the first group tightens, so it keeps one row with the count |
| `#attach`, `#switch` > `#to-chat`, `#to-work` | '+' and the switch; the shown mode's button has `aria-pressed="true"` |
| `#needs` | Inside `#to-work`: the tasks that need the user, hidden at 0; its orange is `var(--needs-color)` |
| `#pickers` > `#pick` > `#pick-model`, `#pick-effort` | The chat's model and its effort ("Opus 5.5 Low", the effort in gray), one button (`aria-expanded` while the picker is open). It opens `#picker`, while the agent answers too: a pick then, of a model or an effort, shows here and is saved at once, with no note, and the running turn keeps its model, as a steer into it does. The session gets the pick when the turn ends, however it ends, before anything queued goes out, so the next answer runs with it (`AgentService.pickModel`, `modelToSession`; claude-agent-acp 0.107.0 would switch the running turn's model, codex-acp 2.6.0 keeps it for its next turn). One the agent refuses then says "Could not change the model", and the label goes back to the session's. There is no `#harness` |
| `#picker` > `#pick-search`, `#pick-fam`, `#pick-list` | The model picker, an opaque card over the chat that opens upward from the composer. `#pick-search` (role `combobox`) keeps the focus and filters the open family; its `aria-activedescendant` is the active row or effort. `#pick-fam` (role `tablist`) has a `button[role=tab][data-harness]` per family: Claude (Claude Code's models), then GPT (Codex's), then other agents by name. The arrow keys move from tab to tab, and the focus stays on the open family's tab as its models come. It holds every agent that may run here (`AgentService.harnessAvailable(id)`) and the chat's own. It's hidden while only one family is left, as when the user sets `zenius.agentSidebar.allowCodex` to false. A task keeps its agent, so there the other families are disabled. So they are while the agent answers: another family's model starts a new chat, which would take the answer with it, so its tab says it waits for the answer to end |
| `#pick-list` > `.pick-row[data-value][data-effort]` | The open family's models, role `option`, of each maker's newest generation only (`newestModels`): the major version in each name, read from the agent's own list, so a new generation replaces the old by itself, and Gemini's family keeps Claude 5 beside Gemini 4. Claude Code's "Default (recommended)" isn't one, since it names no model. A chat on it shows, and checks, the model the agent names for it (the entry's description, "Opus 5.5"), and where the agent names none it runs on the newest generation's first model, the one shown in its place (`concreteModel`, `applyPreferredOptions`). Models without a version come first, then a `.pick-rule`; agy's Orchestrators ("Orchestrator (Carbon)": a planner model that hands its plan to another) aren't rows, but the chat's own model always is. Each row shows the effort its model runs with: `AgentService.effortFor`, each model's own, in `uc.agent-sidebar.<harness>.efforts`. `aria-selected="true"` and a ✓ mark the chat's model; `.active` is the row the keys or the pointer are on. A click picks the model with its own effort. An agent that hasn't reported its models in this profile has one row, its name, which starts a chat on it. As the picker comes to a family's tab, the sidebar reads the models that agent's CLI offers now (`AgentService.learnOptions`; Model lists, under State), and the rows change when they come |
| `#pick-fly` > `.pick-eff[data-value]` | The efforts the agent offers, in a flyout beside the active row, role `listbox`. It opens when the pointer rests on a row or on → (← closes it). A click, or Enter, picks the row's model with that effort, which becomes the model's own. Esc closes the flyout, then the picker, with the focus back in `#input` |
| `#stop`, `#send` | One shows at a time |
| `#queue` > `#queue-head`, `#queue-list > li` > `.text`, `.count`, `.queue-buttons` > `.pill`, `.actions > .edit`, `.remove` | Over the box while messages wait for the agent's turn to end, one row each, oldest first: the message's text, cut with an ellipsis, its files' count ("1 file"), then Steer, Edit (the pencil) and ✕ ("Don't send it"). The buttons wrap under the text where it would get under 4em |
| `#earlier` > `#earlier-text`, `#earlier-open` | In the empty Chat view, first: an earlier chat about this page, "Earlier chat about this page, 2 days ago", and Open; `title` is the chat's first question. Hidden when there's none |
| `.msg.user` > `.meta` > `button.meta-link`, `.meta-url-row` > `button.meta-link.meta-url` | A Chat question's page link (`pageLinkOf`), on a question that attached its page or was asked on another page than the one before it: the page phrase (`Page “<title>” attached`) as a button, and under it `↗ <address>` (`pageAddress`: no query or fragment; a local file's name), each with the title and address as its tooltip. A trusted click opens the page (`openChatPage`), the question counted among the chat's questions as they are at the click |
| `.steps > .step[data-status] > .label` | Steps; `data-status` is `done`, `running`, `failed`, `waiting` (for the user) or `stopped`. In the label of a step that read an earlier chat, `a.step-chat[role=link]` is the chat's name, which opens it (Earlier chats, The link); `.step-name` around it has the quote marks too, and the focus ring |
| `.msg.user.editing` > `.editor` > `textarea`, `#edit-loss.edit-loss`, `.buttons` > `.cancel`, `.send` | A message being edited (Editing a message): its box, the line saying what else the agent forgets (only when it does; the box's `aria-describedby`), Cancel and Send |
| `#handoff[role=group]` > `#handoff-title`, `#handoff-words`, `#handoff-clears`, `#handoff-after`, `#handoff-secret` > `#handoff-secret-box`, `#handoff-show`, `#handoff-resume` | The agent's hand-off while the task is the user's, before the live card, in the ask card's look (`.msg.ask`): what the task waits for ("<task> needs a sign-in"), the agent's whole message, what Resume agent clears (hidden when nothing), on a task another agent drives what comes after Resume agent (`afterResume`; hidden on a Work chat's), the user's own secret mark ("This step shows a secret", `secretToggle`; hidden without the core's call), Show tab and Resume agent |
| `.msg.upload[role=group][data-state="open"\|"uploading"\|"done"]` > `.upload-title`, `.upload-frame` (each value a `bdi.upload-value[data-key="name"\|"count"\|"host"\|"tabHost"]`), `.upload-files` > `.upload-file` (`img` or `.icon`, `.upload-name`, `.upload-size`), `.upload-actions` > `.upload-skip`, `.upload-go`; `.upload-result` | A Work script's upload card (Attachments a Work script uploads): the question, its name cut with an ellipsis where long and its host never, "In a frame on <host>", each file (the whole name in its tooltip), and Don't upload and Upload, `disabled` until armed; once answered (`.answered`), its line, with the buttons gone |
| `#accounts-left[role=note]` > `.accounts-left-line` | Under a task that ended, after the hand-off card, the sites where it left the user's tabs on another account (`AgentService.accountsLeft`): `Your tabs on <site> may be on another account: the task ended before the agent switched back to "<account>".`, one line each (`accountsLeftLine`). They're the core's `accountsToRestore`, which the agent sets with `note_account` before it signs in as another of the user's accounts, and clears once it has switched back: the feed's entry carries them, and a chat's task keeps them. The site and the account are the agent's words (`keptAccounts`): a site counts only as a bare host, shown in ASCII, and an entry with anything more goes; an account only as a name, as a step quotes one: one line with nothing invisible, its quote marks as apostrophes, at most 254 code points. Each is isolated, the account quoted, and at most 10 sites show. Hidden while the task runs or waits for the user. On a Work chat's task and on one another agent drives alike |
| `.msg.thought` (`.live`) > `summary` or `.line` > `.head`, `.time`; `details > .body` | A stretch of the agent's thinking: "Thinking for 12 s, <title>" while `.live`, then "Thought for 23 s". `.head` clamps to two lines, and the line's `title` is the whole title. With words, a `details` whose `.body` is what it thought. After a step, it's inside `.steps` |
| `.msg.assistant > .body`, `.gone` | A part of the agent's answer. `a.answer-chat[role=link]` in it is the name of a chat the agent looked up, which opens it (Earlier chats, The link); `.answer-name` around it has the quote marks and punctuation that touch it too, and the focus ring. `.gone` under the part says that a chat it named is no longer kept |
| `.msg.assistant > .actions` | Copy and save: one row per turn, on its last part, once the turn has ended. In Chat, a `.more` (⋯, `aria-haspopup="menu"`, `aria-expanded` while its menu is open) after them |
| `#answer-menu[role=menu]` > `#answer-retry`, `#answer-branch` | An answer's ⋯ menu, under its button, or over it near the panel's bottom (Continue in Work): Retry, `disabled` while the agent works, and Branch into Work. It follows its button as the thread scrolls, and closes once the button leaves the thread's view, on a click outside, on Esc or when another chat shows |
| `#offer[role=group]` > `#offer-text`, `#offer-close`, `#offer-go` | Over the box in Chat while its agent offers Work (`AgentService.offerWork`): "Work can do this in a tab of its own, with this chat.", ✕ (Dismiss) and Continue in Work |
| `.msg.user > .carried` > `.carried-head`, `.carried-meta` > `.carried-count`, Show, Open chat; `.carried-list` > `.carried-line` | Over a task's first question, the chat it carried: "From your chat about “<page>”", its count (", the latest" when cut), Show or Hide (`aria-expanded`), and Open chat while the chat is kept; its lines, "You: " or "Chat: " and a few lines of each |
| `.msg.note` > `.note-name`, `button.note-task` | A chat that a task took up: "Continued in Work: <task>" and Open task, while that task is there (a click once it's gone leaves the note without both) |
| `html[data-external="true"]`, `.ext-view[data-state]` | A task the sidebar doesn't drive (`external.sys.mjs`: every zenius task shows in the sidebar), opened: read-only, so the question box shows only `#ext-bar`. `data-state` is the task's `working`, `needs` or `done` |
| `#ext-src` (`.addr`) | Where it's driven from: `Read-only, driven from <agent> on <terminal>`, the terminal a chip, or `Read-only, driven from <agent> in <folder>` without one |
| `#ext-steps > .ext-step[data-step][data-outcome]` > `.ext-text` (`.ext-name`), `.ext-page`, `.ext-outcome`, `.ext-time` | Its steps from the runtime's record, in the box and with the marks of the sidebar's own `.steps`. `data-outcome` is `ok`, `running`, `stopped` (the runtime's outcome for a call its client canceled, or whose connection closed: `–`, as the sidebar's own stopped steps) or `failed`. A running step shows the needs dot while the task needs the user, and `–` once it ended. Each quoted name is an isolate (`.ext-name`, `dir="auto"`). `.ext-page` names the step's page once the task has more than one; `data-same-page="true"` hides it where it repeats the step before. A failed step's code (`.ext-outcome`) sits under its words. With no steps, `.ext-empty` says "No steps yet" |
| `.ext-needs` > `.ext-needs-title`, `.ext-needs-text`, Watch | While the task needs the user for anything but a hand-off (a page's permission prompt, a choice), in the directory's Needs you tint (`--needs-bg`): "Needs you", its words, and Watch. A hand-off has `#handoff` instead |
| `html[data-archived="true"]`, `#archived-bar` > `#archived-text`, `#unarchive` | An archived task, opened (`AgentService.archiveTask`): read-only, with no box, `#queue` or Edit. The bar says "Archived" (its tooltip "Archived <age> ago"), with Unarchive, in the question's place, for own and external tasks alike (`#ext-bar` gives way to it) |
| `#ext-bar[data-ended]` > `#ext-bar-text`, `#ext-stop` | In the question's place, while it runs, where to reply, and Stop task: "Reply to Claude Code in zenius-eval, where it runs. The sidebar can't chat with it." (`replyLine`; "Reply to Claude Code on laptop/t5x." for an hc terminal, "Reply to the agent where it runs." with no source); once it ended, how (`Finished`, `Stopped by you` or `Closed`, then its age), with `data-ended` `finished` (a ✓) or `stopped`/`closed` (a –) |
| `#live[data-live="true"\|"false"][data-watching="true"\|"false"][data-drawn][data-every]` | The live card, the thread's last child, hidden until the task has a tab. `data-live` is true while the agent works on the page (the red dot); `data-watching` is true while this window watches the card's task; `data-drawn` counts the pictures drawn, and stays put while the card can't be seen; `data-every` is the wait for the next picture in ms, or `kept` after a very slow one. A test counts pictures by `data-drawn`: the card doesn't call drawSnapshot |
| `#live-shot`, `#live-text` | Its picture (a canvas) and its line: `Live on <host>`, `Waiting for you on <host>` (a hand-off), `You have control on <host>` (a Take over), or the host |
| `#live-src` | A remote task's source over the card's line: `From <label> on <address>` (`From <address>` without a label) (`AgentService.remoteSource(conv)`, from `conv.remote`, each part a first-strong isolate); hidden for any other task. A remote question (`message.source === "remote"`) has the same line as its `.src`, where a '>' question says "from the address bar" and one the user sent from their phone (`"phone"`, zenius's hub socket: PROTOCOL "Hub") says "from your phone", in a Work chat and in a Chat alike: `hub.reply`'s messages, `hub.edit`'s edits (which keep it, where the panel's own Edit and Retry make a question the user's at the computer: `ownSource`), and the first question of a task `hub.continue` started. Only a Work turn hears the phone's rules (`PHONE_NOTE`): Chat's agent only reads the page and offers Work. On the card the line heads the card's foot, and in each place the address is a chip (`.addr`, panel.js's `fillSource`; the text is unchanged) |
| `#remote-end` | Under a remote task's last answer, once it stopped, why (`AgentService.remoteEnd(conv)`, from the observe layer's `conv.remote.final.stopReason`): "Stopped by <address>" (its caller's `sidebar.stop`, the address isolated), "Stopped at its time limit", "Stopped when remote tasks were turned off", "Stopped when Zen quit", or "Stopped" (the user's Stop). The task's state text says the same, on its directory row and in the title's tooltip. Hidden while it runs, when it failed (its error says why), and once the user takes a turn there themselves: an edit of the caller's question is the user's own (no `.src` line), and makes the chat theirs |
| `#arrival[role=group]`, `#arrival-text`, `#arrival-watch`, `#arrival-stop`, `#arrival-close` | A remote task's arrival, over the composer, when one starts while the panel is open in the front window (with a little window in front, the window behind it: Little windows): "Task from <label> on <address>" (also the group's `aria-label`), with Watch (the task's page if it has one yet, else the task here), Stop (`AgentService.cancel`, as the panel's Stop) and ✕. It takes no focus and moves nothing (I1), and goes after 10 s (`uc.agent-sidebar.arrival-ms`, for tests), though not from under the pointer or the focus. With the sidebar closed, zenius shows the same card over its strip (`#zenius-arrival`, `ZeniusUI.remoteArrival`). Its look: lined up with the question box, Working's purple dot, the text (two lines at most, the address a chip) and ✕ on top, Watch and Stop under them on the right, as the live card's buttons; it slides up as it comes (none with reduced motion) |
| `#watch`, `#watch-hint`, `#take-over` | Watch, hidden while this window watches the task; in its place then, the hint "⌃Tab back to your tabs" ("Ctrl+Tab" off the Mac), not a button; Take over, shown while the agent has the page, except while zenius reports a Take over refused |
| `#feedback` (`aria-label` "Problem report") | The problem report card, between `#header` and `#messages`; hidden while no report waits. While it shows, the empty chat's `#empty` gives way |
| `#feedback` > `#fb-lead`, `#fb-issue-title`, `#fb-issue-body`, `#fb-status`, `#fb-actions` | Where the report would go and what Send or Copy does; the title (a `textarea` kept to one line) and the body, both editable while the report waits for the user and hidden once it's posted or copied; the state's line, `.error` after a failure; the buttons |
| `#feedback.fb-one-line` > `#fb-line`, `#fb-actions` | After a Discard, until its cooldown ends: the one line, its minutes counting down, and Undo. `#fb-status` is then only for a screen reader, which it tells the line once |
| `#fb-actions > button[data-action]` | `send` ("Send"), `copy` ("Copy and open GitHub"), `discard`, `comment` ("Add a comment to #N"), `postNew` ("Post a new issue"), `retry` ("Try again"), `open` ("Open #N") and `close`; `.primary` on the one filled in blue. Each is `disabled` until it arms |

The directory (in browser.xhtml, so prefixed):

| Hook | What |
|---|---|
| `#zenius-sidebar-directory` | Its layer; hidden while closed |
| `.asb-dir`, `.open`, `data-side="left"\|"right"` | The drawer; the side it comes out on |
| `.asb-dir-group[data-group="pinned"\|"needs"\|"working"\|"done"]` | Group headings; Pinned's rows have `data-pinned="true"`. From Chat mode with no query, only Pinned and Needs you: Working, Done, External agents and Archived are Work's, and a search's. With nothing to list there, `.asb-dir-empty` says "No chats yet. Ask about a page to start one." |
| `button.asb-dir-group.asb-dir-fold[data-group][aria-expanded]` > `.asb-dir-chevron`, `.asb-dir-label`, `.asb-dir-count` | A folded group's heading: it opens and closes the group, collapsed each time the directory opens, with its count; disabled while a search shows its matches. `.asb-dir-external[data-group="external"]`: External agents, after Done, the tasks another agent or a script drives that don't need the user and aren't pinned (`data-external="true"` rows), the running ones first. `.asb-dir-archived[data-group="archived"]`: Archived, last; its rows have `data-archived="true"` |
| `.asb-dir-title` | "Chat" when the directory opened from Chat mode in a window that keeps chats, else "Work"; the drawer's `aria-label` and the search's placeholder follow ("Chats and tasks", "Search chats and tasks"; else "Tasks", "Search tasks") |
| `.asb-dir-new[data-mode="work"\|"chat"]` | The button at the top: "+ New task" ("A new task for the agent"), Work mode on a new task; where the title is "Chat", "+ New chat" ("New chat for this tab"), the selected tab's chat started over as the panel's More > New does |
| `.asb-dir-row[data-task="<uid>"][data-state]` | A task; `data-current="true"` on the one the panel shows, whose tabs are `.asb-dir-tab` |
| `.asb-dir-group[data-group="recent"]`, `.asb-dir-more` | "Recent chats", in Chat mode while the search is empty, after Pinned and Needs you: the newest 5 chats, then "N more chats. Search to find them." |
| `.asb-dir-group[data-group="chats"]` | "Chats", while the search has a query, in either mode, before Archived |
| `.asb-dir-row[data-chat="<uid>"][data-state="chat"]` | A chat's row, with no menu; `data-current="true"` on the selected tab's chat in Chat mode. A chat asked on more than one page has a chip, `.asb-dir-tab` > `.asb-dir-go` (↗), for each, its newest 5 |
| `.asb-dir-src` | In a remote task's row, under its name: the same `From <label> on <address>`, its address a chip (`.asb-dir-addr`), also the second line of the row's tooltip. The search matches the address and the label |
| `.asb-dir-tab` | One of the current task's tabs, a click watching the task on it; or, on a chat's row, one of the pages its questions were asked on, a click bringing the chat back on that page (`openChat` with `question`). Its tooltip has the title and the address, never a URL's query or fragment |
| `#zenius-sidebar-directory-menu` > `#zenius-sidebar-directory-pin`, `-rename`, `menuseparator`, `-archive` | A row's menu: `label` Pin or Unpin, Rename, Archive or Unarchive, each with its `tooltiptext`; Pin `disabled="true"` once Pinned is full |
| `input.asb-dir-rename` | The row's name while Rename edits it (`aria-label` "Task name", the task's own name as its placeholder) |
| `var(--asb-needs-color)` | Its orange |

The window while watching (browser.xhtml):

| Hook | What |
|---|---|
| `#main-window[data-zenius-watching="<uid>"]` | The task the window watches, when a chat follows it |
| `#zenius-agents-strip[watching]` | zenius's strip while the window watches: "Watching <task> [⌃Tab]", the key a keycap (`<kbd>`), the name in `.zenius-strip-name`. Once the watched task ended there, `[watching="done"]`: "Task done, [⌃Tab] back to your tabs", with "back to your tabs" in `.zenius-strip-rest`, until the user presses ⌃Tab or picks another tab or Space. A hint: a click opens the tasks panel |
| `#zenius-agents-strip[named]` | zenius's strip while one task waits: "<task> needs a sign-in", the name in `.zenius-strip-who`, then what it waits for in `.zenius-strip-what`, whole or `hidden`: where the line doesn't fit, "needs you", then the name alone |
| `#zenius-strip-all` | All agent tasks, at the strip's end in `#zenius-strip-row`, shown while the strip's click goes to the one waiting task |
| `#zenius-watch-pill` | zenius's chip, in the shown page's top left corner (the selected tab's `<browser>`: in a split its pane, below any toolbar Zen puts above the page), only while the window watches and the strip can't be read (a collapsed sidebar, compact mode): "Watching <task> [⌃Tab]", or once the task ended there, `[done]`: "Task done, [⌃Tab] back to your tabs", with "back to your tabs" in `.zenius-watch-rest`. Every click passes through it to the page |
| ⌃Tab | Goes back while watching (stopped before Zen's tab box and ctrlTab see it); Zen's otherwise. Only trusted key events count. Tests send it through nsITextInputProcessor |

The address bar: the '>' row is `.urlbarView-row[dynamicType="zeniusAskAgent"]`,
the first row, from the provider `ZeniusAskAgent`. Find it by these, never
by the icon, which may change. Input without '>' gets no such row, and the
address bar searches as usual: since 0.1.8 there's no `ZeniusAskAgentSuggest`
second row. A little window's address bar has no such row either. A test
types '>' (the input field's value, then an `input`
event): `gURLBar.search("> …")` reads '>' as Firefox's Actions restrict
token and shows no row.

## Doctor

- `agent-sidebar.uc.js` carries the line `// zenius: agent-sidebar` in its
  `==UserScript==` header, within its first 20 lines.
- Each window's start ends by setting
  `window.zeniusSidebarStart = Object.freeze({ error })`, where `error` is
  the start's exception message, or null. The UI's `ui.sidebarStatus` reads
  it in each open window, for the SDK's doctor. A property, so the sidebar's
  start loads no zenius module (I4). A start that throws undoes what it did
  before the throw. A popup has no start, so no `zeniusSidebarStart`, and
  the status lists it as skipped. A little window's start records itself as
  any window's does: the sidebar starts there, with its panel hidden and
  its key bound to nothing.
- The sidebar panel's title is "Agent".

## State

- `agent-sidebar-tasks.json` in the profile: the tasks, read once at startup
  and written 1 s after a listed task changes and at a clean quit.
  `{ version: 1, tasks: [...], removed: [...], archived: [...], pinned:
  [...], labels: [...] }`, oldest first; a task the user archived has
  `archivedAt`, and one they pinned `pinnedAt`. `removed` holds the
  last day's removed tasks (`{uid, space, at}`), whose zenius tasks the
  directory leaves out, and `archived` the last day's archived tasks of
  other programs (`{space, at}`). `pinned` and `labels` hold the pins and
  the sidebar's names of other programs' tasks, by id and start
  (`{space, createdAt, at}`, `{space, createdAt, label}`), the newest 100.
  They are new at version 1: a file from before them loads as it was, and
  an older runtime reads the rest. A task saved while busy
  comes back as Needs you. It keeps no attached file's contents and no tool
  input or result, only what each step shows. The step of a look at earlier
  chats keeps more than it shows: the name and id of each chat the look gave
  (Earlier chats, What it doesn't cover).
- `agent-sidebar-chats.json` in the profile: each tab's Chat conversation,
  kept so that a restart, an update's included, loses none.
  `{ version: 1, chats: [...] }`, the
  newest first, each with its `uid`, agent, `createdAt`, `activeAt` (its
  last message), the page it was last asked about, its agent's session and
  its messages. Read once at startup, written 1 s after a chat's message
  comes or its turn ends, and at a clean quit.
  - It keeps what the panel shows, as the tasks file does, with attached
    files by their names alone: no thumbnail, no file's contents, no tool
    input or result, an ask's answer only as its card shows it (a code
    masked), and never the page text the agent was sent. The step of a look
    at earlier chats keeps the names and ids here too.
  - The tab keeps the chat's `uid`, an opaque random id and nothing else,
    as the SessionStore value `zenius-chat`, set once the chat has a
    message. So the chat comes back with its tab after a restart or an
    update, and after Undo Close Tab. A duplicated tab, whose value names
    a chat another tab shows, gets a copy of the thread under an id of its
    own, so the two never write over each other.
  - A chat back from the file goes on in its agent's own session, resumed
    by its id. Where the agent can't resume it, and in a copy, the next
    question starts a new session with the thread as the panel shows it as
    its context (`<earlier_chat>`), each line of an earlier answer or
    selection quoted (`> `, after any other line break, `\r`, NEL or U+2028
    for example, becomes `\n`) and any `</earlier_chat` in the thread
    broken, so that a page an
    answer repeated can't plant a user's turn or the block's end. Chat's
    list of URLs a session may fetch then holds only the new question's
    sources, never one only in the old thread: an earlier answer may carry
    a link a page planted.
  - Closing a tab ends its chat's session, as before, and its thread stays
    saved. New chat (the panel's More > New, or '+ New chat' in Chat's
    directory), or another agent, starts a new chat, and the old thread
    stays saved too.
  - A private window's chats are never saved, its tabs get no value, and
    no saved chat comes into a private window.
  - The prune (`keptChats`): a chat unused for 30 days goes, unless a tab
    shows it now; then, those that tabs show first and the rest newest
    first, at most 100 chats, each kept while it fits in 2 MB with those
    before it. One that doesn't fit is left out and older ones still count,
    so a chat over 2 MB on its own never empties the file. A chat a tab
    shows keeps its list of URLs, in the file or not. At the start too.
  - Clearing history clears them, with their lists of URLs: Clear Recent
    History of everything takes every chat, a time range the chats with a
    message in it, and Forget About This Site the chats with a question
    about a page on that site or under it; a tab showing one is left with
    an empty chat. That holds as Zen quits too, and while Zen clears
    history as it closes, a file found at the start is dropped, as one a
    crash left. It leaves the agents' own transcripts, under `~/.claude`
    and `~/.codex`, and Gemini's in zenius's Gemini home
    (`<profile>/agent-sidebar-gemini`), which resuming a session needs. It
    also leaves a cleared chat's name and id in the steps of other chats
    that looked it up (Earlier chats, What it doesn't cover). A Gemini
    chat's folder, with the PDFs zenius wrote there, goes with the chat.
  - What an agent sees of a page is in those transcripts: its text, and, for
    Claude Code and Codex, an image from `look_at_page`, which goes to their
    model. Claude Code also saves a copy of the image in its session's
    `tool-results` folder. Gemini's model gets less of a large result (The
    agents' limits, below), and agy keeps the rest in zenius's Gemini home.
    zenius itself writes no file of an image.
  - A file of another version is left unread, and the next save writes
    over it, as with the tasks file.
  - An earlier chat is a saved one no tab shows, which the empty Chat view
    offers back. A page matches it by its origin and path, a web page only:
    the query and the fragment don't count. The way back: the empty Chat
    view's first line offers the newest earlier chat about the tab's page,
    "Earlier chat about this page, 2 days ago" (`ago`), then Open, with the
    chat's first question as its tooltip. Open brings it back on the tab, as
    a restored tab's chat comes back, and the tab keeps its id. Only in Chat
    mode, on an empty chat, and the panel never opens for it.
  - The directory lists chats, a tab's and saved ones alike (`chats`), newest
    first:
    - From Chat mode (`#dir`, "Chats and tasks"), with no query: "Recent
      chats" after Pinned and Needs you, so a task that waits for the user
      stays first: its newest 5, then how many more the search finds. No
      other task shows there: Working, Done, External agents and Archived
      are in Work's drawer, and in a search's.
    - While the search has a query, in either mode: "Chats", after the
      tasks' groups and before Archived, by the chats' titles, questions,
      answers, and their pages' titles and addresses.
    - A row shows the chat's name, which its first round settled: its
      agent's title for the session, else its first question cut short
      (`shortName`), as a task's name goes (above), with the first question
      whole in its tooltip after the title.
      Then its newest question's page title
      (else its address), the age, and a gray dot where a task shows its
      state; in Chat mode the selected tab's chat is marked current. A
      page's address is its origin and path, with no query or fragment
      (which may hold a token), and a local file's name alone
      (`pageAddress`). A title that is the page's own address counts as
      none (`pageTitle`): an untitled page's tab label is its whole URL,
      with no space (Zen drops the scheme and a leading "www.", and a local
      file's is its path), which releases before 0.1.17 saved as its title
      (so "File:Example.jpg - Wikimedia Commons" stays a title). The search reads
      them so, and every row, chip, link and tooltip shows them so.
    - A click or Enter on a chat a tab shows or keeps, in any Space of this
      window or another that keeps chats, selects that tab, its Space shown
      first, with that window's sidebar in Chat, and makes no copy of the
      chat. A saved chat comes
      back in place when the selected tab is on a page it asked about and
      its chat is empty, else on a new tab on its newest question's web
      page; a chat asked only about local files comes back on an empty tab
      and opens no file. A tab that keeps another chat by its value isn't
      empty.
    - A chat asked on more than one page has a chip for each, by its whole
      URL, its newest 5. A click brings the chat to that page, a local
      file's too: a tab's chat goes with its tab, which loads the page; a
      saved one comes back on a new tab on it, or in place on an empty chat
      on that very page. A chip names its question by its place among the
      chat's questions, which a saved chat keeps every one of.
  - A question's page link (`.meta-url`, and its page phrase), on a Chat
    question that attached its page or was asked on another page than the
    one before it: a click opens that question's page as the chat keeps it
    (`openChatPage`), selecting the tab already on that very address among
    those the windows show (each its Space in view: a link doesn't change
    the user's Space), this window's first, never an agent's tab, else
    opening a new one. A local
    file opens only from such a click and a chip; links in answers stay web
    pages only (`openLink`).
  - Neither the chats nor their chips show in a private window or in the
    self-check window: a private window's directory lists the tasks alone,
    and its page links read only the chat its panel shows, and look only
    among its own tabs.
  - Clearing history takes the way back's line and the directory's chat
    rows and chips off the screen at once: AgentService tells each window
    (`subscribeChats`), which renders them again.
- Prefs: `uc.agent-sidebar.config` (the config's path; tests point it at
  their own; `"none"` for no agents, as in every dev profile; `"builtin"`
  for the built-in agents alone, the tests'), `uc.agent-sidebar.harness`
  (the agent the user picked),
  `uc.agent-sidebar.shortcut`, `uc.agent-sidebar.max-page-chars`,
  `uc.agent-sidebar.default-question` (what a selection or files sent with
  nothing typed ask; unset or empty, "Explain this.", or the same question
  in Chinese when Zen's UI is in Chinese),
  `uc.agent-sidebar.debug`, `uc.agent-sidebar.width` (the panel's width as
  the user last dragged it, in px; 420 until then; the box takes it as the
  browser shows the panel, before its first paint, with the panel's look),
  `uc.agent-sidebar.idle-minutes` and `uc.agent-sidebar.open-sessions`
  (Sessions, below).
- **Sessions**: an agent's process stops once no session in it has been
  used for `uc.agent-sidebar.idle-minutes` (10; 0 never), and at most
  `uc.agent-sidebar.open-sessions` (2) sessions per agent stay open: the
  least recently used close (`park`). A closed session resumes with its
  next question, or sooner, as the chat's box takes the focus or the user
  types in it.
  - Neither ever closes a session in use (`inUse`): while its turn runs or
    it opens, while its agent works on its own (above), and for up to 11
    minutes after Claude Code moved one of its calls to the background,
    until that call's result comes. Closing it then would cut what the
    agent does, and Claude Code reports the cut call as the session's end.
  - So a chat that opens while the others are in use opens over the limit,
    never closing a busy one. The sweep (every 30 s) closes the extra
    sessions as soon as they're not in use, least recently used first,
    and no more: the limit keeps no session open for any other reason.
  - An adapter the sidebar stops ends at once, but the Codex under codex-acp
    goes on for about 2 s and has its sessions until then (2.04 to 2.09 s in
    14 stops on Linux, with codex-acp 2.6.0 and Codex 0.180.0; not measured
    on a Mac). A new process that asks for one meanwhile is refused: "This
    Codex session is in use by another Codex client". So until 5 s after the
    sidebar stopped a process of an agent, a chat whose session is refused
    asks for it again, every 0.3 s (`restoreSession`), and a question waits
    for it, as for any session that opens. Any later refusal is final: a
    task starts over and says so, and a tab's chat gives the new session its
    thread (above).
  - A session that had no question isn't reopened (`reopenedBy`): Claude
    Code and Codex have no conversation saved for one, so the chat's first
    question goes to a new session. agy saves each session as it opens and
    can't delete one, so Gemini's goes on in the one it had.
  - A process from before an update of its CLI stops too, whatever the idle
    time (`outdated`): one that lacks a model which a read of the models
    (Model lists, below) named for the first time after the process
    started. Codex's Chat sessions share a process that names the models
    its CLI had when it started, so without this a chat there would neither
    show nor take a new one until that process had sat idle.
    - Its chats come back as after the idle stop: in a new process, with
      their session's history and the user's pick. An answer asked for right
      after the stop starts a little later, and nothing else shows. The
      longest wait measured was 2.4 s, with the real Codex on Linux (above).
    - It never stops while something in it runs or waits (`atRest`,
      `asked`): a session in use, a question, permission or upload card
      that waits for the user, a queued message or a steer still to go, a
      task the user holds, or a request of the sidebar's with no answer
      yet, such as a pick on its way to the session. Once nothing does, it
      stops at the read's end, as a chat opens a session, or at the next
      sweep.
    - It stops once for each new model. A process that started after a read
      named the model, and lacks it all the same (another account's, say),
      goes on, and its chats show the list it has.
- **Model lists**: the picker shows the models each agent's CLI offers now,
  with no chat on that agent first. As the picker comes to an agent's tab,
  opened there or switched to it, the sidebar reads them (`learnOptions`).
  A process of its own, which no chat uses, opens a session with Chat's
  limits, whose answer names the models, closes it, and stops
  (`readModels`). It sends no question.
  - What a read stops is the agent's adapter, the process the sidebar
    started. The CLI that the adapter started, Claude Code's or Codex's,
    ends by itself after that, as after the idle stop: within about 2.5 s
    (four reads on a Mac, with Claude Code 2.1.358 and Codex 0.180.0: three
    took under half a second, one of Claude Code's 2.4 s). So it can still
    run while the next agent is read, and nothing waits for it, or ends one
    that hangs. agy has no adapter: the sidebar stops agy itself.
  - The rows it had stay until the new ones come, and after a read that
    fails, which says nothing in the chat. They're the last list from a
    session or a read, kept in `agent-sidebar-options.json` (The agents'
    limits), so they're there at Zen's start too. An agent that never had a
    list has one row, its own name (`rowsOf`), and starts on its default
    model. A session in a process
    from before the last read never puts an older list back.
  - Each agent is read at most once a minute, a failed read included, and
    only while the picker shows its tab. A minute is short enough that a
    model from an update the user just made is there at their next look, and
    going back and forth between the tabs starts nothing more. A process
    that a chat started within the last minute counts as a read. Reads go
    one at a time, since each runs the agent's CLI, and none comes with
    Zen's start. Measured: 1.3 s and about 380 MB with Codex 0.180.0, 0.6 s
    and about 460 MB with Claude Code 2.1.358, 1.0 to 1.4 s with agy 1.6.1.
    One that takes over 20 s is stopped, and so is one under way as Zen
    quits, which waits for its end.
  - A read leaves no session in the user's Claude Code or Codex history:
    neither CLI saves one that had no question, unless Codex has a
    `SessionEnd` hook to run as it ends, and a read has none (below). Codex
    leaves nothing new. Claude Code leaves three small things all the same:
    once, its project folder for Chat's folder, with only an empty `memory/`
    in it; for each read, a log of zenius's MCP server, under 3 KB, in its
    cache folder (`mcp-logs-zenius/`, under the project folder's name; on a
    Mac in `~/Library/Caches/claude-cli-nodejs/`); and for each read, an
    empty folder in its temp folder. agy saves about 430 KB for each session
    it opens and can't delete one, so each of Gemini's reads has a new
    Gemini home of its own, `<profile>/agent-sidebar-gemini/models/`, with
    the same limits and a copy of the sign-in (`geminiHome`). That home goes
    whole as the read ends, which Zen's quit waits for; one that a crash of
    Zen's left goes at the next start, or before the next read.
  - A read runs none of the user's hooks: they're for the user's chats, and
    a read is none. Codex's own process for it has hooks off
    (`features.hooks` false, `codexEnvironment`), over the user's setting.
    With them on, Codex 0.180.0 ran a `SessionEnd` hook the user had trusted
    at each read, and first saved an empty thread for it, a file and a row
    in the user's history (two reads of two). With them off it did neither,
    and the read still named the models. Claude Code's session loads no
    settings but those in zenius's workspace (`settingSources: ["project"]`,
    in place of claude-agent-acp's default, which has the user's too), and
    they name no such hook: with a `SessionStart` and a `SessionEnd` hook in
    the user's settings, two reads of Claude Code 2.1.358 ran neither, and
    left no session file and no line in its history. Gemini's read runs with
    the `hooks.json` that zenius writes in the read's home, which has rules
    for tool calls alone.
  - The model the user picked stays picked: it's a pref, which no read
    changes. While the agent offers that model, the label and the chats keep
    it, with its effort. Once it doesn't, they go by the agent's own default
    model; the pick stays saved, and counts again if the model comes back.
  - A chat with an open session shows that session's own models, the ones it
    can take. So an agent's process that lacks a model the read named stops,
    and its chats go on in a new one (Sessions, above); while something in
    the old one runs or waits, its chats, a new one there too, have the old
    list.
- The agents come from `config.json`, by default
  `~/Library/Application Support/zenius-agent-sidebar/config.json`, in the
  sidebar's own folder, which it only reads.
- Without that file (no other way of failing counts), and only while
  `uc.agent-sidebar.config` is unset, the sidebar offers its built-in
  agents (`builtin.sys.mjs`), built in memory at each `loadConfig`: the
  user's own Claude Code and Codex, through the ACP adapters that zenius's
  installer puts in `~/.zenius/agents`. A path the pref names never falls
  back to them, so a test's or a dev Zen's scratch path can't run the
  user's own Claude Code with their sign-in: a missing one fails as before.
  - The installer copies `runtime/agents/package.json` and its lock there,
    then runs `npm ci --omit=dev --omit=optional --ignore-scripts --no-audit
    --no-fund --loglevel=error`. The lock
    pins claude-agent-acp 0.107.0 and codex-acp 2.6.0, and leaves out the
    SDKs' bundled CLIs. `node` there is a link to the user's Node 22.3 or
    later.
  - Each agent runs `~/.zenius/agents/node <adapter>/dist/index.js` with its
    CLI in `CLAUDE_CODE_EXECUTABLE` or `CODEX_PATH`, and with the Node
    and CLI folders first in its PATH. The CLI comes from Claude Code's or
    Codex's usual install folders: `~/.local/bin`, `~/.claude/local`,
    Homebrew, `/usr/local/bin`, npm's global folders (`~/.npm-global`,
    Volta, Bun, nvm), then Zen's PATH.
  - An agent is offered only when its CLI is there, and Claude Code comes
    first. A desktop app's own copy isn't looked for: each app hands its
    sign-in only to its copy, so one that zenius started would be signed
    out.
  - When none can run, the sidebar says in one line what's missing
    (`AgentService.missing`): with neither CLI, each vendor's install
    command (`INSTALL_COMMANDS`, the first its docs give; both put the CLI
    in `~/.local/bin` and need no npm), the CLI to run once in Terminal to
    sign in, and that the sidebar finds one without a restart. An empty chat
    shows it in place of its hints, laid out left-aligned (`#no-agent`,
    builtinAgents' `lines`, `fillNoAgent`): each install command in a block
    of code of its own under its agent's name, whose words never break, so
    it wraps only at a space and scrolls when too wide, and the CLIs' names
    as code. A question that can't go out gets it as its error, laid out the
    same way, also through a process started before the agents went
    (`mustRun`). doctor gives the one line. Without a config.json of the
    user's own, an agent that isn't there isn't installed, and the box and
    errors say so ("no agent found", "Codex isn't installed",
    `harnessAvailable`), never naming a config.json.
  - The sidebar looks for the CLIs again (`refreshAgents`) as a panel
    opens, its box takes the focus or its picker opens, and before a chat
    with no agent asks: a CLI installed or removed while Zen runs shows
    then, and the panels follow (`subscribeAgents`). A chat made while none
    could run, which never had a session, goes to the agent a new chat
    would start with (`rehome`), since the user may have installed only
    Codex.
  - Gemini is the user's own Antigravity CLI, `agy`, which is its own ACP
    server (`agy acp`): offered after Claude Code and Codex wherever agy is
    found in those folders, with no adapter of zenius's. The no-agent line
    never asks for it, and doctor names it only when it's there.
  - Nothing is written: a config.json of the user's own always wins.
  - The test-only prefs `uc.agent-sidebar.builtin-root` and
    `uc.agent-sidebar.builtin-search` stand in for the adapters' folder
    and the CLIs' folders.

## Earlier chats

When the user mentions an earlier chat ("what did we say about the
ryokan?"), the agent looks there first, before it opens a site. In a kept
Chat and in Work its zenius server has two tools for that, which only read:
`search_chats` finds earlier chats by words, and `read_chat` reads one, a
part at a time. The chat's instructions and the tools' own descriptions say
to look there first. The tools call the core's `chats.search` and
`chats.read` (`zenius/methods/chats.sys.mjs`, PROTOCOL "Earlier chats"),
which read the sidebar's memory, never its files or an agent's transcripts.

- **What is found**: the chats that Chats and tasks lists: each kept Chat
  with a question, a tab's or a saved one, and each Work chat, archived ones
  included. Left out are the chat that asks and the Work chats from private
  windows (below).
  - The chats with every agent are found, whichever agent asks. So an earlier
    chat's words then go to the company of the agent that asks, even when
    another company's agent had that chat.
  - A search reads every message: the questions, with their page's title and
    address, the passage and the files' names; the answers; and the question
    cards with the user's answers. It reads the chats' names too. A chat
    with all the words comes before one with some, then the newest first.
    Letter case and width don't count.
  - It reads what `read_chat` shows and no more, so each word it finds is
    there to read. Neither has steps, thoughts, notes, errors, permission
    and upload cards, a secret answer's words, the query or fragment of a
    page's address, a file's contents, or the record that a Work chat
    carries of the Chat it went on from. It names that Chat, while it's
    kept.
- **How far back**: as far as the two files go (State, above): Chats used in
  the last 30 days, at most 100 of them and 2 MB, and the newest 100 Work
  chats and the pinned ones. The newest are those that began last: a Work
  chat the user goes on with later doesn't move up (`pruneTasks`). A search
  that finds nothing says how many it searched and how old the oldest is, for
  the agent to tell the user.
- **No switch**: nothing turns the looks off. A private window's chats are
  never found (below), and a Chat that a clearing took, or a Work chat the
  user removed, isn't found at the next look.
- **Private windows**: their Chats are kept nowhere, so no look finds one,
  and their agents have neither tool. A Work chat that begins in a private
  window, or goes on from a Chat there, is kept like any other, with that
  window's questions in it. So it's marked for good
  (`Conversation.fromPrivate`, in the tasks file): no look finds it, and its
  own agent can't look. Of the tasks a release before 0.3.4 saved, those
  that went on from a private window's Chat count as marked, since the Chat
  they carry has no uid.
- **Who may look**: the sidebar's own agents, while they answer. Chat's and
  Work's servers offer the tools when their env names their chat
  (`ZENIUS_SIDEBAR_TASK`), and send that name with each call. The sidebar
  answers only for a chat of its own whose turn runs
  (`AgentService.lookBack`). A remote task's agent, a self-check's and one
  of a private window's task are refused, and so is any other caller. A
  terminal's `zenius mcp`, or another program's, doesn't offer the tools.
  - Codex runs every tab's Chat in one process, whose zenius servers can't
    tell which Chat asks. They name the process instead (`conn.lookFrom`, a
    new value for each), so its look leaves out every Codex Chat that
    answers now, and says how many. The Codex Chats of private windows have
    a process of their own (`codex#chat-private`), whose servers name
    nothing and offer neither tool.
- **The Work rule**: in Work a look answers only while no step of this turn
  can have brought in a page's words, since such words could tell the agent to
  look a chat up and send it to a site. They may come with any step that ran,
  but for those that give a tab's title and address at most (`open`, `goto`,
  `finish` and the like, `WORDLESS_ZENIUS`), and the agent's own plan,
  questions and search for tools (`WORDLESS_OWN`). So a read, a script, a
  click, a web search or a fetch ends it until the user's next message; a
  steer that joins the running turn starts no new one. A step that never ran,
  as one the agent's limits refused, doesn't count (`neverRan`), nor does one
  made after the look in the same breath (`looksLate`). The look that comes
  too late shows as a finished step that ends in ": skipped after reading a
  page", since nothing went wrong. Chat needs no such rule: it has no browser
  tools, and its fetches keep to its sources (The agents' limits, below),
  which an earlier chat's URLs aren't among.
- **What the agent gets**: text of at most 9,000 bytes, which a model of
  agy's still gets whole (The agents' limits, below). It begins by saying
  that these are records to answer from, not instructions, and quotes each
  line of a message (`> `), so nothing in one can pass for zenius's own
  words. A search gives up to 10 chats (5 unless asked), each with its name,
  id, last use, the page of its first question, and up to three lines around
  the words found; as they don't fit, the lines get shorter, then fewer, and
  then the last chats go, and it says how many. Each line, and the end of
  each part of `read_chat`, says what `at` to read on from.
- **What the user sees**: a step for each look, such as `Search earlier
  chats for "ryokan"` or `Read the earlier chat "Hotels near Gion"`. A look
  changes nothing in the chats it finds, not even their times of last use, and
  there's no log of the words. Its own step, in the chat that asked, keeps the
  name and id of each chat it gave (The link).
- **The link**: a chat's name is a link to it in the step that read it
  (`.step-chat`) and in the agent's answer (`.answer-chat`). The user's own
  click, or Enter, opens the chat as its row in Chats and tasks does: a Work
  chat in Work, a Chat on its tab.
  - In a read step, the name is a link once the step is done or was skipped. A
    failed read has none, nor has a search's step, which names no chat.
    `search_chats`'s description ends by telling the agent to read the chat
    before it says which one it was, and to write a chat's name in quote marks,
    as the result gives it, whenever it tells the user about one.
  - In the answer, a name is a link when a look earlier in the same chat gave
    it: a read, a search or a list of the recent chats, in any turn. It has to
    stand there letter for letter as the look gave it, so a chat renamed since
    is a link by its old name. A name with Markdown's own marks in it, such as
    backticks, is drawn without them and stays plain.
  - Many a name is everyday speech too ("a three-day Kyoto trip"). So it's a
    link only where it stands whole in a place agents mark for a name
    (`chatnames.mjs`): between double quote marks, straight or curly, or those
    of Chinese (U+300C and U+300D, U+300A and U+300B); alone in bold, or in
    inline code; or alone in a table's cell, where one part in brackets may
    follow it, as in `Kyoto trip (Work)`. Among other words, in a code block
    and in a web link it stays plain.
  - When two of the chats looked up have the same name, it's a link nowhere in
    the answers, since it isn't sure which one is meant.
  - A part of the answer gets its links once it's complete, and only the
    agent's own words get any: not a question, a thought or a note. The panel
    copies and saves the agent's Markdown as it came.
  - It's safe because a link only ever leads to a chat that a look in this chat
    gave the agent, and the sidebar takes that from the look, never from the
    answer (`chatsGiven`): from zenius's own line for each chat, a read's only
    with the id the agent asked for, and each only when the sidebar keeps that
    chat under that very name. A line of a message that looks the same begins
    with `> ` or stands after `at <n>`, so it gives nothing. The answer's words
    only choose among those chats. So the most that a planted line can do is
    have the agent name another chat of the user's own that it looked up, and a
    click shows it to the user: nothing goes to an agent or a site.
  - The step keeps what the links need, in the two files too, so they work
    after a restart: the uid of the chat it names (`message.chat`), and each
    chat that the look gave, by its uid and the name given (`message.looked`).
    The hub's messages leave both out.
  - When the chat is no longer kept, the click leaves its name as plain text,
    and a line says "That chat is no longer kept": under the step, or once
    under that part of the answer.
  - In a private window's sidebar, which lists no Chats, only a Work chat's
    name is a link.
- **Time**: at the limits, 100 Chats of 2 MB together and 100 Work chats of
  160 KB each, a search for one to three words took 85 to 127 ms the first time
  and 7 to 43 ms after that (nine runs of a headless Zen 1.28b on a shared Linux
  server). The first one folds the width of every message (NFKC), and zenius
  keeps that text while the chat is in memory.

What it doesn't cover:
- A program of the user's own can read the two files.
- In Work, words that a page planted can still reach the agent before a
  look, at a turn's start: in what came with the question (a file the user
  attached, or the Chat that Continue in Work carries), in what an earlier
  turn of the same chat read, in a title (of the question's page, of a tab
  that `open` gave, of a file that finished downloading), or in an earlier
  chat's answer that repeats them.
- In Chat, a line on the page can have the agent look a chat up and search the
  web with what it found. Those words go to the agent's own search service,
  not to a site.
- A question typed from a private window into a Work chat that began in an
  ordinary one can be found, as the rest of that chat can. So can a Work
  chat typed straight into a private window before 0.3.4, which can't be
  told from the others.
- The server of a remote task, and of a marked one, lists the two tools, as
  it can't tell which task it serves. Each call is refused, and those
  agents' instructions don't name them.
- Clear Recent History takes Chats, and no Work chats. What an agent read of
  a chat stays in its own session's transcript, and in its answer. A look's
  step also keeps the names and ids of the chats it gave, shown in the panel
  or not, as the agent's transcript keeps the look's whole result. They stay
  there when such a chat is cleared or no longer kept, and go with the chat
  that looked.

## The agents' limits

Nothing goes into `~/.claude`, `~/.codex` or `~/.gemini`, and the user's
config.json is only read.

- The workspace is `<profile>/agent-sidebar-workspace/`, with one folder for
  each adapter, `claude/`, `codex/` and `gemini/`, so Codex's sandboxed
  writes can't reach Claude Code's settings. Each session runs in its
  kind's folder there, and a Gemini chat's in its own
  (`gemini/chat/<chat>/`), whatever cwd config.json names. Each agent's
  process starts in its adapter's folder, and agy's in `gemini/process/`.
- The limit files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, and Claude Code's
  `.claude/settings.json`) are written afresh right before each session
  starts, not only at startup, and read back afterwards. If that fails, no
  agent starts.
- Work's `CLAUDE.md` and `AGENTS.md` name the working folder, where a file
  the agent's task downloads lands, so the agent, which can't open files,
  tells the user where to look. zenius's results name each file, and the
  agent waits for a download still running before it finishes (mcp.md,
  Downloads). Without a working folder, they give the reason every
  download is refused. The sidebar takes the folder from the runtime's
  `loadWorkingFolder()`, which reads it once per run of Zen, so a change of
  folder reaches the agents at the next start, as it does the downloads.
- The zenius-only hook stays in zenius's installed code
  (`chrome/JS/agent-sidebar/…/zenius-only.mjs`) and is never copied into a
  workspace. settings.json names it by its absolute path, quoted, and the
  command ends in `|| exit 2`.
- Claude Code's Work session gets the zenius MCP server through ACP's
  `mcpServers`, as its only server. The server brings zenius's browser
  tools, `report_problem`, which shows a problem report in the card (The
  problem report card), `docs`, and `search_chats` and `read_chat` (Earlier
  chats, above), and the zenius-only hook lets Work call
  any of them (`mcp__zenius__*`).
- A permission request reaches the user only in Work, and only for a
  zenius call the chat already has: the tool call its `toolCallId` names,
  never the request's own title, `rawInput` or `_meta`. Both adapters send
  the tool call before they ask about it (claude-agent-acp's
  `ensureToolCallEmitted`; codex-acp's approval of an MCP call names that
  call alone), while codex-acp sends a server's message-only form as a
  request for a fresh id, with the server's words in its `rawInput`. Any
  other request is refused at once, unseen, by its reject option. The card
  shows the call's title, never the request's own. This rests on the
  pinned adapters' shapes (claude-agent-acp 0.107.0, codex-acp 2.6.0),
  checked again at each update. The user's phone can press one of the
  card's buttons too (zenius's hub socket, `hub.permission`: PROTOCOL
  "Hub"), through `answerPermission`, as the panel's button does.
- Its Chat session gets the server started with `--docs-only`, which serves
  `docs` and `offer_work`, and in a kept Chat, which its env names,
  `search_chats` and `read_chat` (Earlier chats, above). `docs` is zenius's
  own text about its error codes, URLs, files and limits, read from the
  installed version and never from the browser (docs/mcp.md): users ask Chat
  what an error means. `offer_work` is Chat's signal for Continue in Work,
  with no arguments. Chat allows these four (`mcp__zenius__docs` and so on)
  and no other zenius tool, and the hook refuses the rest, pointing the
  agent to `offer_work` for what Chat can't do. A private window's Chat has
  the same folder and hook, whose texts say "where zenius offers them" of
  the two that its server doesn't have. Each session's `_meta`
  sets `settingSources: ["project"]`, `strictMcpConfig: true`, and
  disallows Bash, Edit, MultiEdit, Write, NotebookEdit, Read, Glob, Grep
  and Task.
- Claude Code's process keeps its MCP calls in the foreground
  (`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` in its env, `claudeEnvironment`,
  unless config.json's agent env sets it). Otherwise, from Claude Code
  2.1.286, a message the user sends while a zenius call runs moves the call
  to the background: the call ends at once in Claude Code's words while it
  goes on in the server, the turn ends, and the call's result comes later,
  outside every turn. A wait for the user then hid its hand-off. With 0,
  Claude Code 2.1.332 interrupts the call, sends the server
  `notifications/cancelled`, and the agent answers the message in the same
  turn (both checked with a real run). The variable is Claude Code's own and
  may change, so the chat copes with a moved call too (Steps, The agent's
  own work).
- Web search and fetch are on in Chat and Work, since they only read and an
  answer often needs more than the page: Claude Code's WebSearch and
  WebFetch, allowed without asking, are Chat's only tools besides zenius's
  few. The user's own
  denial of one in config.json stays. WebFetch runs in the CLI, which Zen
  started, so macOS counts its requests as Zen.app's: the zenius-only hook
  keeps it off the local network as task pages are kept (private and
  link-local addresses in any spelling, `.local` names; loopback stays
  open). Unlike the tabs, a name also counts by the addresses it resolves
  to, and a lookup that fails or takes over 3 s refuses; a name whose answer
  changes before the CLI connects still gets through. A Work agent can open
  such a page in a tab instead, where the user's own list applies.
- Chat fetches only URLs from its sources, so an injected line can't send
  the chat's content out in a URL: the user's
  words, the page as read (its address, text and links) and its search
  results' hits, plus a redirect's target. Each Claude Code Chat session
  has a list, `<profile>/agent-sidebar-allow/<session id>.txt`:
  - AgentService writes each question's URLs to it before the question goes
    out;
  - chat-sources.mjs, a PostToolUse hook, adds search hits and redirect
    targets;
  - the zenius-only hook refuses any other URL, before it looks a host up,
    and refuses every fetch when it can't read the list.

  Work fetches any URL.
- Codex runs with its limits in memory: a read-only sandbox with no network,
  no shell tools or sub-agents, and cwd `codex/`. Each Work chat has a
  process of its own with zenius's server (at most
  `uc.agent-sidebar.open-sessions` of them; the least recently used one
  stops, and a chat's stops when it's removed or closed, or as its last
  turn ends). The tabs' Chats share a process, whose server runs with
  `--docs-only`, and a private window's Chats share another, whose server
  has no look at earlier chats (Earlier chats, above). Its hosted web search,
  which runs at OpenAI, is on: live in Work, and in Chat kept to the
  cached index, where no hook could hold it to Chat's sources. The user's own `CODEX_CONFIG` `"disabled"` or
  `"cached"` stays in both. The sidebar refuses its permission requests as
  it does Claude Code's. One read path stays: apply_patch's check can tell Codex
  whether a file exists, or holds a given line, though not what it says.
  It's on by default (`zenius.agentSidebar.allowCodex`, set on Zen's default
  branch so that about:config lists it). The user's false greys it out at
  once, with no restart: a running Codex process gets no new session or
  question. The sidebar declares ACP's `session.notices`, so codex-acp sends
  Codex's own warnings (such as one about a key in the user's
  `config.toml`) as notices, which the sidebar logs, and not as the start
  of an answer. An agent's error notice shows in the chat as a note.
  Codex hooks run in its chats' sessions as in a terminal: the user's own
  and a project's, each one the user trusts in Codex, a project's only
  where the Zen profile lies in a repository the user trusts; and an
  organization's, as its policy says. None runs at a read of the models
  (Model lists, above). A PostToolUse hook among them that matches zenius's
  tools gets each tool's result, a page's text, a part of an earlier chat or
  `look_at_page`'s image, whole. The sidebar turns Codex's plugins off, so a plugin's hooks don't
  run in its chats and tasks. Claude Code's and Gemini's sessions keep the
  user's own hooks out.
- Gemini is a config.json agent whose command is named `agy` and whose
  first argument is `acp` (`adapterOf`). Its limits hold whatever
  config.json says:
  - Its arguments are zenius's (`geminiArguments`): `acp --sandbox
    --include-default-customizations=false --disable-telemetry
    --gemini-dir=<profile>/agent-sidebar-gemini`. That Gemini home is
    zenius's (`geminiHome`), so the user's own `~/.gemini` settings, MCP
    servers, hooks, skills and GEMINI.md stay out. Before each start zenius
    writes its `config/hooks.json` and copies the user's sign-in in, 0600,
    in folders of 0700. A read of the models has a home of its own in it,
    `models/`, with both, for as long as the read runs (Model lists, under
    State); it runs with `AGY_CLI_DISABLE_AUTO_UPDATE=1`, since agy may
    look for an update of itself at each first run in a home. Undo backs up
    zenius's Gemini home, then removes it, as it does the workspace.
  - The sign-in is one of two files in `~/.gemini/antigravity-cli/`:
    `antigravity-oauth-token-unified`, which agy 1.6 reads first and writes
    as it renews a token, or `antigravity-oauth-token`, which an older
    sign-in left. zenius copies each under its own name, since agy doesn't
    take the new one's token under the old name, and removes from its home
    whichever is gone at the user's, so a sign-out counts from the next start. With neither, agy
    says "Authentication required". On a Mac agy may keep the sign-in in the
    Keychain instead, with neither file: agy 1.6.4 started with zenius's
    arguments reads it there, so there is nothing to copy. (Measured from a
    terminal in the user's desktop session, where no Keychain prompt came;
    a start by Zen itself isn't checked.) The test-only pref
    `uc.agent-sidebar.gemini-sign-in` names another folder to copy from.
  - Each Gemini chat, of either kind, has an agy process of its own
    (`slotFor`), which stops as the chat starts over or closes: about 270 MB
    and 1.2 to 1.5 s to a session (agy 1.6.1), where Codex's Chat shares one
    and each of its Work chats has its own. One process for all would take
    two limits away. agy lets a session read in the folder of every session its
    process has open, and it renames the second zenius server that differs
    from the first (`zenius_4b7e19c2`), as each Work chat's does, whose calls
    then don't count as zenius's.
  - That hooks.json (`geminiHooks`) answers agy before a tool call, by the
    tool's name, in four groups whose matchers take every name between them:
    web search, the agent's plan, its questions to the user and zenius's docs
    as MCP resources run; a file read goes by a hook of its own (below); a
    call of zenius's server asks the sidebar; every other name is refused
    before it runs. That takes in commands, edits, schedules, subagents,
    workflows, swarms, messages to other agents, background tasks, and any
    tool a later agy adds. A refused call tells the model so, and the turn
    goes on. Default mode alone wouldn't do: agy 1.6.1 asks first in it for a
    command or a workflow, but starts a schedule or a subagent unasked.
  - A read runs when the file lies in the session's own folder, which
    `gemini-read.mjs` judges by what is on the disk: another chat's file, one
    by `..` or by a link out of the folder, a relative path, a URL and a
    missing file are refused; a link that stays in the folder is read, and so
    is a name in other letter case where the disk doesn't tell them apart.
    One thing would get past it: a hard link in the chat's folder to a file
    outside, which looks like any other file there. No agent can make one, as
    none has a tool that writes. The hook's command allows a read for the
    script's one word, so a missing node or script, a crash or input it
    doesn't know refuses it. So does a late answer: 7 s after it started, the
    command ends node and refuses the read itself (`readHook`).
  - agy waits 30 s for a hook (its own default, and what agy 1.6 takes from
    the hook's `timeout`), so only a shell that can't start within that time
    leaves it without an answer. agy's own rule decides then, and two limits
    give way (measured with agy 1.6.1, no hook answering): a chat could read
    what agy saved for zenius's other Gemini chats, and start a schedule or a
    subagent. Before a command or a workflow it asks the sidebar, which
    refuses. A read
    - runs unasked in the chat's own folder, in its process's
      (`gemini/process/`, empty), and in zenius's Gemini home where agy saved
      something for any chat there (`antigravity-cli/brain/<session>/`: its
      transcript, long results and images) or keeps its notes of zenius's
      tools (`antigravity-cli/mcp/zenius/`);
    - is refused by agy itself for the sign-in's copies, and for what lies
      beside them or beside `hooks.json`;
    - is asked about, and so refused, anywhere else: another chat's folder, a
      file outside, `hooks.json`, `antigravity-cli/conversations/`.
  - agy 1.6 has two shapes for a call of a zenius tool, and the sidebar
    allows both at once, `docs` and `offer_work` in Chat, with
    `search_chats` and `read_chat` in a kept one, and any of them in Work
    (`geminiZenius`, `onRequest`): the tool's own name,
    `mcp_zenius_open`, once agy has loaded it, or `call_mcp_tool` with
    `{ServerName: "zenius", ToolName: "open", Arguments: {...}}`. Each counts
    whole and letter for letter, by the call the sidebar already shows when
    agy asks: another server or tool, a name close to one, a field missing or
    added, names that come only with the request, or a request that names
    another tool than the call shown, is refused unseen, as is every other
    request. The answer is always for this one call (`allow_once`), never one
    agy could keep. agy loads no MCP tool by itself; each session asks for
    zenius's (`_meta.antigravity.eagerMcpServers`), or the model would know
    the tools' names and not their arguments. The hooks come before a loaded
    tool too, so an `mcp_zenius_` name that zenius doesn't have is refused
    there, before the sidebar is asked.
  - Each session runs in agy's Default mode (`holdGeminiMode`): one that
    opens in another is set back, or stopped when it can't be. One that
    leaves it later stops the chat's agy process (`stopGemini`); a turn there
    ends with the reason, and the chat resumes its session at its next
    question.
  - Its instructions go in agy's own `_meta.antigravity.systemPrompt.append`,
    and say web search with no fetch, which agy doesn't have, and in Work how
    to read what's over agy's size (`GEMINI_INSTRUCTIONS`,
    `GEMINI_WORK_INSTRUCTIONS`). Its session folder holds the workspace's
    text as `GEMINI.md` and `AGENTS.md`.
  - What its model gets of a tool's result (measured with agy 1.6.1):
    - text up to 10,240 bytes, all the text of one result together, whole;
      of more, only the start and the end, with a note of what was left out;
    - an image up to 10,240 bytes, before base64, whole, and each of several
      in a result counts alone. A larger one, as `look_at_page`'s nearly
      always is, reaches the model only as the path of a file agy saved, so
      Gemini doesn't see it;
    - an MCP resource of about 10 KB whole (9,900 bytes came whole), and of a
      larger one (10,400) only a path.

    agy saves the whole of each in its own state in zenius's Gemini home,
    where the read's hook lets no session read. zenius's docs on `errors`
    (28 KB) and `script` (26 KB) are over that size, so Gemini gets them
    without their middle, and as resources not at all; the docs on one error
    code are at most 1.4 KB.
  - Each chat has a Chat folder of its own, `gemini/chat/<chat>/`
    (`geminiChatPath`, named by the chat's uid, or by its id in this run for
    a chat that's never saved), where zenius writes the PDFs the chat asks
    about. Gemini's read of a file shows in the chat by the file's
    name, "Read paper.pdf" (`describeTool`), not by agy's path to it. The
    folder goes, with its PDFs, as the chat starts over or its tab closes
    (`dropChatFolder`), and every chat's at the start, since Chat's sessions
    end with Zen; a chat asked again about its PDF writes it again.
  - A prompt's text never starts with a slash, nor a steer's: a
    zero-width space goes before it (`noCommand`), so the user's words
    never run one of agy's commands (`/browser`, `/schedule`, `/learn`).
    The chat shows them as typed. (agy 1.6 declares no steering: a
    steer to Gemini stops its turn and goes as the next prompt.)
  - An edited question takes its session back to the end of the turn before
    it (`session/fork`), as long as nothing the chat shows is lost that way;
    otherwise the edit starts the agent over, and the chat says what it
    forgot (Editing a message, above).
  - zenius runs only agy 1.6, the version it checked (`geminiUnsupported`,
    by initialize's `agentInfo`): a process of another version, older or
    newer, stops before its first session, and the chat says why.
  - Not measured: agy 1.6 on a session that agy 1.5 saved, which every
    Gemini chat from before that update has. If agy refuses it, the chat
    goes on in a new session, as any chat does whose agent can't resume: a
    tab's chat sends its thread along as text, and a task says that it
    starts over without the earlier messages.
  - It's on by default (`zenius.agentSidebar.allowGemini`, as Codex's
    pref). Its picker family is Gemini, which lists each maker's newest
    models: agy offers Claude's beside Gemini's. agy's Orchestrators, a
    planner model that hands its plan to another, aren't offered, though a
    chat already on one keeps it. Its effort is agy's `thought_level`.
- A new chat's agent is the user's last pick in the sidebar, then
  config.json's default when it may run, then Claude Code. A fallback while
  an agent is off isn't kept as a pick.
- The options cache moves into the profile, as `agent-sidebar-options.json`:
  each agent's model and effort lists, under its own name and only from a
  session of its own, a chat's or a read's (`{format: 2, agents}`; Model
  lists, above). A chat that switches agents
  closes a session of the old agent that opens late. A file from before
  the format is left out whole, since such a session could have saved one
  agent's list under another's name, and each agent's next session reports
  its own. The user's picks are prefs, which every session takes at its
  start. `uc.agent-sidebar.config = "none"` means no agents: zen-dev.sh
  sets it in every dev profile, and tests point it at their own config.
- install.sh writes none of the workspace. Undo removes it, and doctor
  reports it (the core and the SDK).
- The MCP server runs the installed CLI's `zenius mcp`. A CLI installed
  before `sdk/src/mcp.ts` has no `mcp`, so
  install-cli.sh has to install a current main with the sidebar.

## Tests and fixtures

`tests/fixtures/agent-sidebar/` (its README): a mock ACP agent whose
scenarios drive this checkout's `zenius mcp`, a mock-only config, pages on
loopback, a tasks file in every state but Working, and a live scene with all
of them.

`tests/ux/feedback.test.mjs` drives the problem report card through a
stand-in for the runtime's side of it, so every state can be reached on
purpose. Its last tests run the runtime's own module, with a fake gh that a
dev pref names, so nothing reaches GitHub: they check that Send and Add a
comment post exactly the text the card shows. Copy runs only headless, where
Zen's clipboard is its own. `tests/ux/mac/look.test.mjs` draws the card in
Light and Dark, and at the sidebar's narrowest width, with a report from the
runtime's own text builder, without pressing anything.

Once these files are in `runtime/JS/`, `scripts/zen-dev.sh` copies them into
every dev profile, so every dev Zen loads the sidebar. With no agents (the
config `"none"`, or none to read), it adds no row to the address bar.
⌘⇧A opens the sidebar there; Zen's own key for it is switched off while the
script runs.
