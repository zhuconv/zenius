// zenius's check for a new version (the user's ask, 2026-12-23). Someone who
// installed a release hears of a later one only from here: once a day while
// Zen runs, this asks GitHub for zenius's latest release (updatesource.sys.mjs).
// When that's a new x.y, it's made ready first (updateready.sys.mjs), and only
// then does Zen's app menu offer it (ui/updateprompt.sys.mjs). What's on offer
// for a click installs once Zen quits, whoever asks for that
// (updaterun.sys.mjs), and Zen opens again only after the click. An install
// that failed, or that was cut off halfway, has a popup and its line in the app
// menu at Zen's next start, with what to do. A quit without a click installs
// only what a popup has said that of, and leaves alone a release that failed by
// its own fault, and the series that the user has gone back from.
//
// Only a release's install has it: the service loads this module on no other.
// There it still asks nothing, writes nothing and shows nothing
// - on a dev profile, but for a test's own mock server on this machine;
// - with the pref zenius.update.check off;
// - on a home whose releases an installer's waiter brings (update.offer). Its
//   files in <home>/update/, or its call, end the check for this process.
// Zen's quit goes by the same, as it is at that moment.
//
// Of an answer only the release's number is used, in the one form zenius's
// releases have. So whatever answers can put no words in front of the user.

import {
  clearTimeout,
  devProfile,
  ensurePrivateDir,
  log,
  now as uptime,
  RUNTIME_VERSION,
  setTimeout,
  UPDATE_CHECK_PREF,
  writePrivateJSON,
  zeniusHome,
} from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

import { compareSeries, compareVersions, isVersion, latestVersion, updateSource } from "chrome://userscripts/content/zenius/modules/updatesource.sys.mjs";

const PROMPT_MODULE = "chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs";
const READY_MODULE = "chrome://userscripts/content/zenius/modules/updateready.sys.mjs";
const RUN_MODULE = "chrome://userscripts/content/zenius/modules/updaterun.sys.mjs";
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs" });
// Each loaded once there's a new x.y, or an install on record, not with the check (I4).
ChromeUtils.defineESModuleGetters(lazy, {
  updatePrompt: PROMPT_MODULE,
  ReadyRelease: READY_MODULE,
  zenUpdateWaits: READY_MODULE,
  UpdateRun: RUN_MODULE,
  INSTALL_COMMAND: RUN_MODULE,
});

/** A dev profile's stand-in for GitHub: a test's mock server. Read on a dev profile only. */
const DEV_URL_PREF = "zenius.dev.updateCheckURL";
/** What Zen's own updater says once an update of Zen waits for its next start. */
const ZEN_UPDATE_TOPICS = ["update-staged", "update-downloaded", "update-swap"];
/** The waiter's files in <home>/update/. prompted.json stays there after its first offer, whatever came of it. */
const WAITER_FILES = ["prompted.json", "pending.json"];

/** One attempt a day at most, whatever came of the last. */
const DAY = 24 * 60 * 60 * 1000;
/** No popup within a week of the last one. */
const WEEK = 7 * DAY;
/** The first attempt waits this long after zenius's start, clear of Zen's own. */
const FIRST_MS = 2 * 60 * 1000;
/**
 * The longest wait between two passes. A timer stands still while the
 * computer sleeps, so one set for a day would come days late on a laptop.
 */
const TICK_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 30 * 1000;
/** Zen's quit waits this long at most for an install to start. Firefox takes a step of its shutdown that lasts a minute for a crash. */
const QUIT_MS = 20 * 1000;

const seriesOf = version => version.split(".").slice(0, 2).join(".");
const isSeries = series => typeof series === "string" && isVersion(`${series}.0`);

/** Whether `at` lies in the `span` before `time`. A date after `time` doesn't: the clock was wrong once. */
function within(at, time, span) {
  return time - at >= 0 && time - at < span;
}

/**
 * The state file's fields, each with whether it's as #save writes it.
 *
 * An older zenius reads what a newer one wrote here, once the user has gone
 * back. So `ran` keeps its name and its form, "x.y.z", in each later release:
 * without it, the older one's next quit would install the newer one again
 * (tests/fixtures/update-check-0.3.1.json).
 */
