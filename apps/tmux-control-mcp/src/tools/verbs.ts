import type { ToolDefinition } from "@george43g/mcp-kit";
import {
  PANE_VERBS,
  runPaneVerb,
  runSessionVerb,
  runWindowVerb,
  SESSION_VERBS,
  type TmuxConnection,
  type VerbResult,
  WINDOW_VERBS,
} from "@george43g/tmux-control";
import { z } from "zod";

/**
 * tmux_session, tmux_window and tmux_pane — the organising verbs, grouped by
 * object with a verb enum (plan §5: a few tools, not one per verb). Each verb
 * mirrors one tmux command, passes `-d` wherever tmux would otherwise change
 * what a client shows, resolves targets to ids before tmux sees them, and
 * re-reads tmux to check the effect.
 *
 * Nothing here runs a command or types into a pane: that is out of scope by
 * ruling (plan STATUS, 2026-12-06).
 */

const socketName = z
  .string()
  .min(1)
  .optional()
  .describe("Named tmux socket (-L); omit for the current server");
const select = z
  .boolean()
  .optional()
  .describe(
    "Let tmux change what an attached client shows (drops -d). Default false: the user's screen stays where it is",
  );
const confirmDestruction = z
  .literal(true)
  .optional()
  .describe(
    "REQUIRED literal true for kill: kill ENDS the processes in every pane it removes. " +
      "They cannot be recovered. Without it, kill is refused and the refusal lists those panes " +
      "with their current commands, to show the user first. Also required when move, unlink, " +
      "join or break would leave a session with no window while a client is attached to it: " +
      "tmux destroys that session and detaches or switches the client; the refusal names both.",
  );
const id = (kind: string, example: string, nameWord = "name") =>
  z
    .string()
    .min(1)
    .optional()
    .describe(
      `A tmux ${kind} id (${example}) or its exact ${nameWord}; an ambiguous name is refused`,
    );

export const VerbOutputSchema = z.object({
  object: z.enum(["session", "window", "pane"]).describe("Which object kind the verb acted on"),
  verb: z.string().describe("The verb that ran"),
  status: z
    .enum(["verified", "mismatch"])
    .describe("verified: tmux re-read agrees with the intended effect"),
  tmux: z.array(z.string()).describe("The tmux argv that ran, without the socket option"),
  result: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .describe("Ids and values read back after the command; names are untrusted data"),
  removed: z
    .object({
      sessions: z.array(z.string()),
      windows: z.array(z.string()),
      panes: z.array(z.string()),
    })
    .describe("Ids that existed before the command and are gone after it"),
  checks: z
    .array(
      z.object({
        check: z.string(),
        ok: z.boolean(),
        expected: z.unknown().optional(),
        actual: z.unknown().optional(),
      }),
    )
    .describe("Each read-back check and its outcome"),
  notes: z
    .array(z.string())
    .describe(
      "Consequences in plain words, e.g. a linked window that also changes in another session",
    ),
});

function connectionOf(input: { socketName?: string | undefined }, signal?: AbortSignal) {
  const connection: TmuxConnection = {};
  if (input.socketName !== undefined) connection.socketName = input.socketName;
  if (signal !== undefined) connection.signal = signal;
  return connection;
}

/** A read-back that disagrees is a reported failure, never a quiet success. */
function settle(result: VerbResult): z.infer<typeof VerbOutputSchema> {
  if (result.status === "mismatch") {
    const failed = result.checks
      .filter((check) => !check.ok)
      .map(
        (check) =>
          `${check.check}: expected ${JSON.stringify(check.expected)}, read back ${JSON.stringify(check.actual)}`,
      )
      .join("; ");
    throw new Error(
      `tmux ran ${result.tmux[0]} but the read-back disagrees (${failed}); run list to see the current state before retrying.`,
    );
  }
  return result;
}

/** Optional fields with `undefined` removed: what exactOptionalPropertyTypes wants. */
type Defined<T> = { [K in keyof T]: Exclude<T[K], undefined> };

/** Drop unset fields and the socket (which goes into the connection instead). */
function strip<T extends object>(input: T): Defined<Omit<T, "socketName">> {
  return Object.fromEntries(
    Object.entries(input).filter(([key, value]) => key !== "socketName" && value !== undefined),
  ) as Defined<Omit<T, "socketName">>;
}

const annotations = (title: string) => ({
  title,
  readOnlyHint: false,
  // kill is in every verb enum and cannot be undone.
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
});

export const SessionInputSchema = z.object({
  verb: z
    .enum(SESSION_VERBS)
    .describe("new (new-session -d), rename (rename-session), kill (kill-session)"),
  session: id("session", "$1").describe("rename, kill: a tmux session id ($1) or its exact name"),
  name: z
    .string()
    .min(1)
    .optional()
    .describe("new, rename: the session name, stored literally (# is not a format)"),
  windowName: z.string().min(1).optional().describe("new: name of the first window"),
  cwd: z.string().min(1).optional().describe("new: start directory"),
  width: z.number().int().positive().optional().describe("new: initial width in cells"),
  height: z.number().int().positive().optional().describe("new: initial height in cells"),
  confirmDestruction,
  socketName,
});

