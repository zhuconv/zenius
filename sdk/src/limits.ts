// The MCP server's limits (mcp.ts), and the bound the CLI's guidance gives a
// held turn, on their own so that the docs (docs.ts) and the guidance
// (errors.ts) can state them without importing the server.

/**
 * How long an agent whose host doesn't tell it when a background command
 * exits (Codex, agy) keeps its turn on `zenius wait <id> --timeout`, in
 * seconds (skill/guide.md, "User control"; issue #5). A present user's step
 * takes minutes. Past this, the open turn's polls only grow the agent's
 * context, while a user who stepped away pays one message: the agent ends its
 * turn and asks for one after Resume agent.
 */
export const HELD_TURN_WAIT_S = 15 * 60;

/** What read_page returns at most: a client shows about 25k tokens of a result. */
export const MAX_SNAPSHOT_CHARS = 60_000;
/** What evaluate returns at most. */
export const MAX_RESULT_CHARS = 20_000;
/**
 * look_at_page's image. The runtime paints and encodes it to fit
 * (page.look), and takes these numbers as arguments, so they live here
 * alone.
 *
 * Its size fits Claude's standard tier, and both Claude Code and Codex give
 * their models an image of that size as it is. A larger one is shrunk before
 * the model sees it, so the points the result maps back to the page would be
 * wrong. Gemini's CLI gives its model far less, whatever these numbers say
 * (measured with agy 1.6.1): an image over 10,240 bytes, before base64, only
 * as the path of a file, and a result's text over 10,240 bytes, all of it
 * together, without its middle.
 */
/** The image's longer side at most, in px: Claude's standard tier. */
export const LOOK_MAX_EDGE = 1568;
/** Its visual tokens at most: Claude's standard tier, which counts one for each square of LOOK_TOKEN_PX px it touches. */
export const LOOK_MAX_TOKENS = 1568;
/** The side of the square that counts as one visual token, in px. */
export const LOOK_TOKEN_PX = 28;
/**
 * Its bytes at most, before base64. The agents' clients set it (measured with
 * Claude Code 2.1.354 and Codex 0.177.3): Claude Code re-encodes an image
 * over 512,000 bytes as a JPEG of its own, and with one over about 786,000
 * codex-acp tells the sidebar of the result only as its JSON in a text, cut
 * in the middle. Neither scales an image of LOOK_MAX_EDGE and
 * LOOK_MAX_TOKENS.
 */
export const LOOK_MAX_BYTES = 500_000;
/** The JPEG qualities to try, in order, when its PNG is over LOOK_MAX_BYTES: the best first, so an image loses only what it must. */
export const LOOK_JPEG_QUALITIES = [0.85, 0.7, 0.55];
/** How much smaller, each step, when no quality fits LOOK_MAX_BYTES. */
export const LOOK_SHRINK = 0.75;
/** CSS pixels per image pixel above which text is hard to read, body text of 16 px being under 6 px there: the result says to look at parts. */
export const LOOK_READABLE_K = 3;
/**
 * A task's name at most, in characters: open's result shows it whole, which
 * is how the agent sidebar learns which task its chat started.
 */
export const TASK_NAME_MAX = 80;
/**
 * wait's limits, in seconds: a page condition, and the user's hand back.
 * Codex gives a tool call 60 s unless tool_timeout_sec says more, so neither
 * wait goes past 50 s unless the agent asks.
 */
export const WAIT_DEFAULT_S = 10;
export const WAIT_MAX_S = 50;
export const WAIT_USER_MAX_S = 600;
export const WAIT_USER_DEFAULT_S = 50;
/**
 * report_problem answers within 50 s of its start unless the agent asks for
 * a longer wait, as wait does: past Codex's 60 s the agent would get a
 * timeout instead of "still waiting". doctor's checks get 15 s at most (on
 * the daily instance, its probe of the sidebar's zenius mcp alone may take
 * 10 s), and the user what's left once the report is composed, at least
 * 10 s. The card stays up when the wait ends.
 */
export const REPORT_CALL_S = 50;
export const REPORT_DOCTOR_MS = 15_000;
export const REPORT_WAIT_MIN_S = 10;
/**
 * The script tool's limit, in seconds: 50 unless the agent asks, at most
 * 600. Every call also stays within the client's tool timeout less
 * CALL_MARGIN_S (TOOL_TIMEOUT_S below), so the server answers first.
 */
export const SCRIPT_DEFAULT_S = 50;
export const SCRIPT_MAX_S = 600;
/**
 * The client's tool timeout, which the agent sidebar passes as
 * ZENIUS_TOOL_TIMEOUT. Without it: Codex's default, 60 s, for Codex and any
 * client the server doesn't know; none for Claude Code, whose default is
 * about 27.8 hours. A call stays within it less CALL_MARGIN_S, and never
 * under CALL_MIN_S.
 */
export const TOOL_TIMEOUT_S = 60;
export const CALL_MARGIN_S = 10;
export const CALL_MIN_S = 5;
/** The only pages open and goto load: a file:, data: or browser URL would reach past the web. */
export const WEB_PROTOCOLS = ["http:", "https:"] as const;