const FIELDS = {
  attemptedAt: Number.isFinite,
  latest: isVersion,
  popup: popup => isSeries(popup?.series) && Number.isFinite(popup.at),
  told: told => typeof told?.name === "string" && (told.command === undefined || isSeries(told.command)),
  ran: isVersion,
};

/** Whether an installer's waiter offered a release in this process. Its call loads the prompt's module. */
function waiterCalled() {
  return Cu.isESModuleLoaded(PROMPT_MODULE) && lazy.updatePrompt.waiter;
}

/** Whether a click on Quit and update is under way: what's on offer, and on disk for it, stays as it is until that quit is settled. */
function clickUnderWay() {
  return Cu.isESModuleLoaded(PROMPT_MODULE) && lazy.updatePrompt.quitting;
}

/**
 * The check, once per process. All it keeps is in <home>/update/check.json:
 * - `attemptedAt`, the last attempt's time;
 * - `latest`, the version in the last good answer, and a new x.y only once it was
 *   ready;
 * - `popup`, the newest series whose doorhanger came up, with `how` it installs:
 *   the words say that a quit does it only where a click works. `at` is when the
 *   last release's own came up, 0 before the first. The next one waits a week
 *   from then, and not from one of an install that failed;
 * - `told`, the `name` of the install that failed last whose doorhanger came up,
 *   and as `command` the series of the last one that failed for a reason outside
 *   its release and whose doorhanger had the install command;
 * - `ran`, the newest version that has run here, or that an install had brought
 *   in. When an older one runs, the user has gone back from that.
 */
export class UpdateCheck {
  #active = false;
  #timer = null;
  /** Ends the passes and clicks under way, when the check stops or is turned off. Those that come later have a new one. */
  #ending = new AbortController();
  /** What the last look at the new release said (ReadyRelease's look). */
  #ready = null;
  // Passes follow one another, and so do the state file's changes.
  #passes = Promise.resolve();
  #saves = Promise.resolve();
  /** When the check started, on the uptime clock. */
  #startedAt = 0;
  /** @type {string|null} the popup that this process has recorded last, by what it tells of */
  #popped = null;
  /** Whether the popup of an install that didn't finish came up in this process. */
  #cutTold = false;
  /** @type {{name: string, command?: string}|null} the state file's `told`, of this process: on a full disk, check.json can't say so */
  #told = null;
  /** @type {string|null} the same for the series of the last popup that said that a quit installs it */
  #announced = null;
  /** Whether the user has copied the install command in this process (#leftToClicks). */
  #copied = false;
  /** @type {import("./updateready.sys.mjs").Work|null} the pass that held a popup back, for the next one */
  #heldBack = null;

  /**
   * @param {object} [opts]
   * @param {string} [opts.home]  zenius's home
   * @param {string} [opts.running]  this runtime's version
   */
  constructor({ home = zeniusHome(), running = RUNTIME_VERSION } = {}) {
    this.home = home;
    this.running = running;
    // Seams the tests replace; nothing else does.
    this.now = () => Date.now();
    this.firstMs = FIRST_MS;
    this.tickMs = TICK_MS;
    this.timeoutMs = TIMEOUT_MS;
    this.quitMs = QUIT_MS;
    this.zenUpdateWaits = () => lazy.zenUpdateWaits();
    this.restarting = () => Services.startup.restarting;
  }

  /** The new release's files and what they need, made at the first x.y. */
  get release() {
    return (this.#release ??= new lazy.ReadyRelease(this.home, this.running));
  }
  #release = null;

  /** What its install does at Zen's quit. */
  get run() {
    return (this.#run ??= new lazy.UpdateRun(this.home));
  }
  #run = null;

  /**
   * What a click does, and for an install that's due a quit without one too.
   * One that didn't finish is gone on with, or the old release is put back.
   *
   * @type {Record<"install"|"finish"|"restore", import("../ui/updateprompt.sys.mjs").UpdateWay>}
   */
  #ways = { install: this.#way(), finish: this.#way({ isCut: true }), restore: this.#way({ isCut: true }) };

  #way({ isCut = false } = {}) {
    return {
      remember: version => this.run.remember(version),
      waits: (version, marker, isUnderWay) => this.#waits(version, marker, isUnderWay, isCut),
      forget: marker => this.run.forget(marker),
      command: () => {
        this.#copied = true;
        // What the words say of a quit goes by that.
        this.look();
        return lazy.INSTALL_COMMAND;
      },
    };
  }

  get #dir() {
    return PathUtils.join(this.home, "update");
  }

