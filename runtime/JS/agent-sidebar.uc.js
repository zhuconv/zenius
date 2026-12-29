// ==UserScript==
// @name           Agent Sidebar
// @description    Select text, press Cmd+Shift+A, and ask your local Codex or Claude Code about it in a sidebar that sees the page.
// @include        main
// @author         zhuconv
// zenius: agent-sidebar
// ==/UserScript==

/* Window side of the agent sidebar:
 *  - registers the sidebar panel (agent-sidebar/panel.html) and the shortcut;
 *  - gives each tab its own conversation in AgentService (Chat mode);
 *  - keeps which task this window's Work mode shows, and starts work chats:
 *    the address bar's '>' (agent-urlbar calls AgentSidebar.sys.mjs's
 *    startWorkChat, which comes here) and '+ New task';
 *  - draws the directory of tasks (agent-sidebar/directory.sys.mjs) over the
 *    page;
 *  - Watch: shows a task's tabs in this window, with a pill over the page,
 *    and goes back to the user's tabs on ⌃Tab;
 *  - reads the selection and the page text from the tab when asked.
 * In Zen's little window none of this shows: the panel is registered there
 * but never shown, and the shortcut does nothing (LITTLE_WINDOW, below).
 * Prefs: uc.agent-sidebar.shortcut ("accel,shift+A"; Zen's own key for it is
 *        switched off while the script runs),
 *        uc.agent-sidebar.max-page-chars (120000),
 *        uc.agent-sidebar.default-question (what a selection or files sent
 *        with nothing typed ask; unset, a question in Zen's UI language);
 *        AgentService.sys.mjs reads the others.
 */