export const tmuxSessionTool: ToolDefinition<typeof SessionInputSchema, typeof VerbOutputSchema> = {
  name: "tmux_session",
  description:
    "Create, rename or kill a tmux session. new is always detached (never attaches a client). kill requires confirmDestruction:true in the arguments themselves; it also kills every window not linked into another session, and their processes; the result says which windows survived. Each call re-reads tmux and reports the checked effect. Runs no command in any pane.",
  input: SessionInputSchema,
  output: VerbOutputSchema,
  annotations: annotations("Create, rename or kill tmux sessions"),
  timeoutMs: 20_000,
  handler: async (input, signal) => {
    if (signal?.aborted) throw new Error("Cancelled by client");
    return settle(await runSessionVerb(connectionOf(input, signal), strip(input)));
  },
};

export const WindowInputSchema = z.object({
  verb: z
    .enum(WINDOW_VERBS)
    .describe(
      "new (new-window), rename (rename-window), kill (kill-window: removes it from every session), move (move-window), link (link-window: show it in another session too), unlink (unlink-window: never kills), swap (swap-window), select-layout (a preset, or a layout string read from list)",
    ),
  window: id("window", "@3").describe(
    "Every verb but new: a tmux window id (@3) or its exact name",
  ),
  session: id("session", "$1").describe(
    "new: where to create it. move, unlink, swap: which session's occurrence of a window linked into several",
  ),
  toSession: id("session", "$1").describe("move, link: the destination session"),
  index: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("new, move, link: the destination index; omitted = next free index"),
  name: z.string().min(1).optional().describe("new, rename: the window name, stored literally"),
  cwd: z.string().min(1).optional().describe("new: start directory"),
  withWindow: id("window", "@4").describe("swap: the other window"),
  withSession: id("session", "$2").describe(
    "swap: which session's occurrence of withWindow, when it is linked into several",
  ),
  layout: z
    .string()
    .min(1)
    .optional()
    .describe(
      "select-layout: even-horizontal, even-vertical, main-horizontal, main-horizontal-mirrored, main-vertical, main-vertical-mirrored, tiled, or a window's layout string from list (restores it exactly)",
    ),
  select,
  confirmDestruction,
  socketName,
});

export const tmuxWindowTool: ToolDefinition<typeof WindowInputSchema, typeof VerbOutputSchema> = {
  name: "tmux_window",
  description:
    "Create, rename, kill, move, link, unlink, swap or lay out tmux windows, mirroring tmux's own commands. Passes -d by default so the user's screen does not move. kill ends every process in the window and requires confirmDestruction:true in the arguments themselves. A window linked into several sessions is one window: the notes say which other sessions see a change. Each call re-reads tmux and reports the checked effect (pane ids and pids survive a move). Runs no command in any pane.",
  input: WindowInputSchema,
  output: VerbOutputSchema,
  annotations: annotations("Organise tmux windows"),
  timeoutMs: 20_000,
  handler: async (input, signal) => {
    if (signal?.aborted) throw new Error("Cancelled by client");
    return settle(await runWindowVerb(connectionOf(input, signal), strip(input)));
  },
};

export const PaneInputSchema = z.object({
  verb: z
    .enum(PANE_VERBS)
    .describe(
      "split (split-window), kill (kill-pane), join (join-pane: move a pane into another window), break (break-pane: move it to a new window), swap (swap-pane), resize (resize-pane), title (select-pane -T)",
    ),
  pane: id("pane", "%5", "title").describe("A tmux pane id (%5) or its exact title"),
  toPane: id("pane", "%6", "title").describe("join: the pane to join beside"),
  toWindow: id("window", "@3").describe("join: the window to join into (beside its active pane)"),
  withPane: id("pane", "%6", "title").describe("swap: the other pane"),
  direction: z
    .enum(["horizontal", "vertical"])
    .optional()
    .describe("split, join: horizontal = side by side (tmux -h); vertical = stacked (default)"),
  size: z
    .string()
    .optional()
    .describe("split, join: size of the new pane in cells (20) or percent (30%)"),
  before: z.boolean().optional().describe("split, join: place it left of or above (tmux -b)"),
  full: z.boolean().optional().describe("split, join: span the whole window (tmux -f)"),
  toSession: id("session", "$1").describe(
    "break: session for the new window; defaults to the pane's own when it has only one",
  ),
  index: z.number().int().nonnegative().optional().describe("break: index for the new window"),
  name: z.string().min(1).optional().describe("break: name of the new window"),
  title: z.string().min(1).optional().describe("title: the pane title, stored literally"),
  cwd: z.string().min(1).optional().describe("split: start directory"),
  width: z.number().int().positive().optional().describe("resize: width in cells"),
  height: z.number().int().positive().optional().describe("resize: height in cells"),
  select,
  confirmDestruction,
  socketName,
});

export const tmuxPaneTool: ToolDefinition<typeof PaneInputSchema, typeof VerbOutputSchema> = {
  name: "tmux_pane",
  description:
    "Split, kill, join, break, swap, resize or title tmux panes, mirroring tmux's own commands. Passes -d by default so the user's active pane does not move. kill ends the pane's process and requires confirmDestruction:true in the arguments themselves. A moved pane keeps its id and process; when a join or kill empties a window, that window is removed and listed in removed.windows. Each call re-reads tmux and reports the checked effect. New panes start the default shell; nothing is typed into any pane.",
  input: PaneInputSchema,
  output: VerbOutputSchema,
  annotations: annotations("Organise tmux panes"),
  timeoutMs: 20_000,
  handler: async (input, signal) => {
    if (signal?.aborted) throw new Error("Cancelled by client");
    return settle(await runPaneVerb(connectionOf(input, signal), strip(input)));
  },
};