  get #file() {
    return PathUtils.join(this.#dir, "check.json");
  }

  get #on() {
    return this.#active && Services.prefs.getBoolPref(UPDATE_CHECK_PREF, false) && !waiterCalled();
  }

  /**
   * A pass or a click begins. After each wait it asks whether it may go on:
   * one that was ended meanwhile may not, however soon the check was on again.
   *
   * @returns {import("./updateready.sys.mjs").Work}
   */
  #begin() {
    const { signal } = this.#ending;
    return { signal, mayGoOn: () => !signal.aborted && this.#on };
  }

  /** The service's, at idle once zenius runs: the offer as the last check left it, then a check a day. */
  start() {
    this.#active = true;
    this.#startedAt = uptime();
    Services.prefs.addObserver(UPDATE_CHECK_PREF, this);
    for (const topic of ZEN_UPDATE_TOPICS) {
      Services.obs.addObserver(this, topic);
    }
    // At the first step of Zen's end, once nothing can call the quit off.
    lazy.AsyncShutdown.appShutdownConfirmed.addBlocker("zenius: an update that installs once Zen has quit", () => this.atQuit());
    return this.look({ start: true });
  }

  /** For good: at Zen's quit, and on a home with a waiter. What installs at the quit is atQuit()'s. */
  stop() {
    if (this.#active) {
      this.#active = false;
      Services.prefs.removeObserver(UPDATE_CHECK_PREF, this);
      for (const topic of ZEN_UPDATE_TOPICS) {
        Services.obs.removeObserver(this, topic);
      }
      clearTimeout(this.#timer);
      this.#endWork();
    }
  }

  /** Ends the passes and clicks under way, with the request or the program they wait for. */
  #endWork() {
    this.#ending.abort();
    this.#ending = new AbortController();
  }

  /** The switch, turned in about:config: off takes effect at once, on is a start. Or Zen's own update, which holds the offer. */
  observe(_subject, topic) {
    if (ZEN_UPDATE_TOPICS.includes(topic)) {
      this.look();
      return;
    }
    if (this.#on) {
      this.look({ start: true });
      return;
    }
    clearTimeout(this.#timer);
    // First, since ending the attempt runs its pass to the end at once.
    this.#clear();
    this.#endWork();
  }

  /**
   * One pass, after any under way: shows what the state file says, and asks
   * GitHub if that's due.
   *
   * @param {object} [opts]
   * @param {boolean} [opts.start]  a release's popup that's due may come up from
   *   the state file. In other passes only a good answer brings one, or the
   *   pass before, which has held it back
   * @returns {Promise<void>}
   */
  look({ start = false } = {}) {
    this.#passes = this.#passes
      .then(() => this.#pass(start))
      .catch(e => log("update check: a pass failed:", e.message));
    return this.#passes;
  }

  async #pass(start) {
    clearTimeout(this.#timer);
    const work = this.#begin();
    const source = updateSource(devProfile(), Services.prefs.getStringPref(DEV_URL_PREF, ""));
    if (!source || !(await this.#goesOn(work))) {
      return;
    }
    let wait = 0;
    try {
      const state = await this.#load();
      // The menu first: what's there to tell of has its line before any record goes.
      if ((await this.#show(state, start, work)) && start) {
        await this.#clearEnded(state);
      }
      wait = this.#untilDue(state);
      if (wait <= 0 && work.mayGoOn()) {
        await this.#ask(source, work);
      }
    } finally {
      // After a pass that failed too, or none would follow until Zen's next start.
      if (this.#on) {
        this.#timer = setTimeout(() => this.look(), wait > 0 ? Math.min(wait, this.tickMs) : this.tickMs);
      }
    }
  }

  /** Whether this pass or click may go on, with a look for a waiter's files too: they end the check for this process. */
  async #goesOn(work) {
    const name = work.mayGoOn() && (await this.#waiterFile());
    if (name && work.mayGoOn()) {
      log(`update check: over, since an installer's waiter brings this home its releases (${name})`);
      this.stop();
      this.#clear();
    }
    return work.mayGoOn();
  }

  /** The first of a waiter's files that's in this home, or null. */
  async #waiterFile() {
    for (const name of WAITER_FILES) {
      if (await IOUtils.exists(PathUtils.join(this.#dir, name))) {
        return name;
      }
    }
    return null;
  }

  /** Whether earlier quits left anything on record. */
  async #hasRecords() {
    const paths = await IOUtils.getChildren(this.#dir, { ignoreAbsent: true });
    return paths.some(path => /^(click|run|failed)-/.test(PathUtils.filename(path)));
  }

  /** What of that there is to tell the user (UpdateRun's left). */
  async #left() {
    const unread = e => log("update: the records of earlier installs can't be read:", e.message);
    return ((await this.#hasRecords()) && (await this.run.left(this.running).catch(unread))) || { isUnsettled: false, cut: null, failed: null, held: null, back: null };
  }

  /**
   * Those records go, where it's certain that nothing needs them any more. But
   * first, and on disk, `ran` takes the newest version that the user has gone
   * back from, or may go back from later:
   * - the one that runs now, but not while an install is still at work or was
   *   cut off halfway: it may be that one's, whose runtime is in before the rest;
   * - the ones that the records tell of. A release may have been too broken to
   *   come this far and note that it ran.
   */
  async #clearEnded({ latest, ran }) {
    const { isUnsettled, back } = await this.#left();
    const newest = [ran, back, isUnsettled ? null : this.running].filter(Boolean).sort(compareVersions).at(-1);
    let noted = ran;
    if (newest !== ran) {
      const saved = await this.#save({ ran: newest }, { flush: true }).catch(e => log("update check: couldn't record the newest version here:", e.message));
      noted = saved ? newest : ran;
    }
    if (await this.#hasRecords()) {
      await this.run.clearEnded(this.running, { latest, ran: noted }).catch(e => log("update: the records of earlier installs stay:", e.message));
    }
  }

  /**
   * Why only a click installs this release here, or null when a quit without
   * one may do too:
   * - the user has copied the install command in this run of Zen. They run it once
   *   Zen has quit, and it would find that quit's own install at work. That goes
   *   for each version, since the command brings the latest one by then;
   * - its last install failed, and the release itself was why (`held`). Each
   *   quit would copy all of zenius and put it back, for nothing;
   * - the user has gone back from its series, x.y, or from a newer one: from an
   *   install that's on record (`back`), or from one of an earlier start
   *   (`ran`). They wouldn't expect it at their next quit, nor a later patch.
   */
  #leftToClicks(version, { held, back }, { ran }) {
    if (this.#copied) {
      return "the user has copied the install command";
    }
    if (version === held) {
      return "its last install failed";
    }
    const from = [back, ran].find(each => each && compareSeries(version, each) <= 0);
    return from ? `the user has gone back from zenius ${from}` : null;
  }

  /**
   * Whether the user has heard that a quit installs this release, or is about to.
   * Without that no quit does it, and the words after an install that failed go
   * by the same (#failedOffer), so that they promise what the quit does:
   * - a popup has said so for its series;
   * - or its last install failed, after their click (`failed`), and that one's
   *   popup is about to: it's due, however long another doorhanger holds it back.
   *
   * @param {string} version
   * @param {import("./updaterun.sys.mjs").Failure|null} failed
   * @param {object} state  the state file's
   */
  #isAnnounced(version, failed, state) {
    const { popup } = state;
    const series = seriesOf(version);
    const wasSaid = this.#announced === series || (popup?.series === series && popup.how === "click");
    return wasSaid || (!!failed && this.#isPopupDue({ failed }, state));
  }

  /** How long until the next attempt, in ms; 0 or less when it's due. */
  #untilDue({ attemptedAt }) {
    const time = this.now();
    const day = within(attemptedAt, time, DAY) ? attemptedAt + DAY - time : 0;
    return Math.max(day, this.#startedAt + this.firstMs - uptime());
  }

  /**
   * One attempt: the latest version, and a new x.y made ready. A failure
   * leaves everything as it was but the attempt's time, so an x.y that was
   * ready stays on offer.
   */
  async #ask(source, work) {
    const limits = { timeoutMs: this.timeoutMs, stop: work.signal };
    try {
      // Written down first, so it counts whatever comes of it, Zen's quit
      // too. An attempt that can't be written down isn't made.
      await this.#save({ attemptedAt: this.now() });
      if (!work.mayGoOn()) {
        return;
      }
      const latest = await latestVersion(source, limits);
      const isNew = compareSeries(latest, this.running) > 0;
      if (isNew && (await this.#goesOn(work))) {
        await this.release.get(source, latest, limits);
      }
      // During a click, the next attempt sees to what this one found: the new
      // files are here by then.
      if (!clickUnderWay() && (await this.#goesOn(work)) && (await this.#show(await this.#save({ latest }), true, work)) && !(await this.run.isUnsettled())) {
        await this.release.tidy(isNew ? latest : null);
      }
    } catch (e) {
      log("update check: no answer this time:", e.message);
    }
  }

  /**
   * Puts the offer up, or takes it away, as `state` says and the release's
   * files allow. They're looked at when a popup may come, so not at each pass,
   * and again after a look that the Node on record was late for.
   *
   * What earlier quits left to tell of comes first. An install that didn't
   * finish has the offer's place until it's settled. One that failed gives the
   * offer its words, or without an offer, as when the release's files aren't
   * whole any more, it's there with the command. It says nothing any more once
   * the latest release is another one. Its popup, and that of one that didn't
   * finish, may come at any pass, whatever GitHub answers: another doorhanger may
   * have been up at the start, or the install came to nothing only since then.
   *
   * A Node that answers too late holds a popup back, since the next look may
   * find that a click works: until the next pass, which comes within the hour.
   * That one brings it as things are by then, or a Node that never answers
   * would leave the user without any.
   *
   * @param {object} state  the state file's
   * @param {boolean} mayOffer  whether a release's own popup may come in this pass
   * @param {import("./updateready.sys.mjs").Work} work
   * @returns {Promise<boolean>} whether it did: not once this pass may not go on, and not during a click
   */
  async #show(state, mayOffer, work) {
    const { latest } = state;
    const isNew = !!latest && compareSeries(latest, this.running) > 0;
    const left = await this.#left();
    const { cut } = left;
    const failed = !latest || latest === left.failed?.version ? left.failed : null;
    const mayPopUp = mayOffer || (!!(cut || failed) && this.#isPopupDue({ cut, failed }, state));
    let ready = null;
    let offer = null;
    if ((isNew || cut || failed) && !(await this.zenUpdateWaits())) {
      if (cut) {
        offer = await this.#cutOffer(cut, work);
      } else {
        if (isNew) {
          const holds = !mayPopUp && this.#ready?.version === latest && !this.#ready.late;
          ready = holds ? this.#ready : await this.release.look(latest, work);
        }
        offer = failed ? this.#failedOffer(failed, ready?.how ?? "command", left, state) : ready;
      }
    }
    if (!work.mayGoOn() || clickUnderWay()) {
      return false;
    }
    this.#ready = ready;
    if (!offer) {
      this.#clear();
      return true;
    }
    const quiet = !offer.cut && !offer.failed && !!this.#leftToClicks(offer.version, left, state);
    // After a good answer, one pass looks a second time.
    const wasHeldBack = !!this.#heldBack && this.#heldBack !== work;
    const isDue = (mayPopUp || wasHeldBack) && !quiet && this.#isPopupDue(offer, state);
    const isLate = !!ready?.late && !wasHeldBack;
    this.#heldBack = isDue && isLate ? work : null;
    const popUp = isDue && !isLate;
    if (popUp) {
      this.#popped = null;
    }
    this.#offer(offer, { popUp, quiet });
    return true;
  }

  /**
   * Whether the user hasn't had the popup that's due for this offer:
   * - for an install that didn't finish, one in each run of Zen while it
   *   stands: every update waits for it, and on a Mac nothing but the popup may
   *   show (docs/PROTOCOL.md);
   * - for one that failed, one. But quits without a click may each come to nothing
   *   for a reason outside the release: they have one for their x.y, with the
   *   install command, since no quit or click may ever do. That of a click counts
   *   as theirs only where it had the command too;
   * - for a new release, one for its x.y, and never within a week of the last.
   *
   * @param {Partial<import("../ui/updateprompt.sys.mjs").Offer>} offer
   * @param {object} state  the state file's
   */
  #isPopupDue({ version, cut, failed }, { popup, told }) {
    if (cut) {
      return !this.#cutTold;
    }
    if (failed) {
      const had = [told, this.#told].filter(Boolean);
      if (failed.wasClicked || !failed.isOutside) {
        return had.every(({ name }) => name !== failed.name);
      }
      return had.every(({ command }) => command !== seriesOf(failed.version));
    }
    return !popup || (compareSeries(version, popup.series) > 0 && !within(popup.at, this.now(), WEEK));
  }

  /**
   * @param {import("../ui/updateprompt.sys.mjs").Offer} offer
   * @param {object} opts
   * @param {boolean} opts.popUp  whether its popup comes up
   * @param {boolean} [opts.quiet]  whether it gets none: only a click installs
   *   it, and a popup says that a quit does
   */
  #offer(offer, { popUp, quiet = false }) {
    const { install, finish, restore } = this.#ways;
    lazy.updatePrompt.showPublic(offer, { way: offer.cut ? finish : install, backWay: restore, popUp, quiet, cameUp: shown => this.#cameUp(shown) });
  }

  /**
   * The offer of a release whose last install failed. Its words say that a quit
   * tries it again as well (`byQuit`) where a quit does: a click works, nothing
   * leaves the release to clicks, and it's announced. Or a popup is open, which
   * takes the words as they change: from then on it's announced (#cameUp). One that
   * came up while only the command would do has said nothing of a quit, and doesn't
   * come again by itself. When the menu's row brings it back, a quit still does
   * nothing until its words say so.
   * After a script that broke (scripts/update-helper.sh) it's the command: a
   * click would only run that script again.
   */
  #failedOffer(failed, looked, left, state) {
    const { version } = failed;
    const how = failed.reason === "broke" ? "command" : looked;
    const { isOpen } = lazy.updatePrompt;
    const byQuit = how === "click" && !this.#leftToClicks(version, left, state) && (isOpen || this.#isAnnounced(version, failed, state));
    return { version, how, failed: { ...failed, byQuit } };
  }

  /** How the app menu offers to go on with this install, which didn't finish: with a click, where its script can do its work, and another try can help after one that came to nothing. */
  async #cutOffer({ version, back, how, tried, reason, about }, { signal }) {
    const noClick = tried && !reason ? "a try after a click came to nothing" : "its records can't be read, or its script has changed";
    const why = how === "click" ? await this.release.whyNoScript(signal) : noClick;
    if (why) {
      log(`update: the install of zenius ${version ?? "(unknown)"} that didn't finish takes the command, not a click: ${why}`);
    }
    return { version, how: why ? "command" : "click", cut: { back, tried, reason, about } };
  }

  #clear() {
    if (Cu.isESModuleLoaded(PROMPT_MODULE)) {
      lazy.updatePrompt.clearPublic();
    }
  }

  /**
   * At the click, while Zen still runs: whether a quit would install this
   * release, or go on with its install that didn't finish. What can have
   * changed since it was offered is looked at again. When a click can't do it
   * any more, the offer gives the command, or goes until the next check has the
   * release ready again. A disk without room for the click's marker has none
   * for that script either.
   *
   * A click that's ended meanwhile is over at once, whatever it still waits
   * for, and changes nothing: the check may be on again, with a new offer up.
   * The same goes for one that the user is done with, as when they called their
   * own quit off: another click may have looked since, and what that one found
   * is what installs.
   *
   * @param {string|null} version
   * @param {{written: Promise<void>}} marker  the click's
   * @param {() => boolean} isUnderWay  whether that click still is
   * @param {boolean} isCut  whether it's for an install that didn't finish
   */
  async #waits(version, { written }, isUnderWay, isCut) {
    const { signal, mayGoOn } = this.#begin();
    const work = { signal, mayGoOn: () => isUnderWay() && mayGoOn() };
    const ended = new Promise(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }));
    const lookAtCut = async () => {
      const cut = await this.run.cutOff();
      const isMarked = await written.then(() => true, e => log("update: the click can't be written down:", e.message));
      return cut && this.#cutOffer(isMarked ? cut : { ...cut, how: "command", tried: true, reason: null }, work);
    };
    const look = async () => {
      if (!isCut) {
        await written;
      }
      if (await this.zenUpdateWaits()) {
        return null;
      }
      return isCut ? lookAtCut() : this.release.look(version, work);
    };
    const found = await Promise.race([look(), ended]);
    if (!(await this.#goesOn(work))) {
      log(`update: the click for zenius ${version} is over before it has looked, so it asks for no quit and changes nothing`);
      return false;
    }
    if (!isCut) {
      this.#ready = found;
    }
    if (found?.how === "click") {
      return true;
    }
    if (found) {
      this.#offer(found, { popUp: true });
    } else {
      log(`update: zenius ${version} can't be installed at a quit now, so Zen stays open and the offer goes`);
      this.#clear();
    }
    return false;
  }

  /**
   * Zen's quit is final, and its windows have closed: starts the install of
   * the release that's due, which Zen waits for, but no longer than quitMs. By
   * now anything can have changed since the offer, or the click.
   */
  async atQuit() {
    const due = Cu.isESModuleLoaded(PROMPT_MODULE) ? lazy.updatePrompt.dueAtQuit() : null;
    const how = due && Object.keys(this.#ways).find(name => this.#ways[name] === due.way);
    this.stop();
    if (!how) {
      return;
    }
    const began = uptime();
    const { promise: late, resolve } = Promise.withResolvers();
    const timer = setTimeout(() => {
      log(`update: Zen's quit doesn't wait any longer for the install of zenius ${due.version} to start`);
      resolve();
    }, this.quitMs);
    await Promise.race([this.#install(how, due, this.#ready ?? {}), late]);
    clearTimeout(timer);
    log(`update: Zen's quit waited ${Math.round(uptime() - began)} ms for that`);
  }

  /** @param {"install"|"finish"|"restore"} how */
  async #install(how, { version, marker }, { node, boot }) {
    try {
      const held = await this.#heldAtQuit(version, !!marker);
      if (held) {
        log(`update: zenius ${version} doesn't install at this quit, since ${held}`);
        if (marker) {
          this.#ways[how].forget(marker);
        }
        // That of a click that was just over, too.
        await this.#run?.forgotten;
        return;
      }
      if (how !== "install") {
        await this.run.goOn(how, marker);
        return;
      }
      const ready = await this.release.files(version);
      if (!ready) {
        throw Object.assign(new Error("its files aren't whole any more"), { reason: "files" });
      }
      await this.run.start(ready, { node, boot, marker });
    } catch (e) {
      log(`update: the install of zenius ${version} didn't start:`, e.message);
      // One that didn't finish is on record as that already, and so is this try.
      if (how === "install") {
        await this.run.noteNotStarted(version, marker, e).catch(why => log("update: that can't be written down:", why.message));
      }
    }
  }

  /**
   * Why nothing installs at this quit, after all, or null. A restart comes with
   * the same notice as any quit, and the script would wait for a Zen that's
   * back at once. An update of Zen's own that came since the click doesn't hold
   * the install up: Zen's next start applies that one either way, and the user
   * was told that Zen opens again. Nor does an earlier install, which may still
   * be at work as the user has opened Zen again meanwhile: the click's script
   * waits for that one, and then there's Zen to open. A quit without a click
   * has nothing to add to one that may be at work, or that was cut off halfway,
   * and leaves alone what's left to clicks. Nor does it install what isn't
   * announced (#isAnnounced): the popup for this x.y may still have to wait its
   * week.
   */
  async #heldAtQuit(version, clicked) {
    if (this.restarting()) {
      return "Zen starts again by itself";
    }
    if (!Services.prefs.getBoolPref(UPDATE_CHECK_PREF, false)) {
      return "the check is turned off";
    }
    if (waiterCalled() || (await this.#waiterFile())) {
      return "an installer's waiter brings this home its releases";
    }
    if (clicked) {
      return null;
    }
    const left = await this.run.left(this.running);
    if (left.isUnsettled) {
      return "an earlier install may not be over yet";
    }
    // The popup may have come up just now.
    await this.#saves;
    const state = await this.#load();
    const why = this.#leftToClicks(version, left, state);
    if (why) {
      return `${why}, and only a click installs it now`;
    }
    const failed = left.failed?.version === version ? left.failed : null;
    if (!this.#isAnnounced(version, failed, state)) {
      return "no popup has told the user yet that it would";
    }
    return (await this.zenUpdateWaits()) ? "Zen's own update waits for its next start" : null;
  }

  /**
   * The doorhanger is in front of the user, with this offer: they have had its
   * popup. Recorded now and not when it was asked for, since Firefox holds it
   * back until the user comes to Zen. It's drawn again each time they come back,
   * which is the same popup.
   *
   * A release's own counts as the popup for its series, and says that a quit
   * installs it only where a click works. One of an install that failed counts
   * for its series too when it says that (#failedOffer), also when it does so
   * only later, while it's up. But the next series' needn't wait a week after it.
   * One of an install that didn't finish says nothing of a series, and may not
   * even know the version.
   *
   * @param {import("../ui/updateprompt.sys.mjs").Offer} offer
   */
  #cameUp({ version, how, failed, cut }) {
    if (cut) {
      this.#cutTold = true;
      return;
    }
    const series = seriesOf(version);
    const announces = failed ? failed.byQuit : how === "click";
    const hasCommand = how === "command" || !!failed?.hasCommand;
    /** The state file's `told` from now on. */
    const toldOf = told => ({ name: failed.name, command: failed.isOutside && hasCommand ? series : told?.command });
    if (failed) {
      this.#told = toldOf(this.#told);
    }
    if (announces) {
      this.#announced = series;
    }
    const popped = `${failed?.name ?? series} ${announces} ${hasCommand}`;
    if (popped === this.#popped) {
      return;
    }
    this.#popped = popped;
    const at = this.now();
    this.#save(({ popup, told }) => {
      if (failed) {
        return { told: toldOf(told), ...(announces && { popup: { series, at: popup?.at ?? 0, how } }) };
      }
      const later = popup ? compareSeries(version, popup.series) : 1;
      const says = later === 0 && announces && popup.how !== "click";
      return later > 0 || says ? { popup: { series, at, how } } : null;
    }).catch(e => log("update check: couldn't record the popup:", e.message));
  }

  /** The state file's fields. One that's missing, or edited by hand, counts for nothing, and the others for what they say. */
  async #load() {
    const read = (await IOUtils.readJSON(this.#file).catch(() => null)) ?? {};
    return Object.fromEntries(Object.entries(FIELDS).filter(([name, isSound]) => isSound(read[name])).map(([name]) => [name, read[name]]));
  }

  /**
   * Changes the state file.
   *
   * @param {object|((state: object) => object|null)} change  the fields that
   *   change, or by what it holds by then, null for none
   * @param {{flush?: boolean}} [opts]  writePrivate's
   * @returns {Promise<object>} the new state
   */
  #save(change, opts) {
    const saved = this.#saves.then(async () => {
      const was = await this.#load();
      const fields = typeof change === "function" ? change(was) : change;
      const state = { ...was, ...fields };
      if (fields) {
        await ensurePrivateDir(this.#dir, this.home);
        await writePrivateJSON(this.#file, state, opts);
      }
      return state;
    });
    this.#saves = saved.catch(() => {});
    return saved;
  }
}