(function agentSidebar() {
  "use strict";
  if (window.ucAgentSidebar) {
    return;
  }
  // No sidebar in a window whose toolbar isn't visible: a site's popup (a
  // sign-in window) or another window opened as one. fx-autoconfig takes such
  // a window for a dialog and runs this script at its first DOMContentLoaded
  // (boot.sys.mjs, isDialoglike: this same test), before the browser makes
  // gBrowser, so the start threw there every time. A popup has no room for
  // the panel anyway. Nothing is registered for it, and it has no
  // zeniusSidebarStart: doctor counts the windows that have a sidebar.
  if (!window.toolbar?.visible) {
    return;
  }
  // The start pushes a cleanup for each thing it sets up, as it sets it up,
  // so a cleanup refers only to what exists by then. They all run, last
  // first, on every way out: the window's unload, uninit, and a start that
  // throws midway. What the start gave a service that outlives the window
  // (AgentService's task listeners: the arrival card's, the directory's)
  // held every closed window before, a ghost window, and a popup's failed
  // start left all of it.
  const cleanups = [];
  /** @param {"unload"|"uninit"|"failed"} why */
  function end(why) {
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        cleanup(why);
      } catch (e) {
        console.error("[agent-sidebar]", e);
      }
    }
  }
  // zenius's doctor learns how each window's sidebar started (the UI's
  // ui.sidebarStatus, agreed with the SDK): its error, if the start threw.
  // A property of the window, not a call into zenius: the sidebar loads no
  // zenius module at its start, which I4 counts. A sidebar script that isn't
  // zenius's never sets it.
  let error = null;
  try {
    startSidebar();
  } catch (e) {
    error = String(e?.message ?? e);
    console.error("[agent-sidebar]", e);
    end("failed");
  }
  window.zeniusSidebarStart = Object.freeze({ error });

  function startSidebar() {
    const SCRIPT_URL = Components.stack.filename.split(" -> ").pop();
    const BASE = SCRIPT_URL.slice(0, SCRIPT_URL.lastIndexOf("/") + 1) + "agent-sidebar/";
    const { AgentService, pageAddress, pageTitle, remoteSource, USER_SEND } = ChromeUtils.importESModule(BASE + "AgentService.sys.mjs");
    AgentService.init(BASE);
    const { Directory } = ChromeUtils.importESModule(BASE + "directory.sys.mjs");
    const { registerSidebar, unregisterSidebar } = ChromeUtils.importESModule(BASE + "AgentSidebar.sys.mjs");
    const { readPage } = ChromeUtils.importESModule(BASE + "AgentSidebarParent.sys.mjs");
    // Before anything is registered: whatever the start sets up goes when
    // the window does.
    listen(window, "unload", onUnload);

    // Zen's little window (1.25), a small window for opening a link or an
    // address quickly, never shows the panel, the user's call: there every
    // way into it does nothing, as Zen's own sidebar commands do nothing
    // there (from Zen 1.27 the browser keeps no sidebar state there either:
    // SidebarController.inSingleTabWindow). Zen marks the window's root
    // before the window loads (ZenPreloadedScripts.js;
    // ZenLittleWindow.isLittleWindow reads the same mark), and the mark stays
    // for the window's life: its tab goes to a regular window as the little
    // window closes. A Zen without little windows never sets it.
    const LITTLE_WINDOW = document.documentElement.hasAttribute("zen-little-window");

    const PANEL = "viewAgentSidebar";
    const ACTOR = "AgentSidebar";
    const PREF_SHORTCUT = "uc.agent-sidebar.shortcut";
    const PREF_MAX_CHARS = "uc.agent-sidebar.max-page-chars";
    // How long a question waits for the page's text, by kind: a page that
    // never finishes (a PDF that never loads) can't hold it up. The pref, in
    // ms, is for tests.
    const READ_TIMEOUT_MS = { html: 5000, pdf: 30000 };
    const PREF_READ_TIMEOUT = "uc.agent-sidebar.page-read-timeout";
    const PREF_PLACED = "uc.agent-sidebar.placed-right";
    // The panel's width as the user last dragged it (px), and the first one.
    const PREF_WIDTH = "uc.agent-sidebar.width";
    const PANEL_WIDTH = 420;
    // Narrower than any sidebar Zen allows: not a width the user chose.
    const MIN_KEPT_WIDTH = 120;
    // How long a remote task's arrival card stays (ms); the pref is for tests.
    const ARRIVAL_MS = 10000;
    const PREF_ARRIVAL_MS = "uc.agent-sidebar.arrival-ms";
    // A remote task restored at startup, or older than this, arrives quietly.
    const ARRIVAL_FRESH_MS = 30000;
    const STYLE = `data:text/css,${encodeURIComponent(
      [
        // The panel draws its own header, so hide the sidebar's while it is open.
        "#sidebar-box[agent-sidebar] #sidebar-header { display: none !important; }",
        // The page and the panel sit one --zen-element-separation apart, as two
        // panes of a Zen split do (--zen-split-row-gap). Zen's margins on the
        // splitter leave 4 px plus the splitter's width there, whatever the
        // separation, and Firefox pads the box's start (var(--space-small),
        // inline). So the splitter takes back the tabbox's gap on one side and
        // its own width, and the panel fills the box.
        "#sidebar-box[agent-sidebar] ~ #sidebar-splitter { margin-inline: calc((var(--splitter-width, 2px) + var(--zen-element-separation)) / -2) !important; }",
        // In a split, each pane keeps a margin of --zen-split-row-gap on the
        // window's outer side, and Zen pulls the panes out by
        // --zen-split-column-gap to take back the last pane's. Zen 1.25 pulls
        // the whole tabbox (its margin-right), which took a box on the right
        // past the window's edge; Zen 1.27 pulls only the tab panels, which
        // put the last pane under the box. With the box on the right
        // ([sidebar-positionend]), cancel the tabbox's pull and pull the
        // panels by exactly the panes' margin: the last pane then ends where
        // the page does outside a split, the splitter's rule above holds, and
        // the box stays where it is outside a split.
        "#tabbrowser-tabbox[zen-split-view='true']:has(> #sidebar-box[agent-sidebar][sidebar-positionend]) { margin-right: 0 !important; }",
        // Its weight (1,2,0, the attribute named twice) puts it above Zen
        // 1.27's pull (1,1,0) and below Zen 1.27's rule for its tabs on the
        // right (1,3,0): that rule moves the panes' margin to the window's
        // left and leaves the panels' right edge alone, so there the last pane
        // has no margin to take back. Zen 1.25 keeps the margin on the right
        // in either case.
        ":where(#tabbrowser-tabbox:has(> #sidebar-box[agent-sidebar][sidebar-positionend])) > #tabbrowser-tabpanels[zen-split-view][zen-split-view='true'] { margin-right: calc(-1 * var(--zen-split-row-gap)); }",
        "#sidebar-box[agent-sidebar] { padding: 0 !important; }",
        // One area, like the page's box beside it: the panel's background
        // (panel.css's --bg) edge to edge, with the page's corner and shadow
        // (Zen's rule for .browserSidebarContainer) in place of Zen's
        // sidebar's own (a radius 1.3 times larger, as a squircle).
        "#sidebar-box[agent-sidebar] { background-color: light-dark(#fbfbfc, #1f1f23) !important; }",
        ":root:not([zen-no-padding='true']) #sidebar-box[agent-sidebar] { corner-shape: round !important; border-radius: calc(var(--zen-native-inner-radius) / var(--zen-squircle-value)) !important; box-shadow: var(--zen-big-shadow) !important; }",
        ":root[zen-no-padding='true'] #sidebar-box[agent-sidebar] { border-radius: 0 !important; box-shadow: none !important; }",
      ].join("\n")
    )}`;

    // tab -> Conversation. A Map, not a WeakMap: Zen's gBrowser.tabs lists
    // only the shown Space's tabs, and the window's close (and tabOf) must
    // reach every tab's chat, in every Space.
    const conversations = new Map();
    const keeping = new WeakMap(); // conv -> stops keeping its id on its tab
    // A tab's chat is saved under an opaque id (AgentService.chatForTab),
    // which the tab keeps as a SessionStore value, so the chat comes back
    // with the tab after a restart or an update, and after Undo Close Tab:
    // an update's restart must lose no chat. The value holds the id and nothing
    // else. A private window's chats are never saved, and none comes back
    // there.
    const CHAT_VALUE = "zenius-chat";
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const keepChats = !PrivateBrowsingUtils.isWindowPrivate(window);
    let panel = null; // the open panel's API, set by panel.js
    let panelWaiters = [];
    // What the panel shows in this window: "chat", the selected tab's chat, or
    // "work", a task's (currentTask). A task stays while the user switches tabs.
    let mode = "chat";
    let currentTask = null;
    let draft = null; // '+ New task' before its first question: in no directory yet
    let directory = null;
    cleanups.push(() => {
      directory?.destroy();
      directory = null;
    });

    function conversationFor(tab) {
      let conv = conversations.get(tab);
      if (!conv) {
        if (!keepChats) {
          conv = AgentService.createConversation();
          conversations.set(tab, conv);
          return conv;
        }
        conv = AgentService.chatForTab(savedChatOf(tab));
        conversations.set(tab, conv);
        // A copy (a duplicated tab's) gets an id of its own. An empty chat
        // leaves the tab's id alone: the saved chats may not be read yet
        // (rebind brings that chat in when they are).
        if (conv.messages.length) {
          keepOnTab(tab, conv);
        }
        keeping.set(
          conv,
          conv.subscribe(change => {
            if (["add", "truncate", "reset"].includes(change.type)) {
              keepOnTab(tab, conv);
            }
          })
        );
      }
      return conv;
    }

    /**
     * The tab lets go of its chat (it closes, its window does, or a saved chat
     * takes its place). Its id stays on the tab, for Undo Close Tab and the
     * next start: forget() empties the chat, which mustn't reach keepOnTab.
     */
    function letGo(tab) {
      const conv = conversations.get(tab);
      if (!conv) {
        return;
      }
      conversations.delete(tab);
      keeping.get(conv)?.();
      keeping.delete(conv);
      AgentService.forget(conv);
    }

    /** The id of the saved chat `tab` keeps, or "". */
    function savedChatOf(tab) {
      try {
        return SessionStore.getCustomTabValue(tab, CHAT_VALUE) || "";
      } catch {
        return "";
      }
    }

    /** The tab keeps its chat's id once the chat has something to keep, and none for an empty one. */
    function keepOnTab(tab, conv) {
      const id = conv.messages.length ? conv.uid : "";
      if (savedChatOf(tab) === id) {
        return;
      }
      try {
        if (id) {
          SessionStore.setCustomTabValue(tab, CHAT_VALUE, id);
        } else {
          SessionStore.deleteCustomTabValue(tab, CHAT_VALUE);
        }
      } catch (e) {
        console.error("[agent-sidebar] could not keep the chat with its tab", e);
      }
    }

    /**
     * A tab that got its saved state after its chat was made (a tab restored
     * at the start, a duplicate, Undo Close Tab), or before the saved chats
     * were read: an empty chat makes way for the one the tab keeps.
     */
    function rebind(tab) {
      const conv = conversations.get(tab);
      const id = savedChatOf(tab);
      if (!conv || !id || id === conv.uid || conv.messages.length || conv.busy) {
        return;
      }
      letGo(tab);
      if (mode === "chat" && tab === gBrowser.selectedTab) {
        panel?.show(conversationFor(tab));
      }
    }

    /**
     * The earlier chat the selected tab's page offers back, for the panel's
     * empty Chat view, or null: only in Chat mode, in a window whose chats
     * are kept, while the tab's chat is empty.
     */
    function earlierChat() {
      if (!keepChats || mode !== "chat") {
        return null;
      }
      const tab = gBrowser.selectedTab;
      const conv = conversations.get(tab);
      if (conv?.messages.length || conv?.busy) {
        return null;
      }
      return AgentService.earlierChatFor(tab.linkedBrowser?.currentURI?.spec ?? "", heldChats());
    }

    /** The chats the directory lists (AgentService.chats); none in a window whose chats aren't kept. */
    function chats(query = "") {
      return keepChats ? AgentService.chats(query) : [];
    }

    /**
     * The browser windows whose chats are kept, this one first: none from a
     * private window, and never a private one, whose tabs the user's other
     * windows don't reach into.
     */
    function keptWindows() {
      if (!keepChats) {
        return [];
      }
      const others = [];
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        if (win !== window && !win.closed && !PrivateBrowsingUtils.isWindowPrivate(win)) {
          others.push(win);
        }
      }
      return [window, ...others];
    }

    /**
     * Every tab of `win`, in every Space: Zen's gBrowser.tabs lists the
     * shown Space's alone.
     */
    function allTabsOf(win) {
      const spaces = win.gZenWorkspaces;
      return [...((spaces?.workspaceEnabled ? spaces.allStoredTabs : win.gBrowser?.tabs) ?? [])];
    }

    /**
     * The tab that shows chat `uid`, else one that keeps it by its value (a
     * tab restored at the start and not shown since), in any Space of a
     * window whose chats are kept, this window's first: {win, tab}, else
     * null.
     */
    function chatTab(uid) {
      const windows = keptWindows();
      for (const win of windows) {
        for (const tab of allTabsOf(win)) {
          if (win.ucAgentSidebar?.chatOfTab?.(tab)?.uid === uid) {
            return { win, tab };
          }
        }
      }
      for (const win of windows) {
        for (const tab of allTabsOf(win)) {
          if (savedChatOf(tab) === uid) {
            return { win, tab };
          }
        }
      }
      return null;
    }

    /**
     * A chat's page (an http(s): or file: URL a question was asked on) in a
     * new tab here. A local file loads as one the user typed into the
     * address bar does; a web page as a link with no opener.
     */
    function addPageTab(url) {
      if (url.startsWith("file:")) {
        return gBrowser.addTab(url, { relatedToCurrent: true, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      }
      return gBrowser.addWebTab(url || "about:blank", { relatedToCurrent: true });
    }

    /** A chat's page in `tab`, its chat with it, loaded as addPageTab loads one. */
    function loadPage(tab, url) {
      const triggeringPrincipal = url.startsWith("file:")
        ? Services.scriptSecurityManager.getSystemPrincipal()
        : Services.scriptSecurityManager.createNullPrincipal({ userContextId: tab.userContextId ?? 0 });
      tab.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal });
    }

    /**
     * The chats tabs keep by their value, in every window and Space. A tab
     * restored at the start and not shown since has no conversation yet, but
     * its chat is its own: offered elsewhere, it would come back there and
     * leave the tab a copy.
     */
    function heldChats() {
      const held = new Set();
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        for (const tab of allTabsOf(win)) {
          const id = savedChatOf(tab);
          if (id) {
            held.add(id);
          }
        }
      }
      return held;
    }

    /**
     * Chat `uid` shows: its row in the directory, a chip on that row
     * (`question`, the question whose page the chip is), or the empty Chat
     * view's Open.
     *
     * A chat a tab shows or keeps, in any Space of this window or another
     * whose chats are kept: that tab is selected, its Space shown first, its
     * window's sidebar in Chat, and no copy is made. A chip takes that tab
     * to the chip's page, the chat with it.
     *
     * Else the saved chat comes back, as a restored tab's does: in place when
     * the selected tab is on a page it asked about (a chip's: on that very
     * page) and the tab's chat is empty, else on a new tab on its newest
     * question's web page (a chip's: its page). The tab keeps its id. A local
     * file opens only for a chip: a chat whose questions were on local files
     * alone comes back on an empty tab.
     *
     * Resolves to false when the chat is gone, the chip's question has no
     * page, and in a window whose chats aren't kept; else to whether a tab
     * shows the chat now.
     *
     * @param {string} uid
     * @param {{question?: number|null}} [options]
     * @returns {Promise<boolean>}
     */
    async function openChat(uid, { question = null } = {}) {
      if (!keepChats || typeof uid !== "string" || !uid) {
        return false;
      }
      const shown = chatTab(uid);
      if (shown) {
        const { win, tab } = shown;
        const url = question === null ? null : AgentService.chatPageUrl(uid, question, { kept: true });
        if (question !== null && !url) {
          return false;
        }
        if (win !== window) {
          win.focus();
        }
        // Its Space first, as zenius shows a task's tab.
        const uuid = tab.getAttribute("zen-workspace-id");
        const spaces = win.gZenWorkspaces;
        if (uuid && spaces?.workspaceEnabled && spaces.activeWorkspace !== uuid) {
          await spaces.changeWorkspaceWithID(uuid);
        }
        if (win.closed || !tab.isConnected || tab.closing) {
          return false;
        }
        // An empty chat made before the saved ones were read gives way to it.
        win.ucAgentSidebar?.rebindTab(tab);
        // Restored at the start and not shown since: selecting it starts its
        // restore, and drops "pending" at once. The chip's page loads once
        // the restore is done (SSTabRestored), so the restore can't load the
        // tab's own page over it.
        const restoring = !!url && tab.hasAttribute("pending");
        if (restoring) {
          tab.addEventListener(
            "SSTabRestored",
            () => {
              if (tab.linkedBrowser?.currentURI?.spec !== url) {
                loadPage(tab, url);
              }
            },
            { once: true }
          );
        }
        win.gBrowser.selectedTab = tab;
        win.ucAgentSidebar?.setMode("chat");
        // The user picked it from this window's open sidebar: the chat shows
        // beside its tab there too.
        if (win !== window && panelIsOpen() && !(win.SidebarController?.isOpen && win.SidebarController.currentID === PANEL)) {
          win.SidebarController?.show(PANEL);
        }
        if (url && !restoring && tab.linkedBrowser?.currentURI?.spec !== url) {
          loadPage(tab, url);
        }
        return win.ucAgentSidebar?.chatOfTab(tab)?.uid === uid || savedChatOf(tab) === uid;
      }
      let tab = gBrowser.selectedTab;
      const place = AgentService.earlierChatPlace(uid, tab.linkedBrowser?.currentURI?.spec ?? "", heldChats(), { question });
      if (!place) {
        return false;
      }
      const conv = conversations.get(tab);
      // A tab that keeps another chat by its value isn't empty either, though
      // it has no conversation yet (restored at the start and not shown
      // since): the pick doesn't take it over.
      const kept = savedChatOf(tab);
      if (!place.here || conv?.messages.length || conv?.busy || (kept && kept !== conv?.uid)) {
        tab = addPageTab(place.url);
      }
      try {
        SessionStore.setCustomTabValue(tab, CHAT_VALUE, uid);
      } catch (e) {
        console.error("[agent-sidebar] could not bring the chat back", e);
        return false;
      }
      rebind(tab);
      gBrowser.selectedTab = tab;
      setMode("chat");
      return conversationFor(tab).uid === uid;
    }

    /**
     * A page link under a question (the panel's): the page question
     * `question` of chat `uid` was asked on, as the chat keeps it
     * (AgentService.chatPageUrl). The tab already on that very address,
     * among those the windows show (each its Space in view: a link doesn't
     * change the user's Space), is selected, this window's first, then one
     * in another window whose chats are kept, but never an agent's tab
     * (AgentService.isAgentsTab: the Agents Space shown while the user
     * watches a task); else the page opens in a new tab here. A private
     * window's link reads only the chat its panel shows, which has no uid
     * (null), and looks only among its own tabs. False when the question
     * has no such page.
     *
     * @param {string|null} uid
     * @param {number} question
     */
    function openChatPage(uid, question) {
      // The chat the panel shows, not one made for the tab here.
      const shown = mode === "chat" ? (conversations.get(gBrowser.selectedTab) ?? null) : null;
      const url = AgentService.chatPageUrl(uid, question, { shown, kept: keepChats });
      if (!url) {
        return false;
      }
      for (const win of keepChats ? keptWindows() : [window]) {
        for (const tab of win.gBrowser?.tabs ?? []) {
          if (tab.linkedBrowser?.currentURI?.spec === url && !AgentService.isAgentsTab(tab)) {
            if (win !== window) {
              win.focus();
            }
            win.gBrowser.selectedTab = tab;
            return true;
          }
        }
      }
      gBrowser.selectedTab = addPageTab(url);
      return true;
    }

    // Clearing history takes chats with it: the way back's line and the
    // directory's rows and chips go at once, not at their next render. A
    // little window has neither.
    if (keepChats && !LITTLE_WINDOW) {
      cleanups.push(
        AgentService.subscribeChats(() => {
          panel?.pageChanged();
          directory?.render();
        })
      );
    }

    /** The tab whose chat `conv` is, in any Space of this window, else null. */
    function tabOf(conv) {
      for (const [tab, chat] of conversations) {
        if (chat === conv) {
          return tab;
        }
      }
      return null;
    }

    // --- Tasks (Work mode) --------------------------------------------------------

    /** A new task of this window's: one that begins in a private window is marked so, for good (Conversation.fromPrivate). */
    function createTask(options) {
      return AgentService.createTask({ ...options, fromPrivate: !keepChats });
    }

    /**
     * A new task to type into; an empty one that's waiting is used again,
     * but not one the user removed (forgotten), which still has its uid,
     * title and zenius task.
     */
    function newDraft() {
      if (!draft || draft.forgotten || AgentService.tasks.has(draft.uid) || draft.messages.length || draft.busy) {
        draft = createTask({ source: "new" });
      }
      return draft;
    }

    /** The task Work mode shows: the one picked last, else the newest, else a new one. */
    function workConversation() {
      const listed = AgentService.isListed(currentTask);
      if (!listed && (currentTask !== draft || currentTask?.forgotten)) {
        currentTask = AgentService.taskList()[0] ?? null;
      }
      currentTask ??= newDraft();
      return currentTask;
    }

    function shownConversation() {
      return mode === "work" ? workConversation() : conversationFor(gBrowser.selectedTab);
    }

    /**
     * The user archived a task (the panel's Archive): Work mode moves on to
     * the newest listed task, else a new one. Opened again from Archived, it
     * shows as any task.
     */
    function leaveTask(conv) {
      if (currentTask === conv) {
        currentTask = AgentService.taskList()[0] ?? null;
      }
      setMode("work");
    }

    /** @param {"chat"|"work"} next */
    function setMode(next) {
      mode = next === "work" ? "work" : "chat";
      panel?.show(shownConversation());
      // The directory's heading and its Recent chats are the mode's.
      directory?.scheduleRender();
    }

    /**
     * Work mode on a task (a row of the directory).
     *
     * @param {string|object} task  its uid, or its conversation
     */
    function showTask(task) {
      const conv = typeof task === "string" ? AgentService.taskByUid(task) : task;
      if (!conv) {
        return;
      }
      mode = "work";
      currentTask = conv;
      panel?.show(conv);
    }

    /**
     * The sidebar open on a task (zenius's tasks panel, for a task that
     * needs the user with no zenius task saying so).
     *
     * @param {string} uid
     */
    async function openTask(uid) {
      const conv = AgentService.taskByUid(uid);
      if (!conv) {
        return;
      }
      showTask(conv);
      (await openPanel()).show(conv);
    }

    /**
     * The sidebar open on the Work chat that drives zenius task `space`
     * (AgentService.chatOfSpace), or, for a task another agent drives, on
     * that task's read-only view (external.sys.mjs), with its hand-off card
     * while it waits for the user: zenius's way to the task (the tasks
     * panel's Open and its tab names, a notification) shows the user the
     * session that asked, never the chat the sidebar showed before, where a
     * reply would reach another agent.
     *
     * @param {number} space
     * @param {object|null} [source]  the task's source
     * @returns {Promise<boolean>} whether the sidebar shows the task
     */
    async function openChatOfSpace(space, source = null) {
      let conv = AgentService.chatOfSpace(space, source);
      if (!conv) {
        // The feed as it is now, should this task's latest entry still be
        // on its way to the list.
        const external = AgentService.externalTasks();
        external?.sync();
        conv = external?.ofSpace(space) ?? null;
      }
      if (!conv) {
        return false;
      }
      showTask(conv);
      (await openPanel()).show(conv);
      return true;
    }

    /**
     * '+ New chat', Chat's directory's: Chat mode on the selected tab's chat,
     * started over as the panel's More > New does, ready to type.
     */
    async function newChat() {
      if (mode !== "chat") {
        setMode("chat");
      }
      (await openPanel()).newChat();
    }

    /** '+ New task': Work mode on a new task, ready to type. */
    async function newTask() {
      const conv = newDraft();
      mode = "work";
      currentTask = conv;
      const api = await openPanel();
      api.compose(conv, { selection: "" });
      return conv;
    }

    /** Whether the user began a task in `conv`'s box: words, a passage or files, not sent yet. */
    function begun(conv) {
      const { text = "", selection = "", attachments = [] } = conv.draft ?? {};
      return !!(text.trim() || selection || attachments.length);
    }

    /**
     * Continue in Work (Chat's offer, an answer's Branch into Work): Work
     * mode on the window's new task, whose first question goes at once, as
     * a typed one does: `question`, the turn's, as it was, then a line that
     * says Continue in Work (AgentService.continueInWork). That question
     * takes tab chat `chat` along, up to the end of `upTo`'s turn or all of
     * it. When the user has begun a task in the window's new task (words, a
     * passage or files they haven't sent), it stays as it is, for '+ New
     * task', and this one is a new task of its own on the agent that one
     * has, which a question typed there would go to. The box is then ready
     * for the user's next message.
     *
     * @param {object} chat
     * @param {{upTo?: object|null, question?: string}} [options]
     * @returns {Promise<object|null>} the task, or null when the chat has no question
     */
    async function branchIntoWork(chat, { upTo = null, question = "" } = {}) {
      const waiting = newDraft();
      const conv = begun(waiting) ? createTask({ source: "new", harness: waiting.harness }) : waiting;
      // Before the panel shows it: the send lists the task at once, and a
      // task the directory doesn't list would give way to the newest listed
      // one as a panel attaches (workConversation), as in startWorkChat.
      const sent = AgentService.continueInWork(conv, chat, { upTo, question });
      if (!sent) {
        if (conv !== waiting) {
          AgentService.forget(conv);
        }
        return null;
      }
      sent.catch(e => console.error("[agent-sidebar]", e));
      // Its box held nothing of the user's, blanks at most: it starts empty,
      // as a typed question's send leaves it.
      AgentService.setDraft(conv, null);
      mode = "work";
      currentTask = conv;
      const api = await openPanel();
      api.compose(conv, { selection: "" });
      directory?.scheduleRender();
      return conv;
    }

    /**
     * The offer's Continue in Work, pressed on the user's phone (zenius's
     * hub socket, hub.continue), for chat `chat` of a tab here: the offer
     * goes, and a new task asks the offer's question and carries the chat,
     * as the panel's press does (branchIntoWork), on the agent the window's
     * new task has, which the press's task would run on. Its first question
     * is marked as from the phone, and its turn hears the phone's rules.
     *
     * Nothing on the screen changes: the user may be at the computer, at
     * another task. So the panel doesn't open, its mode stays, no window or
     * tab comes forward, and the window's new task stays as it is: the task
     * is one of its own even when that one is empty, since Work may show it
     * now. A panel showing the chat goes on showing it, and the chat's
     * "Continued in Work" note leads to the task. The directory lists the
     * task, as it lists any new one.
     *
     * @param {object} chat
     * @returns {object|null} the task, or null without the offer
     */
    function continueFromPhone(chat) {
      const offer = chat?.workOffer;
      // Never in a private window, whose chats the hub can't name anyway.
      if (!keepChats || !offer || chat.kind === "work") {
        return null;
      }
      // newDraft's test: a new task waiting to be typed into.
      const waiting = draft && !draft.forgotten && !AgentService.tasks.has(draft.uid) && !draft.messages.length && !draft.busy ? draft : null;
      const conv = createTask({ source: "new", harness: waiting?.harness ?? null });
      AgentService.dropOffer(chat);
      const sent = AgentService.continueInWork(conv, chat, { upTo: null, question: offer.question?.text ?? "", source: "phone" });
      if (!sent) {
        AgentService.forget(conv);
        return null;
      }
      sent.catch(e => console.error("[agent-sidebar]", e));
      return conv;
    }

    /**
     * Start a work chat with a request (AgentSidebar.sys.mjs's startWorkChat:
     * the address bar's '>' row). The sidebar opens on the new task in Work
     * mode, and the user goes on with their page. Resolves to the task's uid
     * once it shows, without waiting for the agent.
     *
     * @param {string} text  the request; with none, the task waits to be typed
     * @param {{source?: "urlbar"|"new"}} [options]
     * @returns {Promise<string>}
     */
    async function startWorkChat(text, { source = "urlbar" } = {}) {
      if (!text?.trim()) {
        return (await newTask()).uid;
      }
      const conv = createTask({ source });
      // Listed before the panel opens, as its request's send would list it
      // only after: a panel that loads now reads the shown task as it
      // attaches (attachPanel, workConversation), which takes a task the
      // directory doesn't list for one that's gone and moves to the newest
      // listed one. With the sidebar closed, that one became the sidebar's
      // task.
      AgentService.addTask(conv, text);
      mode = "work";
      currentTask = conv;
      const api = await openPanel();
      api.show(conv);
      AgentService.send(conv, { question: text, source }).catch(e => console.error("[agent-sidebar]", e));
      gBrowser.selectedBrowser.focus();
      return conv.uid;
    }

    // --- A remote task's arrival ---------------------------------------------
    //
    // Another of the user's agents started a task (remote tasks; the user's
    // call: a card pops up, with no approval). A small card says "Task from
    // <label> on <address>", with Watch and Stop: in the agent sidebar if
    // it's open in this window, else over zenius's strip in Zen's own
    // sidebar, where zenius tells the user a task needs them. It takes no
    // focus, opens nothing and selects nothing (I1), and goes after
    // ARRIVAL_MS, or when dismissed. Only one window shows it, the front
    // window (arrivalWindow), and only for a task that just started. A
    // little window shows none, since its Watch shows the task in the window
    // it's in, in the panel when the task has no page yet: while one is in
    // front, the window behind it shows the card.

    const arrived = new Set(AgentService.tasks.keys());
    if (!LITTLE_WINDOW) {
      cleanups.push(
        AgentService.subscribeTasks(conv => {
          if (!conv || conv.source !== "remote" || arrived.has(conv.uid) || !AgentService.tasks.has(conv.uid)) {
            return;
          }
          arrived.add(conv.uid);
          if (Date.now() - (conv.createdAt ?? 0) > ARRIVAL_FRESH_MS) {
            return;
          }
          if (arrivalWindow() === window) {
            showArrival(conv);
          }
        })
      );
    }

    /**
     * The window that shows a remote task's arrival card: the front browser
     * window, as it always was, unless that's a little window, which shows
     * none. Then it's the most recent window that isn't one, the window
     * behind it, as if the little window weren't there: a popup there shows
     * none, as a popup in front never has. Zen 1.24 has no little windows,
     * so there it's always the front window. On 1.25 a little window is a
     * browser window to the window mediator and to BrowserWindowTracker,
     * whose orderedWindows lists every browser window on both Zens, most
     * recent first (minimized ones last). Not getTopWindow(), though on 1.25
     * it skips little windows: it also skips popups, taskbar tabs and
     * windows on another virtual desktop, and a popup in front must keep
     * showing no card.
     *
     * @returns {Window|null}
     */
    function arrivalWindow() {
      const front = Services.wm.getMostRecentWindow("navigator:browser");
      if (!front?.document.documentElement.hasAttribute("zen-little-window")) {
        return front;
      }
      const { BrowserWindowTracker } = ChromeUtils.importESModule("resource:///modules/BrowserWindowTracker.sys.mjs");
      return BrowserWindowTracker.orderedWindows.find(w => !w.closed && !w.document.documentElement.hasAttribute("zen-little-window")) ?? null;
    }

    function showArrival(conv) {
      const text = remoteSource(conv, "Task from");
      if (!text) {
        return;
      }
      const ms = Services.prefs.getIntPref(PREF_ARRIVAL_MS, ARRIVAL_MS);
      const actions = { watch: () => watchArrival(conv), stop: () => AgentService.cancel(conv) };
      if (panel && panelIsOpen()) {
        panel.arrive(text, actions, ms);
      } else {
        AgentService.zeniusUI()?.remoteArrival?.(window, { text, ...actions, ms });
      }
    }

    /** The arrival card's Watch, the user's click: the task's page if it has one yet, else the task in the sidebar. */
    async function watchArrival(conv) {
      if (!AgentService.tasks.has(conv.uid)) {
        return;
      }
      if (AgentService.zenRecord(conv) && (await watch(conv))) {
        return;
      }
      showTask(conv);
      (await openPanel()).show(conv);
    }

    // --- Watch: a task's tabs in this window, and ⌃Tab back ------------------
    //
    // zenius's watch (ZeniusUI.watch, ui/watch.sys.mjs): every way to an
    // agent's task shows it in the window, remembers where the user was, and
    // ⌃Tab goes back there. The sidebar's ways in are its live card's Watch
    // and Take over and its directory's tabs, and it shows the task in the
    // panel first. zenius tells the window when a watch begins or ends,
    // whoever began it ("zenius-watch"): the card and the root's
    // data-zenius-watching follow, with nothing of zenius's loading at the
    // sidebar's start.

    /** The uid of the chat whose task this window watches, else null. */
    let watchingUid = null;
    cleanups.push(() => {
      // The watch is zenius's, and goes on: only the sidebar's mark of it goes.
      document.documentElement.removeAttribute("data-zenius-watching");
      watchingUid = null;
    });

    function taskOf(task) {
      return typeof task === "string" ? AgentService.taskByUid(task) : (task ?? null);
    }

    /** The listed task that follows zenius task `id`, if any: a chat's, or one the sidebar doesn't drive. */
    function chatOfTask(id) {
      return AgentService.taskOfSpace(id);
    }

    function onWatchChanged(event) {
      const id = event.detail?.space;
      watchingUid = typeof id === "number" ? (chatOfTask(id)?.uid ?? null) : null;
      if (watchingUid) {
        document.documentElement.setAttribute("data-zenius-watching", watchingUid);
      } else {
        document.documentElement.removeAttribute("data-zenius-watching");
      }
      panel?.watchChanged();
    }

    /**
     * Watch a task: its Space and tabs in this window, on `tab` if given,
     * with the panel on the task.
     *
     * @param {string|object} task  its uid, or its conversation
     * @param {{tab?: Element}} [options]
     * @returns {Promise<boolean>} whether the window shows it
     */
    async function watch(task, { tab = null } = {}) {
      const conv = taskOf(task);
      const rec = conv && AgentService.zenRecord(conv);
      const ui = rec && AgentService.zeniusUI();
      if (!ui) {
        return false;
      }
      showTask(conv);
      try {
        return await ui.watch(rec, window, { tab });
      } catch (e) {
        console.error("[agent-sidebar] could not show the task's tabs", e);
        return false;
      }
    }

    /**
     * End this window's watch. With `back` (as ⌃Tab), the window goes back
     * to where the user was.
     *
     * @param {{back?: boolean}} [options]
     * @returns {Promise<boolean>} whether a watch ended
     */
    async function stopWatching({ back = true } = {}) {
      return (await AgentService.zeniusUI()?.stopWatching(window, { back })) ?? false;
    }

    /**
     * Take a task's page over from the agent, as zenius's tasks panel does,
     * and watch it. The agent waits until the user hands it back with
     * zenius's Resume agent.
     *
     * @param {string|object} task  its uid, or its conversation
     * @returns {Promise<boolean>} whether the user has it
     */
    async function takeOver(task) {
      const conv = taskOf(task);
      const rec = conv && AgentService.zenRecord(conv);
      const ui = AgentService.zeniusUI();
      if (!rec || !ui || rec.ownership !== "agent") {
        return false;
      }
      const taking = Promise.resolve(ui.takeOverByUser(rec)).catch(e => console.error("[agent-sidebar] take over failed", e));
      await watch(conv);
      await taking;
      AgentService.refreshTask(conv);
      return AgentService.isHeld(conv) === "takeover";
    }

    /**
     * The selected tab, as the Chat header shows it. A page with no title is
     * named by its address (pageAddress), not by its tab's label, which is
     * its whole URL: a query or fragment may hold a token.
     */
    function pageInfo(tab = gBrowser.selectedTab) {
      const uri = tab.linkedBrowser?.currentURI;
      const spec = uri?.spec ?? "";
      let host = "";
      try {
        host = uri?.displayHost || "";
      } catch {}
      if (!host) {
        host = /^about:/.test(spec) ? spec.split(/[?#]/)[0] : uri?.scheme === "file" ? "File" : "";
      }
      const page = /^(https?|file):/.test(spec);
      const title = page ? pageTitle({ url: spec, title: tab.label }) || pageAddress(spec) : tab.label || spec;
      return { title: title || "New Tab", host, image: tab.image || "", url: spec };
    }

    // --- The sidebar panel ----------------------------------------------------

    function registerPanel() {
      const sidebars = SidebarController.sidebars;
      if (!sidebars.has(PANEL)) {
        sidebars.set(
          PANEL,
          SidebarController.makeSidebar(
            {
              elementId: "agent-sidebar-title",
              url: BASE + "panel.html",
              title: "Agent",
              iconUrl: "chrome://global/skin/icons/highlights.svg",
              hasCustomHeader: true,
              // In a little window the browser shows it by no way at all
              // (SidebarController._canShow reads this): not from the
              // sidebar state a new window copies from the one that opened
              // it, or the last window's when none did, nor from
              // Ctrl+Alt+Z's toggle or another window's show. It's
              // registered there all the same: on Zen 1.25 that state keeps
              // naming the panel and the window passes it on as it came, to
              // a window opened from it and, as the last window to close, to
              // the next one; without the panel the browser would drop it.
              // Zen 1.27 keeps no sidebar state in a little window
              // (SidebarController.inSingleTabWindow): a window opened from
              // it starts without the panel, as the last window it leaves
              // the saved state as it was, and the next regular window gets
              // the panel from Zen's session.
              visible: !LITTLE_WINDOW,
            },
            PANEL
          )
        );
      }
      cleanups.push(why => {
        // Not as the window closes: it goes with its panel, and hiding it
        // would change the sidebar state the browser keeps.
        if (why !== "unload" && panelIsOpen()) {
          SidebarController.hide();
        }
        SidebarController.sidebars.delete(PANEL);
      });
      // Reading panels belong on the right, away from Zen's tab sidebar. Only
      // once, so a later change back to the left sticks.
      if (!Services.prefs.getBoolPref(PREF_PLACED, false)) {
        Services.prefs.setBoolPref(PREF_PLACED, true);
        Services.prefs.setBoolPref("sidebar.position_start", false);
      }
    }

    function panelIsOpen() {
      return SidebarController.isOpen && SidebarController.currentID === PANEL;
    }

    /** The panel's width: as the user last dragged it, else 420 px (the
     * browser's default is too narrow for answers). */
    function panelWidth() {
      const kept = Services.prefs.getIntPref(PREF_WIDTH, 0);
      return kept >= MIN_KEPT_WIDTH ? kept : PANEL_WIDTH;
    }

    /** A width the box took while the panel shows (the user's drag) is kept
     * for the next open and the next start: the browser keeps the box's
     * width only while the window lives. */
    function keepWidth(box) {
      const width = Math.round(Number.parseFloat(box.style.width));
      if (width >= MIN_KEPT_WIDTH && width !== Services.prefs.getIntPref(PREF_WIDTH, 0)) {
        Services.prefs.setIntPref(PREF_WIDTH, width);
      }
    }

    // The box takes the panel's look (no browser header, the panel's
    // background) and the panel's width as the browser shows it, before its
    // first paint, on every open. In attachPanel, once panel.html had
    // loaded, both came frames late: every open painted the browser's own
    // "Agent ×" header first, a profile's first open its default 216 px, and
    // after a restart the box stayed at 216 px, its widening done once per
    // profile through an inline width that doesn't outlive the window. The
    // browser unhides the box and sets "checked" on each show, and the
    // panel's id with them; the observer runs before the next paint.
    function fitBox(records) {
      const box = document.getElementById("sidebar-box");
      if (!box) {
        return;
      }
      const ours = panelIsOpen();
      box.toggleAttribute("agent-sidebar", ours);
      if (!ours) {
        return;
      }
      if (records.some(r => r.attributeName !== "style")) {
        const width = `${panelWidth()}px`;
        if (box.style.width !== width) {
          box.style.width = width;
        }
      } else {
        keepWidth(box);
      }
    }
    const sidebarBox = document.getElementById("sidebar-box");
    if (sidebarBox) {
      const boxObserver = new MutationObserver(fitBox);
      boxObserver.observe(sidebarBox, { attributes: true, attributeFilter: ["hidden", "checked", "style"] });
      cleanups.push(() => boxObserver.disconnect());
    }

    async function openPanel() {
      if (panel && panelIsOpen()) {
        return panel;
      }
      const ready = new Promise(resolve => panelWaiters.push(resolve));
      if (!panelIsOpen()) {
        await SidebarController.show(PANEL);
      }
      return panel ?? ready;
    }

    // --- Reading the tab --------------------------------------------------------

    function actor(browsingContext) {
      return browsingContext?.currentWindowGlobal?.getActor(ACTOR);
    }

    function withTimeout(promise, ms) {
      return Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(null), ms))]);
    }

    /** The text the user selected in the tab: in the frame they last used (the
     * focused one), else in the page itself. Other frames are not asked: one
     * that is busy (an ad, a tracker, a bot check) held the shortcut up for as
     * long as a second, and a selection is made where the focus is. */
    async function selectionIn(tab) {
      const top = tab.linkedBrowser.browsingContext;
      if (!top) {
        return "";
      }
      const focused = Services.focus.focusedContentBrowsingContext;
      const contexts = focused && focused !== top && focused.top === top ? [focused, top] : [top];
      for (const context of contexts) {
        try {
          const result = await withTimeout(actor(context).sendQuery("GetSelection"), 1000);
          if (result?.selection) {
            return result.selection;
          }
        } catch {}
      }
      return "";
    }

    function pageOf(tab) {
      const browser = tab.linkedBrowser;
      const url = browser.currentURI?.spec ?? "";
      if (!/^(https?|file):/.test(url)) {
        return null;
      }
      const kind = browser.documentContentType === "application/pdf" ? "pdf" : "html";
      return {
        url,
        // None for a page with no title: its tab's label is its whole URL.
        title: pageTitle({ url, title: tab.label }),
        kind,
        // The child takes the PDF viewer's path only for the kind seen here.
        // {timedOut: true} when the page took too long. `file`: a PDF within
        // these bounds comes with its file too (AgentService.readPage). A
        // web page's large frames come in its text (readPage).
        getText: ({ file = null } = {}) =>
          readPage(browser.browsingContext, {
            maxChars: Services.prefs.getIntPref(PREF_MAX_CHARS, 120000),
            kind,
            file,
            ms: Services.prefs.getIntPref(PREF_READ_TIMEOUT, 0) || READ_TIMEOUT_MS[kind],
          }),
      };
    }

    // --- Actions ----------------------------------------------------------------

    function panelHasFocus() {
      return !!SidebarController.browser?.contentDocument?.hasFocus();
    }

    /**
     * Before our code puts the cursor in the sidebar or All tasks: close an
     * open address bar, as a click would before the focus moves. With its
     * results open, Zen's address bar gives the page the focus as it closes
     * (UrlbarInputBase.mjs #closePopover). Done from its blur, inside our
     * focus(), that focus is never undone: Gecko keeps the page's process as
     * the one an IME composes into, and what the user typed with an input
     * method (Chinese, Japanese or Korean) went into the page's field instead
     * of our box. Closed first, the page takes the focus and our focus()
     * takes it back, in order. The '>' row calls this too.
     */
    function releaseAddressBar() {
      try {
        if (gURLBar.view.isOpen) {
          gURLBar.view.close();
        }
        // Zen's box can stay up with its view closed: the page takes the
        // focus from it here, then, not inside our focus().
        if (gURLBar.matches(":popover-open") && gURLBar.focused) {
          gBrowser.selectedBrowser.focus();
        }
      } catch (e) {
        console.error("[agent-sidebar] closing the address bar", e);
      }
    }

    /**
     * The shortcut opens and closes the panel. With the panel open, newly
     * selected text on the page goes into the composer instead of closing it,
     * so "select, press, ask" works the same whether the panel is open or not.
     * In a little window it does nothing, the address bar included: closing
     * its results closes a little window that is only its address bar.
     */
    async function toggle() {
      if (LITTLE_WINDOW) {
        return;
      }
      // The key may come while the address bar is open (after ⌘T or ⌘L).
      releaseAddressBar();
      const tab = gBrowser.selectedTab;
      const conv = conversationFor(tab);
      if (panel && panelIsOpen()) {
        const selection = panelHasFocus() ? "" : await selectionIn(tab);
        if (selection && selection !== conv.lastSelection) {
          conv.lastSelection = selection;
          mode = "chat";
          getReady(conv, tab);
          panel.compose(conv, { selection });
        } else {
          SidebarController.hide();
          gBrowser.selectedBrowser.focus();
        }
        return;
      }
      // ⌘⇧A opens the tab's chat ("select, press, ask"); the switch goes to Work.
      mode = "chat";
      // Ask the page for its selection while the panel opens.
      const selecting = selectionIn(tab);
      const api = await openPanel();
      const selection = await selecting;
      getReady(conv, tab);
      conv.lastSelection = selection;
      api.compose(conv, { selection });
    }

    /** While the user types: start the agent and its session, and read the page. */
    function getReady(conv, tab) {
      AgentService.prewarm(conv);
      AgentService.prefetchPage(conv, pageOf(tab));
    }

    /** Called by the panel when the user sends a question, or an edited one
     * (`replace`: the question it replaces; `carried`: the chat a task's
     * first question carries). */
    function submit(conv, { question, selection, attachments, replace, source = null, carried = null, handBack = null, [USER_SEND]: userSend = false }) {
      if (conv.kind === "work") {
        return AgentService.send(conv, { question, selection, attachments, replace, source, carried, handBack, [USER_SEND]: userSend });
      }
      const tab = tabOf(conv) ?? gBrowser.selectedTab;
      return AgentService.send(conv, { question, selection, attachments, replace, source, page: pageOf(tab) });
    }

    /** A message the user sent while the agent worked. Enter queues it: a Chat
     * one goes with its tab's page as it is when it goes out, so `page` is a
     * function AgentService calls then. Steer sends it into the running turn,
     * with the page as it is now. zenius's hub socket sends the user's
     * message from their phone here too (`source` "phone", hub.reply): at
     * once when the agent is idle, as AgentService.enqueue does, else at the
     * turn's end, with the page of the chat's tab then. */
    function enqueue(conv, { question, selection, attachments, source = null, handBack = null, [USER_SEND]: userSend = false }) {
      const page = conv.kind === "work" ? null : () => pageOf(tabOf(conv) ?? gBrowser.selectedTab);
      return AgentService.enqueue(conv, { question, selection, attachments, page, source, handBack, [USER_SEND]: userSend });
    }

    function steer(conv, { question, selection, attachments, handBack = null, [USER_SEND]: userSend = false }) {
      const page = conv.kind === "work" ? null : pageOf(tabOf(conv) ?? gBrowser.selectedTab);
      return AgentService.steer(conv, { question, selection, attachments, page, handBack, [USER_SEND]: userSend });
    }

    /**
     * Would a send in this window give `conv`'s task back to its agent, as
     * Resume agent does (ZeniusUI.sendHandBack)? Null unless the user holds
     * the task by Take over. The composer's line reads it.
     *
     * @returns {{applies: boolean, page: string|null, site: string|null} | null}
     */
    function sendHandBack(conv) {
      const ui = !conv?.scope && AgentService.isHeld(conv) === "takeover" ? AgentService.zeniusUI() : null;
      const rec = ui ? AgentService.zenRecord(conv) : null;
      return rec && typeof ui.sendHandBack === "function" ? ui.sendHandBack(rec, window) : null;
    }

    /**
     * The user's press as Resume agent, unless they chose Keep control
     * (ZeniusUI.handBackBySend, asked again now): what the turn's note says,
     * or null when it gives nothing back. Only the composer's Enter, Send
     * and Steer call it, never a queued message or another sender.
     *
     * @returns {Promise<{page: string, site: string|null, notes: object} | null>}
     */
    async function handBackBySend(conv) {
      const ui = !conv?.scope && AgentService.isHeld(conv) === "takeover" && !conv.keepControl ? AgentService.zeniusUI() : null;
      const rec = ui ? AgentService.zenRecord(conv) : null;
      return rec && typeof ui.handBackBySend === "function" ? ui.handBackBySend(rec, window) : null;
    }

    function normalizeModifiers(modifiers) {
      const isMac = AppConstants.platform === "macosx";
      return (modifiers || "")
        .split(/[,\s]+/)
        .filter(Boolean)
        .map(m => (m === "accel" ? (isMac ? "meta" : "control") : m))
        .sort()
        .join(",");
    }

    function shortcutSpec() {
      const spec = Services.prefs.getStringPref(PREF_SHORTCUT, "accel,shift+A");
      const plus = spec.lastIndexOf("+");
      return { modifiers: plus > 0 ? spec.slice(0, plus) : "", key: spec.slice(plus + 1) };
    }

    /**
     * A key as the panel's hints show it (Close, the empty chat): ⌘⇧A on
     * the Mac, Ctrl+Shift+A elsewhere, as the panel shows ⌘Enter and
     * Ctrl+Enter (the hints once showed the Mac's alone). The Mac's marks
     * keep ⌘ first, as the sidebar always wrote its key.
     */
    function shortcutLabel({ modifiers, key }) {
      const isMac = AppConstants.platform === "macosx";
      const held = new Set(normalizeModifiers(modifiers).split(",").filter(Boolean));
      const name = key.length === 1 ? key.toUpperCase() : key.replace(/^VK_/, "");
      if (isMac) {
        const marks = [["meta", "⌘"], ["control", "⌃"], ["alt", "⌥"], ["shift", "⇧"]];
        return marks.filter(([m]) => held.has(m)).map(([, mark]) => mark).join("") + name;
      }
      const words = [["control", "Ctrl"], ["alt", "Alt"], ["shift", "Shift"], ["meta", "Meta"]];
      return [...words.filter(([m]) => held.has(m)).map(([, word]) => word), name].join("+");
    }
    // The key this window bound (installShortcut, at its start).
    let shortcut = "";

    /** Switch off whatever else has the same keys (Cmd+Shift+A is Zen's
     * "search tabs"); uninit gives it back. Zen adds some keys late in
     * startup, so this runs again then. */
    const disabledKeys = new Set();
    function disableConflictingKeys() {
      const { modifiers, key } = shortcutSpec();
      const wanted = `${normalizeModifiers(modifiers)}+${key.toUpperCase()}`;
      for (const other of document.querySelectorAll("key")) {
        const otherKey = (other.getAttribute("key") || "").toUpperCase();
        if (
          other.id !== "key_agentSidebarToggle" &&
          otherKey &&
          `${normalizeModifiers(other.getAttribute("modifiers"))}+${otherKey}` === wanted &&
          other.getAttribute("disabled") !== "true"
        ) {
          other.setAttribute("disabled", "true");
          disabledKeys.add(other);
        }
      }
    }
    cleanups.push(() => {
      for (const key of disabledKeys) {
        key.removeAttribute("disabled");
      }
      disabledKeys.clear();
    });

    function installShortcut() {
      const { modifiers, key } = shortcutSpec();
      shortcut = shortcutLabel({ modifiers, key });
      disableConflictingKeys();

      const commandset = document.createXULElement("commandset");
      commandset.id = "agent-sidebar-commands";
      const command = document.createXULElement("command");
      command.id = "cmd_agentSidebarToggle";
      command.addEventListener("command", () => toggle().catch(e => console.error("[agent-sidebar]", e)));
      commandset.append(command);

      const keyset = document.createXULElement("keyset");
      keyset.id = "agent-sidebar-keys";
      const keyElement = document.createXULElement("key");
      keyElement.id = "key_agentSidebarToggle";
      keyElement.setAttribute("modifiers", modifiers);
      keyElement.setAttribute(key.length === 1 ? "key" : "keycode", key);
      keyElement.setAttribute("command", command.id);
      keyset.append(keyElement);

      document.documentElement.append(commandset, keyset);
      cleanups.push(() => {
        commandset.remove();
        keyset.remove();
      });
    }

    function listen(target, type, handler) {
      target.addEventListener(type, handler);
      cleanups.push(() => target.removeEventListener(type, handler));
    }

    function onTabSelect() {
      if (mode === "chat") {
        panel?.show(conversationFor(gBrowser.selectedTab));
      }
      panel?.pageChanged();
      // Its Recent chats mark the selected tab's chat.
      directory?.scheduleRender();
    }

    function onTabAttrModified(event) {
      if (event.target === gBrowser.selectedTab) {
        panel?.pageChanged();
      }
      // Its page's title, which the hub's list and hub.chat give with the page.
      if (keepChats && event.detail?.changed?.includes("label")) {
        AgentService.tabPageChanged(conversations.get(event.target));
      }
    }

    // The selected tab went to another page: the Chat header says so.
    const progressListener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange(webProgress) {
        if (webProgress?.isTopLevel) {
          panel?.pageChanged();
        }
      },
    };

    // Any tab whose chat is kept went to another page: zenius's hub socket
    // tells the user's phone which page the chat's tab shows (its tabPage),
    // and a phone's message goes with that page. AgentService passes it on
    // from the hub's first call that reaches the sidebar until Zen quits,
    // and says nothing before.
    const tabsProgressListener = {
      onLocationChange(browser, webProgress) {
        if (keepChats && webProgress?.isTopLevel) {
          const tab = gBrowser.getTabForBrowser(browser);
          AgentService.tabPageChanged(tab && conversations.get(tab));
        }
      },
    };

    function onTabClose(event) {
      letGo(event.target);
    }

    function onTabRestoring(event) {
      if (keepChats) {
        rebind(event.target);
      }
    }

    /**
     * The window closes: its tabs' chats end as a closed tab's do, their
     * threads saved, and nothing of the sidebar's is left to hold the window.
     * Every Space's tabs: a chat left live would be listed with no tab to
     * bring it back to.
     */
    function onUnload() {
      for (const tab of [...conversations.keys()]) {
        letGo(tab);
      }
      end("unload");
    }

    /** Takes the sidebar out of the window: everything its start set up. */
    function uninit() {
      end("uninit");
    }

    // A little window's start ends here (LITTLE_WINDOW), with the panel
    // registered but never shown and the key bound to nothing. The key still
    // switches Zen's own keys on the same keys off, as in any window, so
    // pressing it there does nothing at all. The window gets no
    // window.ucAgentSidebar and isn't registered in AgentSidebar.sys.mjs:
    // as for a popup, nothing outside it reaches its sidebar (the address
    // bar's '>' row, AgentSidebar's startWorkChat, zenius's tasks panel and
    // notifications, another window's sidebar).
    if (LITTLE_WINDOW) {
      registerPanel();
      installShortcut();
      // Not in a window the sidebar has left: its keyset went with it.
      window.delayedStartupPromise?.then(() => setTimeout(() => document.getElementById("agent-sidebar-keys") && disableConflictingKeys(), 1000));
      return;
    }

    window.ucAgentSidebar = {
      AgentService,
      toggle,
      submit,
      enqueue,
      steer,
      sendHandBack,
      handBackBySend,
      uninit,
      get mode() {
        return mode;
      },
      setMode,
      leaveTask,
      /** The sidebar's key as this window bound it, for the panel's hints ("⌘⇧A", "Ctrl+Shift+A"). */
      get shortcut() {
        // Before the window binds it, the pref's.
        return shortcut || shortcutLabel(shortcutSpec());
      },
      shortcutLabel,
      get currentTask() {
        return mode === "work" ? workConversation() : currentTask;
      },
      showTask,
      openTask,
      openChatOfSpace,
      newTask,
      newChat,
      branchIntoWork,
      continueFromPhone,
      startWorkChat,
      watch,
      stopWatching,
      takeOver,
      /** The uid of the task this window watches, else null. */
      get watching() {
        return watchingUid;
      },
      pageInfo,
      /** The directory of tasks, over the page beside the sidebar. */
      toggleDirectory() {
        directory ??= new Directory(window, window.ucAgentSidebar);
        directory.toggle();
      },
      closeDirectory() {
        directory?.close();
      },
      get directoryOpen() {
        return !!directory?.isOpen;
      },
      attachPanel(api) {
        panel = api;
        // fitBox set it as the box showed; this is for a panel the browser
        // loaded some other way.
        document.getElementById("sidebar-box")?.setAttribute("agent-sidebar", "");
        for (const resolve of panelWaiters.splice(0)) {
          resolve(api);
        }
        api.show(shownConversation());
      },
      detachPanel(api) {
        if (panel === api) {
          panel = null;
          directory?.close({ now: true });
          document.getElementById("sidebar-box")?.removeAttribute("agent-sidebar");
        }
      },
      closePanel() {
        SidebarController.hide();
      },
      focusPage() {
        gBrowser.selectedBrowser.focus();
      },
      releaseAddressBar,
      // A link in an answer: a web page only, in a new tab. A question's page
      // link is openChatPage's.
      openLink(url) {
        if (/^https?:/.test(url)) {
          openWebLinkIn(url, "tab");
        }
      },
      openChatPage,
      // What a selection or files sent with nothing typed ask: the pref, else
      // a question in Zen's UI language, Chinese for a Chinese UI and English
      // for any other. An empty pref counts as unset.
      defaultQuestion() {
        const own = Services.prefs.getStringPref("uc.agent-sidebar.default-question", "").trim();
        if (own) {
          return own;
        }
        const chinese = /^zh(-|$)/i.test(Services.locale.appLocaleAsBCP47);
        return chinese ? "解释一下这段内容。" : "Explain this.";
      },
      /**
       * `file` read as the panel reads one the user attaches
       * (attachments.mjs), in this window's realm, which has the image
       * decoder and the canvases it scales and thumbs with: zenius's hub
       * socket reads the phone's images here (hub.reply, hub.edit), so they
       * come out as the panel's do. The module loads at the first.
       *
       * @param {File} file  one of this window's
       */
      readAttachment(file) {
        const { readAttachment } = ChromeUtils.importESModule(BASE + "attachments.mjs", { global: "current" });
        return readAttachment(file, { maxChars: Services.prefs.getIntPref(PREF_MAX_CHARS, 120000) });
      },
      get panel() {
        return panel;
      },
      conversationFor,
      /** The chat `tab` shows, else null: none is made for it (conversationFor makes one). */
      chatOfTab(tab) {
        return conversations.get(tab) ?? null;
      },
      /**
       * The tab of this window, in any Space, that shows chat `conv`, else
       * null; null always in a private window, whose chats are never
       * zenius's hub socket's to read or act on.
       */
      tabOfChat(conv) {
        return keepChats ? tabOf(conv) : null;
      },
      // Another window's openChat, before it selects a tab here that keeps a
      // chat: an empty chat made for the tab gives way to the kept one.
      rebindTab: rebind,
      /** The uid of the chat the selected tab shows or keeps, in Chat mode in a window whose chats are kept; else null. The directory marks its row. */
      get currentChat() {
        if (mode !== "chat" || !keepChats) {
          return null;
        }
        const tab = gBrowser.selectedTab;
        return conversations.get(tab)?.uid ?? (savedChatOf(tab) || null);
      },
      /** Whether this window's chats are kept: not a private window's. The directory lists chats only where they are. */
      get keepsChats() {
        return keepChats;
      },
      earlierChat,
      chats,
      openChat,
    };
    cleanups.push(() => delete window.ucAgentSidebar);

    registerSidebar(window, window.ucAgentSidebar);
    cleanups.push(() => unregisterSidebar(window));
    registerPanel();
    installShortcut();
    // Not in a window the sidebar has left: Zen's keys stay on there.
    window.delayedStartupPromise?.then(() => setTimeout(() => window.ucAgentSidebar && disableConflictingKeys(), 1000));
    windowUtils.loadSheetUsingURIString(STYLE, windowUtils.AUTHOR_SHEET);
    cleanups.push(() => windowUtils.removeSheetUsingURIString(STYLE, windowUtils.AUTHOR_SHEET));
    listen(gBrowser.tabContainer, "TabSelect", onTabSelect);
    listen(gBrowser.tabContainer, "TabClose", onTabClose);
    listen(gBrowser.tabContainer, "SSTabRestoring", onTabRestoring);
    // A chat made before the saved ones were read gives way to its tab's,
    // and the empty Chat view may now offer an earlier chat back.
    AgentService.chatsReady?.then(() => {
      if (keepChats && window.ucAgentSidebar) {
        for (const tab of gBrowser.tabs) {
          rebind(tab);
        }
        panel?.pageChanged();
      }
    });
    listen(gBrowser.tabContainer, "TabAttrModified", onTabAttrModified);
    // zenius's watch begins and ends here (ZeniusUI.watch).
    listen(window, "zenius-watch", onWatchChanged);
    gBrowser.addProgressListener(progressListener);
    cleanups.push(() => gBrowser.removeProgressListener(progressListener));
    gBrowser.addTabsProgressListener(tabsProgressListener);
    cleanups.push(() => gBrowser.removeTabsProgressListener(tabsProgressListener));
  }
})();
