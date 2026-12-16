import {
  readTmuxSnapshot,
  runTmux,
  type TmuxConnection,
  TmuxUnavailableError,
} from "./adapter/read.js";
import type { TmuxPane, TmuxSession, TmuxSlot, TmuxSnapshot } from "./model.js";
import { linkedWindowNote } from "./preview.js";
import {
  resolvePane,
  resolveSession,
  resolveSlot,
  resolveWindow,
  sessionIndexTarget,
  slotsOfWindow,
  slotTarget,
  TmuxTargetError,
} from "./targets.js";

/**
 * A slot's key, plus the same window's slot in every other session of its
 * group: moving the window out of one grouped session takes it out of all of
 * them, so all of them can be left empty.
 */
function withGroupMates(snapshot: TmuxSnapshot, slot: TmuxSlot): Set<string> {
  const group = snapshot.sessions.find((session) => session.id === slot.sessionId)?.group;
  const mates = new Set(
    snapshot.sessions
      .filter((session) => group !== undefined && session.group === group)
      .map((session) => session.id),
  );
  return new Set([
    slot.key,
    ...snapshot.slots
      .filter((other) => other.windowId === slot.windowId && mates.has(other.sessionId))
      .map((other) => other.key),
  ]);
}

/**
 * The group two sessions share, when they are in the same one. For `link`
 * there is no source session: a window already in one session of the target's
 * group is already shown in the target.
 */
function sharesWindows(
  snapshot: TmuxSnapshot,
  windowId: string,
  toId: string,
  fromId: string | undefined,
): string | undefined {
  const group = snapshot.sessions.find((session) => session.id === toId)?.group;
  if (group === undefined) return undefined;
  const sources =
    fromId === undefined
      ? slotsOfWindow(snapshot, windowId).map((slot) => slot.sessionId)
      : [fromId];
  const grouped = snapshot.sessions.some(
    (session) => session.id !== toId && session.group === group && sources.includes(session.id),
  );
  return grouped ? group : undefined;
}

/**
 * The organising verbs (plan §5): one-to-one with tmux, grouped by object.
 *
 * Every verb resolves its targets to ids against a fresh snapshot, runs ONE
 * tmux command as an argv array through the adapter, then re-reads and checks
 * the effect. A check that fails makes the result a `mismatch`, never a quiet
 * success.
 *
 * Out of scope by ruling (plan STATUS, 2026-12-06): anything that executes a
 * command or types into a program — `send`, raw `send-keys`, `run`,
 * `respawn`. New sessions, windows and panes start tmux's default shell; no
 * verb takes a command.
 */
export const SESSION_VERBS = ["new", "rename", "kill"] as const;
export const WINDOW_VERBS = [
  "new",
  "rename",
  "kill",
  "move",
  "link",
  "unlink",
  "swap",
  "select-layout",
] as const;
export const PANE_VERBS = ["split", "kill", "join", "break", "swap", "resize", "title"] as const;
export const LAYOUT_PRESETS = [
  "even-horizontal",
  "even-vertical",
  "main-horizontal",
  "main-horizontal-mirrored",
  "main-vertical",
  "main-vertical-mirrored",
  "tiled",
] as const;

export type SessionVerb = (typeof SESSION_VERBS)[number];
export type WindowVerb = (typeof WINDOW_VERBS)[number];
export type PaneVerb = (typeof PANE_VERBS)[number];

export interface SessionVerbInput {
  verb: SessionVerb;
  /** Target session (`$n` or exact name); rename and kill. */
  session?: string;
  /** New session name (new, rename). */
  name?: string;
  /** Name for the new session's first window (new). */
  windowName?: string;
  /** Start directory (new). */
  cwd?: string;
  width?: number;
  height?: number;
  /**
   * kill only: must be literally true. kill ENDS the processes in every pane it
   * removes, and they cannot be recovered; without it, kill is refused and the
   * refusal names those panes.
   */
  confirmDestruction?: boolean;
}

export interface WindowVerbInput {
  verb: WindowVerb;
  /** Target window (`@n` or exact name); every verb except new. */
  window?: string;
  /** Which session's occurrence of a linked window (move, unlink, swap); where to create (new). */
  session?: string;
  /** Destination session (move, link). */
  toSession?: string;
  /** Destination index; omitted = the next free index (new, move, link). */
  index?: number;
  /** Window name (new, rename). */
  name?: string;
  /** Start directory (new). */
  cwd?: string;
  /** The other window (swap). */
  withWindow?: string;
  /** Which session's occurrence of withWindow (swap). */
  withSession?: string;
  /** A preset name or a `#{window_layout}` string (select-layout). */
  layout?: string;
  /** Let tmux change what a client shows (drops `-d`). Default false. */
  select?: boolean;
  /**
   * kill only: must be literally true. kill ENDS the processes in every pane it
   * removes, and they cannot be recovered; without it, kill is refused and the
   * refusal names those panes.
   */
  confirmDestruction?: boolean;
}

export interface PaneVerbInput {
  verb: PaneVerb;
  /** Target pane (`%n` or exact title). */
  pane?: string;
  /** join: the pane to join beside. */
  toPane?: string;
  /** join: the window to join into (beside its active pane). */
  toWindow?: string;
  /** swap: the other pane. */
  withPane?: string;
  /** split, join: `horizontal` = side by side (tmux -h); `vertical` = stacked (tmux -v, default). */
  direction?: "horizontal" | "vertical";
  /** split, join: size in cells, or `N%`. */
  size?: string;
  /** split, join: put the new pane left of / above the target (tmux -b). */
  before?: boolean;
  /** split, join: span the full window width or height (tmux -f). */
  full?: boolean;
  /** break: destination session; defaults to the pane's own session when it has one. */
  toSession?: string;
  /** break: destination index. */
  index?: number;
  /** break: name of the new window. */
  name?: string;
  /** title: the pane title. */
  title?: string;
  /** split: start directory. */
  cwd?: string;
  /** resize: target width and height in cells. */
  width?: number;
  height?: number;
  /** Let tmux change what a client shows (drops `-d`). Default false. */
  select?: boolean;
  /**
   * kill only: must be literally true. kill ENDS the processes in every pane it
   * removes, and they cannot be recovered; without it, kill is refused and the
   * refusal names those panes.
   */
  confirmDestruction?: boolean;
}

export interface VerbCheck {
  check: string;
  ok: boolean;
  expected?: unknown;
  actual?: unknown;
}

export interface VerbResult {
  object: "session" | "window" | "pane";
  verb: string;
  /** `mismatch` = tmux accepted the command but the read-back disagrees. */
  status: "verified" | "mismatch";
  /** The tmux argv that ran, without the socket option. */
  tmux: string[];
  /** Ids and values read back after the command. */
  result: Record<string, string | number | boolean | null>;
  /** Objects that existed before and are gone after. */
  removed: { sessions: string[]; windows: string[]; panes: string[] };
  checks: VerbCheck[];
  /** Plain-words consequences: linked windows seen in other sessions. */
  notes: string[];
}

/**
 * tmux(1), PARSING SYNTAX: "a trailing semicolon is also interpreted as a
 * command separator", even at the end of one argv argument. So `x;` would be
 * stored as `x` and every later argument would start a new tmux command.
 * tmux documents `\;` as the escaped form; it reads back as `;` (measured,
 * verbs.integration.test.ts). Only the final character matters.
 */
export function argText(text: string): string {
  return text.endsWith(";") ? `${text.slice(0, -1)}\\;` : text;
}

/**
 * tmux expands formats in names, titles and start directories
 * (`rename-window 'a#{pid}'` stores the server pid, and `#(…)` runs a shell
 * command). `##` is tmux's literal `#`, so this keeps caller text literal.
 * A trailing `;` is escaped too ({@link argText}).
 */
export function literal(text: string): string {
  return argText(text.replaceAll("#", "##"));
}

const CONTROL = /[\u0000-\u001f\u007f]/;

function text(value: string | undefined, field: string, verb: string): string {
  if (value === undefined || value.length === 0) {
    throw new TmuxTargetError(`${verb} needs ${field}.`, "invalid");
  }
  if (CONTROL.test(value)) {
    throw new TmuxTargetError(`${field} must not contain control characters.`, "invalid");
  }
  return value;
}

function optionalText(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (value.length === 0 || CONTROL.test(value)) {
    throw new TmuxTargetError(
      `${field} must be non-empty text without control characters.`,
      "invalid",
    );
  }
  return value;
}

function need(value: string | undefined, field: string, verb: string): string {
  if (value === undefined) throw new TmuxTargetError(`${verb} needs ${field}.`, "invalid");
  return value;
}

function size(value: string | undefined): string[] {
  if (value === undefined) return [];
  if (!/^\d{1,4}%?$/.test(value)) {
    throw new TmuxTargetError(
      `size must be cells (e.g. 20) or a percentage (e.g. 30%), got ${JSON.stringify(value)}.`,
      "invalid",
    );
  }
  return ["-l", value];
}

function cells(value: number | undefined, flag: string, field: string): string[] {
  if (value === undefined) return [];
  if (!Number.isInteger(value) || value < 1 || value > 10_000) {
    throw new TmuxTargetError(`${field} must be a positive whole number of cells.`, "invalid");
  }
  return [flag, String(value)];
}

/** The classic `#{window_layout}` form: checksum, size, offsets, then cells. */
const LAYOUT_STRING = /^[0-9a-f]{4},\d+x\d+,\d+,\d+[0-9x,{}[\]]*$/;

/**
 * tmux 3.7b prints `#{window_layout}` as JSON (`{"V":2,"L":{…}}`, measured on a
 * private server 2026-12-06); older servers print the checksum form. Either is
 * accepted exactly as read, so the round trip needs no conversion.
 */
function isJsonLayout(layout: string): boolean {
  if (!layout.startsWith("{") || layout.length > 65_536) return false;
  try {
    const parsed = JSON.parse(layout) as { V?: unknown; L?: unknown };
    return typeof parsed.V === "number" && typeof parsed.L === "object" && parsed.L !== null;
  } catch {
    return false;
  }
}

function layoutArg(value: string | undefined): string {
  const layout = need(value, "layout", "select-layout");
  if (
    (LAYOUT_PRESETS as readonly string[]).includes(layout) ||
    LAYOUT_STRING.test(layout) ||
    isJsonLayout(layout)
  ) {
    return layout;
  }
  throw new TmuxTargetError(
    `layout must be one of ${LAYOUT_PRESETS.join(", ")} or a #{window_layout} string read from list.`,
    "invalid",
  );
}

/**
 * kill is refused unless confirmed (browser-tab's `cut_tabs` contract). The
 * refusal is read from tmux first and names every pane whose process would
 * end, with its current command, so the agent can show the user exactly what
 * it is about to destroy.
 */
export class TmuxConfirmationRequiredError extends Error {
  readonly code = "E_CONFIRM_REQUIRED";
  constructor(
    readonly command: string,
    readonly panes: readonly { paneId: string; command: string }[],
  ) {
    const listed = panes
      .map((pane) => `${pane.paneId} (${JSON.stringify(pane.command.slice(0, 64))})`)
      .join(", ");
    super(
      `${command} would end ${panes.length} pane${panes.length === 1 ? "" : "s"} and the processes in ${
        panes.length === 1 ? "it" : "them"
      }: ${listed || "none"}. This cannot be undone. Show the user what will end; pass confirmDestruction: true (CLI --confirm-destruction) only once they agree.`,
    );
    this.name = "TmuxConfirmationRequiredError";
  }
}

function requireConfirmation(
  confirmed: boolean | undefined,
  command: string,
  panes: readonly TmuxPane[],
): void {
  if (confirmed === true) return;
  throw new TmuxConfirmationRequiredError(
    command,
    panes.map((pane) => ({ paneId: pane.id, command: pane.command })),
  );
}

/**
 * tmux destroys a session left with no slot, and a client attached to it is
 * detached or switched: the user's screen moves (Codex P3 on #228). Refused
 * like kill, naming the session and its clients, unless confirmed.
 */
export class TmuxSessionRemovalConfirmationError extends Error {
  readonly code = "E_CONFIRM_REQUIRED";
  constructor(
    readonly command: string,
    readonly sessions: readonly { sessionId: string; name: string; clients: string[] }[],
  ) {
    const listed = sessions
      .map(
        (session) =>
          `${session.sessionId} (${JSON.stringify(session.name.slice(0, 64))}; attached: ${session.clients.join(", ")})`,
      )
      .join(", ");
    super(
      `${command} would leave ${sessions.length === 1 ? "a session" : "sessions"} with no window, so tmux destroys ${
        sessions.length === 1 ? "it" : "them"
      } and detaches or switches the attached clients: ${listed}. Show the user; pass confirmDestruction: true (CLI --confirm-destruction) only once they agree.`,
    );
    this.name = "TmuxSessionRemovalConfirmationError";
  }
}

/**
 * The sessions a verb leaves with no slot: every slot of the session is among
 * `removedSlotKeys`. A session with any other slot (linked or not) survives.
 */
function sessionsEmptied(snapshot: TmuxSnapshot, removedSlotKeys: ReadonlySet<string>) {
  return snapshot.sessions.filter((session) => {
    const slots = snapshot.slots.filter((slot) => slot.sessionId === session.id);
    return slots.length > 0 && slots.every((slot) => removedSlotKeys.has(slot.key));
  });
}

/**
 * Refuse, before anything runs, a verb that would destroy a session a client
 * is attached to, unless confirmed. Returns the sessions it will destroy, so
 * the result can report and check them.
 */
function guardSessionRemoval(
  snapshot: TmuxSnapshot,
  removedSlotKeys: ReadonlySet<string>,
  confirmed: boolean | undefined,
  command: string,
): TmuxSession[] {
  const emptied = sessionsEmptied(snapshot, removedSlotKeys);
  const attached = emptied
    .map((session) => ({
      sessionId: session.id,
      name: session.name,
      clients: snapshot.clients
        .filter((client) => client.sessionId === session.id)
        .map((client) => client.tty || client.name),
    }))
    .filter((session) => session.clients.length > 0);
  if (attached.length > 0 && confirmed !== true) {
    throw new TmuxSessionRemovalConfirmationError(command, attached);
  }
  return emptied;
}

/** Read a snapshot, or null when the socket has no server (e.g. after the last kill). */
export async function readSnapshotOrNull(connection: TmuxConnection): Promise<TmuxSnapshot | null> {
  try {
    return await readTmuxSnapshot(connection);
  } catch (error) {
    if (error instanceof TmuxUnavailableError && error.reason === "server-missing") return null;
    throw error;
  }
}

async function readSnapshot(connection: TmuxConnection): Promise<TmuxSnapshot> {
  const snapshot = await readSnapshotOrNull(connection);
  if (!snapshot) {
    throw new TmuxUnavailableError(
      "No tmux server is running on the selected socket; start a tmux session and retry.",
      "server-missing",
    );
  }
  return snapshot;
}

/** What a client shows: each session's current window and each window's active pane. */
interface Focus {
  sessions: Map<string, string>;
  windows: Map<string, string>;
}

async function readFocus(
  connection: TmuxConnection,
  snapshot: TmuxSnapshot | null,
): Promise<Focus> {
  const focus: Focus = { sessions: new Map(), windows: new Map() };
  if (!snapshot) return focus;
  for (const slot of snapshot.slots)
    if (slot.active) focus.sessions.set(slot.sessionId, slot.windowId);
  let rows = "";
  try {
    rows = await runTmux(connection, [
      "list-panes",
      "-a",
      "-F",
      "#{window_id}|#{pane_id}|#{pane_active}",
    ]);
  } catch (error) {
    if (error instanceof TmuxUnavailableError && error.reason === "server-missing") return focus;
    throw error;
  }
  for (const line of rows.split("\n")) {
    const [windowId, paneId, active] = line.split("|");
    if (windowId && paneId && active === "1") focus.windows.set(windowId, paneId);
  }
  return focus;
}

/**
 * The `-d` promise, read back: every session still shows the window it showed,
 * and every window keeps its active pane — except where the verb removed the
 * thing that was shown, which tmux must replace.
 */
function focusCheck(before: Focus, after: Focus, afterSnapshot: TmuxSnapshot | null): VerbCheck {
  const changed: string[] = [];
  for (const [sessionId, windowId] of before.sessions) {
    if (!after.sessions.has(sessionId)) continue;
    const stillThere = afterSnapshot?.slots.some(
      (s) => s.sessionId === sessionId && s.windowId === windowId,
    );
    if (stillThere && after.sessions.get(sessionId) !== windowId) {
      changed.push(`session ${sessionId}: ${windowId} -> ${after.sessions.get(sessionId)}`);
    }
  }
  for (const [windowId, paneId] of before.windows) {
    if (!after.windows.has(windowId)) continue;
    const stillThere = afterSnapshot?.panes.some((p) => p.windowId === windowId && p.id === paneId);
    if (stillThere && after.windows.get(windowId) !== paneId) {
      changed.push(`window ${windowId}: ${paneId} -> ${after.windows.get(windowId)}`);
    }
  }
  return { check: "focus unchanged (-d)", ok: changed.length === 0, expected: [], actual: changed };
}

function removedBetween(
  before: TmuxSnapshot | null,
  after: TmuxSnapshot | null,
): VerbResult["removed"] {
  const gone = <T extends { id: string }>(
    a: readonly T[] | undefined,
    b: readonly T[] | undefined,
  ) => {
    const still = new Set((b ?? []).map((x) => x.id));
    return (a ?? []).map((x) => x.id).filter((id) => !still.has(id));
  };
  return {
    sessions: gone(before?.sessions, after?.sessions),
    windows: gone(before?.windows, after?.windows),
    panes: gone(before?.panes, after?.panes),
  };
}

function eq(check: string, expected: unknown, actual: unknown): VerbCheck {
  return { check, ok: JSON.stringify(expected) === JSON.stringify(actual), expected, actual };
}

function same(check: string, expected: readonly string[], actual: readonly string[]): VerbCheck {
  return eq(check, [...expected].sort(), [...actual].sort());
}

function paneIn(snapshot: TmuxSnapshot | null, paneId: string): TmuxPane | undefined {
  return snapshot?.panes.find((pane) => pane.id === paneId);
}

function windowPanes(snapshot: TmuxSnapshot, windowId: string): TmuxPane[] {
  return snapshot.panes.filter((pane) => pane.windowId === windowId);
}

/** Moved or swapped panes keep their identity: same id, same process. */
function identityChecks(
  before: TmuxSnapshot,
  after: TmuxSnapshot | null,
  paneIds: readonly string[],
): VerbCheck[] {
  return paneIds.map((id) =>
    eq(`pane ${id} keeps its pid`, paneIn(before, id)?.pid ?? null, paneIn(after, id)?.pid ?? null),
  );
}

interface Planned {
  argv: string[];
  /** Whether `-d` is in force, so the focus check applies. */
  detached: boolean;
  notes?: string[];
  /** Sessions this verb leaves with no slot (sessionRemoved): noted and checked. */
  emptiedSessions?: readonly TmuxSession[];
  /** Read-back: given the command's stdout and the after-snapshot, the checks and result. */
  verify: (
    stdout: string,
    after: TmuxSnapshot | null,
  ) => { checks: VerbCheck[]; result: VerbResult["result"] };
}

async function execute(
  connection: TmuxConnection,
  object: VerbResult["object"],
  verb: string,
  before: TmuxSnapshot | null,
  plan: (before: TmuxSnapshot | null) => Planned,
): Promise<VerbResult> {
  const planned = plan(before);
  const focusBefore = planned.detached ? await readFocus(connection, before) : null;
  if (connection.signal?.aborted) throw new Error("Cancelled by client");
  const stdout = await runTmux(connection, planned.argv);
  const after = await readSnapshotOrNull(connection);
  const { checks, result } = planned.verify(stdout.trim(), after);
  const emptied = planned.emptiedSessions ?? [];
  for (const session of emptied) {
    checks.push(
      eq(
        `session ${session.id} is gone (sessionRemoved)`,
        false,
        after?.sessions.some((x) => x.id === session.id) ?? false,
      ),
    );
  }
  if (emptied.length > 0) result.sessionsRemoved = emptied.map((x) => x.id).join(",");
  if (focusBefore) checks.push(focusCheck(focusBefore, await readFocus(connection, after), after));
  return {
    object,
    verb,
    status: checks.every((c) => c.ok) ? "verified" : "mismatch",
    tmux: planned.argv,
    result,
    removed: removedBetween(before, after),
    checks,
    notes: [
      ...(planned.notes ?? []),
      ...emptied.map(
        (session) =>
          `Session ${session.name} (${session.id}) loses its last window and is destroyed (sessionRemoved).`,
      ),
    ],
  };
}

function dFlag(select: boolean | undefined): string[] {
  return select ? [] : ["-d"];
}

function notesFor(snapshot: TmuxSnapshot, windowId: string, action: string): string[] {
  const note = linkedWindowNote(snapshot, windowId, action);
  return note ? [note] : [];
}

// ── sessions ────────────────────────────────────────────────────────────────

export async function runSessionVerb(
  connection: TmuxConnection,
  input: SessionVerbInput,
): Promise<VerbResult> {
  switch (input.verb) {
    case "new": {
      const name = optionalText(input.name, "name");
      const windowName = optionalText(input.windowName, "windowName");
      const cwd = optionalText(input.cwd, "cwd");
      const before = await readSnapshotOrNull(connection);
      return execute(connection, "session", "new", before, () => ({
        // A new session is always detached: attaching needs a terminal, and is
        // how an agent would take over the user's screen.
        argv: [
          "new-session",
          "-d",
          "-P",
          "-F",
          "#{session_id}",
          ...(name === undefined ? [] : ["-s", literal(name)]),
          ...(windowName === undefined ? [] : ["-n", literal(windowName)]),
          ...(cwd === undefined ? [] : ["-c", literal(cwd)]),
          ...cells(input.width, "-x", "width"),
          ...cells(input.height, "-y", "height"),
        ],
        detached: true,
        verify: (stdout, after) => {
          const session = after?.sessions.find((s) => s.id === stdout);
          const checks = [eq("session exists", stdout, session?.id ?? null)];
          if (name !== undefined)
            checks.push(eq("name reads back exactly", name, session?.name ?? null));
          const window = after?.slots.find((slot) => slot.sessionId === stdout);
          if (windowName !== undefined) {
            checks.push(
              eq(
                "window name reads back exactly",
                windowName,
                after?.windows.find((w) => w.id === window?.windowId)?.name ?? null,
              ),
            );
          }
          return {
            checks,
            result: {
              sessionId: stdout,
              name: session?.name ?? null,
              windowId: window?.windowId ?? null,
            },
          };
        },
      }));
    }
    case "rename": {
      const name = text(input.name, "name", "rename");
      const before = await readSnapshot(connection);
      const session = resolveSession(before, need(input.session, "session", "rename"));
      return execute(connection, "session", "rename", before, () => ({
        argv: ["rename-session", "-t", session.id, "--", literal(name)],
        detached: false,
        verify: (_stdout, after) => {
          const read = after?.sessions.find((s) => s.id === session.id);
          return {
            checks: [eq("name reads back exactly", name, read?.name ?? null)],
            result: { sessionId: session.id, name: read?.name ?? null },
          };
        },
      }));
    }
    case "kill": {
      const before = await readSnapshot(connection);
      const session = resolveSession(before, need(input.session, "session", "kill"));
      const windows = before.slots.filter((s) => s.sessionId === session.id).map((s) => s.windowId);
      const survive = windows.filter((w) =>
        slotsOfWindow(before, w).some((s) => s.sessionId !== session.id),
      );
      requireConfirmation(
        input.confirmDestruction,
        `kill-session ${session.id}`,
        before.panes.filter((p) => windows.includes(p.windowId) && !survive.includes(p.windowId)),
      );
      return execute(connection, "session", "kill", before, () => ({
        argv: ["kill-session", "-t", session.id],
        detached: false,
        notes:
          survive.length > 0
            ? [`Windows ${survive.join(", ")} are linked into other sessions and stay alive there.`]
            : [],
        verify: (_stdout, after) => {
          const alive = (after?.windows ?? []).map((w) => w.id);
          return {
            checks: [
              eq(
                "session is gone",
                false,
                after?.sessions.some((s) => s.id === session.id) ?? false,
              ),
              same(
                "only windows linked elsewhere survive",
                survive,
                windows.filter((w) => alive.includes(w)),
              ),
            ],
            result: { sessionId: session.id, windowsSurvived: survive.join(",") },
          };
        },
      }));
    }
  }
}

// ── windows ─────────────────────────────────────────────────────────────────

export async function runWindowVerb(
  connection: TmuxConnection,
  input: WindowVerbInput,
): Promise<VerbResult> {
  const verb = input.verb;
  const before = await readSnapshot(connection);
  const target = () => resolveWindow(before, need(input.window, "window", verb));
  switch (verb) {
    case "new": {
      const name = optionalText(input.name, "name");
      const cwd = optionalText(input.cwd, "cwd");
      const session = resolveSession(before, need(input.session, "session", "new"));
      return execute(connection, "window", "new", before, () => ({
        argv: [
          "new-window",
          ...dFlag(input.select),
          "-P",
          "-F",
          "#{window_id}",
          "-t",
          sessionIndexTarget(session.id, input.index),
          ...(name === undefined ? [] : ["-n", literal(name)]),
          ...(cwd === undefined ? [] : ["-c", literal(cwd)]),
        ],
        detached: !input.select,
        verify: (stdout, after) => {
          const slot = after?.slots.find(
            (s) => s.sessionId === session.id && s.windowId === stdout,
          );
          const checks = [eq("window has a slot in the session", true, slot !== undefined)];
          if (input.index !== undefined)
            checks.push(eq("slot index", input.index, slot?.index ?? null));
          if (name !== undefined) {
            checks.push(
              eq(
                "name reads back exactly",
                name,
                after?.windows.find((w) => w.id === stdout)?.name ?? null,
              ),
            );
          }
          return {
            checks,
            result: { windowId: stdout, sessionId: session.id, index: slot?.index ?? null },
          };
        },
      }));
    }
    case "rename": {
      const name = text(input.name, "name", "rename");
      const window = target();
      return execute(connection, "window", "rename", before, () => ({
        argv: ["rename-window", "-t", window.id, "--", literal(name)],
        detached: false,
        notes: notesFor(before, window.id, `Renaming window ${window.id}`),
        verify: (_stdout, after) => {
          const read = after?.windows.find((w) => w.id === window.id);
          return {
            checks: [eq("name reads back exactly", name, read?.name ?? null)],
            result: { windowId: window.id, name: read?.name ?? null },
          };
        },
      }));
    }
    case "kill": {
      const window = target();
      const sessions = slotsOfWindow(before, window.id).map((s) => s.sessionId);
      const panes = windowPanes(before, window.id).map((p) => p.id);
      requireConfirmation(
        input.confirmDestruction,
        `kill-window ${window.id}`,
        windowPanes(before, window.id),
      );
      return execute(connection, "window", "kill", before, () => ({
        argv: ["kill-window", "-t", window.id],
        detached: false,
        notes:
          sessions.length > 1
            ? [
                `kill-window removes window ${window.id} from every session it is linked into: ${sessions.join(", ")}.`,
              ]
            : [],
        verify: (_stdout, after) => ({
          checks: [
            eq("window is gone", false, after?.windows.some((w) => w.id === window.id) ?? false),
            eq(
              "its panes are gone",
              [],
              panes.filter((id) => paneIn(after, id)),
            ),
          ],
          result: { windowId: window.id },
        }),
      }));
    }
    case "move":
    case "link": {
      const window = target();
      const to = resolveSession(before, need(input.toSession, "toSession", verb));
      const source = verb === "move" ? resolveSlot(before, window, input.session) : undefined;
      const panes = windowPanes(before, window.id).map((p) => p.id);
      const shared = sharesWindows(before, window.id, to.id, source?.sessionId);
      if (verb === "link" && shared !== undefined) {
        throw new TmuxTargetError(
          `Window ${window.id} is already shown in ${to.id}: it is in session group ${JSON.stringify(shared)}, and every session of a group shows the same windows.`,
          "invalid",
        );
      }
      // tmux refuses move-window between two sessions of one group ("sessions
      // are grouped"). They share every window, so moving the window within the
      // source session moves it in all of them, the destination included.
      const destination = sessionIndexTarget(
        shared !== undefined && source ? source.sessionId : to.id,
        input.index,
      );
      const argv = source
        ? ["move-window", ...dFlag(input.select), "-s", slotTarget(source), "-t", destination]
        : ["link-window", ...dFlag(input.select), "-s", window.id, "-t", destination];
      // Moving the last slot out of a session destroys that session.
      const emptiedSessions =
        source && source.sessionId !== to.id && shared === undefined
          ? guardSessionRemoval(
              before,
              withGroupMates(before, source),
              input.confirmDestruction,
              `move-window ${slotTarget(source)}`,
            )
          : [];
      return execute(connection, "window", verb, before, () => ({
        argv,
        emptiedSessions,
        detached: !input.select,
        notes:
          verb === "link"
            ? [
                `Window ${window.id} will be one window shown in several sessions; a change through any of them is seen in all.`,
              ]
            : shared !== undefined && source
              ? [
                  `${source.sessionId} and ${to.id} are session group ${JSON.stringify(shared)} and share every window, so the window moved within ${source.sessionId} and every session of the group shows the new index.`,
                ]
              : [],
        verify: (_stdout, after) => {
          const slots = after?.slots.filter((s) => s.windowId === window.id) ?? [];
          const landed = slots.find((s) => s.sessionId === to.id);
          const checks = [eq(`window has a slot in ${to.id}`, true, landed !== undefined)];
          if (input.index !== undefined)
            checks.push(eq("slot index", input.index, landed?.index ?? null));
          if (source && source.sessionId !== to.id && shared === undefined) {
            checks.push(
              eq(
                `no slot left in ${source.sessionId}`,
                false,
                slots.some((s) => s.sessionId === source.sessionId),
              ),
            );
          }
          checks.push(...identityChecks(before, after, panes));
          return {
            checks,
            result: { windowId: window.id, sessionId: to.id, index: landed?.index ?? null },
          };
        },
      }));
    }
    case "unlink": {
      const window = target();
      const slot = resolveSlot(before, window, input.session);
      if (slotsOfWindow(before, window.id).length === 1) {
        throw new TmuxTargetError(
          `Window ${window.id} is linked only into session ${slot.sessionId}; unlinking would destroy it. Use kill to remove it.`,
          "invalid",
        );
      }
      const emptiedSessions = guardSessionRemoval(
        before,
        new Set([slot.key]),
        input.confirmDestruction,
        `unlink-window ${slotTarget(slot)}`,
      );
      return execute(connection, "window", "unlink", before, () => ({
        emptiedSessions,
        // Never -k: unlink must not be a way to kill a window.
        argv: ["unlink-window", "-t", slotTarget(slot)],
        detached: false,
        verify: (_stdout, after) => ({
          checks: [
            eq(
              `no slot left in ${slot.sessionId}`,
              false,
              after?.slots.some((s) => s.key === slot.key) ?? false,
            ),
            eq(
              "window still exists",
              true,
              after?.windows.some((w) => w.id === window.id) ?? false,
            ),
          ],
          result: { windowId: window.id, sessionId: slot.sessionId },
        }),
      }));
    }
    case "swap": {
      const window = target();
      const other = resolveWindow(before, need(input.withWindow, "withWindow", "swap"));
      if (other.id === window.id)
        throw new TmuxTargetError("swap needs two different windows.", "invalid");
      const a = resolveSlot(before, window, input.session);
      const b = resolveSlot(before, other, input.withSession);
      return execute(connection, "window", "swap", before, () => ({
        argv: ["swap-window", ...dFlag(input.select), "-s", slotTarget(a), "-t", slotTarget(b)],
        // A swap changes what the two slots show by definition; -d only keeps
        // tmux from also selecting the target.
        detached: false,
        verify: (_stdout, after) => {
          const at = (sessionId: string, index: number) =>
            after?.slots.find((s) => s.sessionId === sessionId && s.index === index)?.windowId ??
            null;
          return {
            checks: [
              eq(
                `${window.id} now at ${b.sessionId}:${b.index}`,
                window.id,
                at(b.sessionId, b.index),
              ),
              eq(
                `${other.id} now at ${a.sessionId}:${a.index}`,
                other.id,
                at(a.sessionId, a.index),
              ),
            ],
            result: { windowId: window.id, withWindowId: other.id },
          };
        },
      }));
    }
    case "select-layout": {
      const window = target();
      const layout = layoutArg(input.layout);
      const custom = !(LAYOUT_PRESETS as readonly string[]).includes(layout);
      return execute(connection, "window", "select-layout", before, () => ({
        argv: ["select-layout", "-t", window.id, layout],
        detached: false,
        notes: notesFor(before, window.id, `Changing the layout of window ${window.id}`),
        verify: (_stdout, after) => {
          const read = after?.windows.find((w) => w.id === window.id)?.layout ?? null;
          return {
            // A #{window_layout} string must read back exactly: the round trip.
            checks: custom
              ? [eq("layout reads back exactly", layout, read)]
              : [eq("window still exists", true, read !== null)],
            result: { windowId: window.id, layoutBefore: window.layout, layout: read },
          };
        },
      }));
    }
  }
}

// ── panes ───────────────────────────────────────────────────────────────────

function splitFlags(input: PaneVerbInput): string[] {
  return [
    input.direction === "horizontal" ? "-h" : "-v",
    ...(input.before ? ["-b"] : []),
    ...(input.full ? ["-f"] : []),
    ...size(input.size),
  ];
}

export async function runPaneVerb(
  connection: TmuxConnection,
  input: PaneVerbInput,
): Promise<VerbResult> {
  const verb = input.verb;
  const before = await readSnapshot(connection);
  const pane = resolvePane(before, need(input.pane, "pane", verb));
  const sourceCount = windowPanes(before, pane.windowId).length;
  switch (verb) {
    case "split": {
      const cwd = optionalText(input.cwd, "cwd");
      return execute(connection, "pane", "split", before, () => ({
        argv: [
          "split-window",
          ...dFlag(input.select),
          "-P",
          "-F",
          "#{pane_id}",
          "-t",
          pane.id,
          ...splitFlags(input),
          ...(cwd === undefined ? [] : ["-c", literal(cwd)]),
        ],
        detached: !input.select,
        notes: notesFor(before, pane.windowId, `Splitting window ${pane.windowId}`),
        verify: (stdout, after) => {
          const created = paneIn(after, stdout);
          return {
            checks: [
              eq(`new pane is in ${pane.windowId}`, pane.windowId, created?.windowId ?? null),
            ],
            result: { paneId: stdout, windowId: created?.windowId ?? null },
          };
        },
      }));
    }
    case "kill":
      requireConfirmation(input.confirmDestruction, `kill-pane ${pane.id}`, [pane]);
      return execute(connection, "pane", "kill", before, () => ({
        argv: ["kill-pane", "-t", pane.id],
        detached: false,
        notes: [
          ...(sourceCount === 1
            ? [
                `Pane ${pane.id} is the last pane of window ${pane.windowId}, so the window goes too.`,
              ]
            : []),
          ...notesFor(before, pane.windowId, `Killing pane ${pane.id}`),
        ],
        verify: (_stdout, after) => ({
          checks: [
            eq("pane is gone", false, paneIn(after, pane.id) !== undefined),
            eq(
              `window ${pane.windowId} removed iff it was emptied`,
              sourceCount === 1,
              !(after?.windows.some((w) => w.id === pane.windowId) ?? false),
            ),
          ],
          result: { paneId: pane.id },
        }),
      }));
    case "join": {
      if ((input.toPane === undefined) === (input.toWindow === undefined)) {
        throw new TmuxTargetError("join needs exactly one of toPane or toWindow.", "invalid");
      }
      const destination =
        input.toPane !== undefined
          ? resolvePane(before, input.toPane)
          : resolveWindow(before, input.toWindow as string);
      const toWindowId = destination.kind === "pane" ? destination.windowId : destination.id;
      if (toWindowId === pane.windowId) {
        throw new TmuxTargetError(
          `Pane ${pane.id} is already in window ${toWindowId}; use swap to reorder.`,
          "invalid",
        );
      }
      // Joining a window's only pane away removes the window, and with it every
      // slot it had; a session left with none is destroyed.
      const emptiedSessions =
        sourceCount === 1
          ? guardSessionRemoval(
              before,
              new Set(slotsOfWindow(before, pane.windowId).map((slot) => slot.key)),
              input.confirmDestruction,
              `join-pane -s ${pane.id}`,
            )
          : [];
      return execute(connection, "pane", "join", before, () => ({
        emptiedSessions,
        argv: [
          "join-pane",
          ...dFlag(input.select),
          "-s",
          pane.id,
          "-t",
          destination.id,
          ...splitFlags(input),
        ],
        detached: !input.select,
        notes: [
          ...(sourceCount === 1
            ? [`Window ${pane.windowId} loses its last pane and is removed (windowRemoved).`]
            : []),
          ...notesFor(before, toWindowId, `Joining pane ${pane.id} into window ${toWindowId}`),
        ],
        verify: (_stdout, after) => ({
          checks: [
            eq(
              `pane ${pane.id} is in ${toWindowId}`,
              toWindowId,
              paneIn(after, pane.id)?.windowId ?? null,
            ),
            ...identityChecks(before, after, [pane.id]),
            eq(
              `window ${pane.windowId} removed iff it was emptied`,
              sourceCount === 1,
              !(after?.windows.some((w) => w.id === pane.windowId) ?? false),
            ),
          ],
          result: {
            paneId: pane.id,
            windowId: toWindowId,
            pid: paneIn(after, pane.id)?.pid ?? null,
          },
        }),
      }));
    }
    case "break": {
      const name = optionalText(input.name, "name");
      const window = resolveWindow(before, pane.windowId);
      const sessionId =
        input.toSession !== undefined
          ? resolveSession(before, input.toSession).id
          : resolveSlot(before, window, undefined).sessionId;
      // Breaking a window's only pane moves the window itself (tmux links it to
      // the destination and unlinks it from a source session). Which source
      // slot tmux unlinks is its choice, so every other session whose only
      // slot is this window is treated as possibly destroyed.
      const candidates =
        sourceCount === 1
          ? slotsOfWindow(before, pane.windowId).filter((slot) => slot.sessionId !== sessionId)
          : [];
      const possiblyEmptied = guardSessionRemoval(
        before,
        new Set(candidates.map((slot) => slot.key)),
        input.confirmDestruction,
        `break-pane -s ${pane.id}`,
      );
      // Assert the removal only when tmux has exactly one slot to unlink.
      const emptiedSessions = candidates.length === 1 ? possiblyEmptied : [];
      return execute(connection, "pane", "break", before, () => ({
        emptiedSessions,
        argv: [
          "break-pane",
          ...dFlag(input.select),
          "-P",
          "-F",
          "#{window_id}",
          "-s",
          pane.id,
          "-t",
          sessionIndexTarget(sessionId, input.index),
          // Measured 2026-12-06: break-pane -n stores its argument as given (no
          // format expansion), unlike new-window -n and rename-window.
          ...(name === undefined ? [] : ["-n", argText(name)]),
        ],
        detached: !input.select,
        verify: (stdout, after) => {
          const checks = [
            eq(
              `pane ${pane.id} is in the new window`,
              stdout,
              paneIn(after, pane.id)?.windowId ?? null,
            ),
            eq(
              "the new window holds only that pane",
              [pane.id],
              after ? windowPanes(after, stdout).map((p) => p.id) : [],
            ),
            eq(
              `the new window has a slot in ${sessionId}`,
              true,
              after?.slots.some((s) => s.windowId === stdout && s.sessionId === sessionId) ?? false,
            ),
            ...identityChecks(before, after, [pane.id]),
          ];
          if (name !== undefined) {
            checks.push(
              eq(
                "name reads back exactly",
                name,
                after?.windows.find((w) => w.id === stdout)?.name ?? null,
              ),
            );
          }
          return { checks, result: { paneId: pane.id, windowId: stdout, sessionId } };
        },
      }));
    }
    case "swap": {
      const other = resolvePane(before, need(input.withPane, "withPane", "swap"));
      if (other.id === pane.id)
        throw new TmuxTargetError("swap needs two different panes.", "invalid");
      return execute(connection, "pane", "swap", before, () => ({
        argv: ["swap-pane", ...dFlag(input.select), "-s", pane.id, "-t", other.id],
        detached: false,
        verify: (_stdout, after) => {
          const a = paneIn(after, pane.id);
          const b = paneIn(after, other.id);
          return {
            checks: [
              eq(
                `${pane.id} now at ${other.windowId}.${other.index}`,
                [other.windowId, other.index],
                [a?.windowId, a?.index],
              ),
              eq(
                `${other.id} now at ${pane.windowId}.${pane.index}`,
                [pane.windowId, pane.index],
                [b?.windowId, b?.index],
              ),
              ...identityChecks(before, after, [pane.id, other.id]),
            ],
            result: { paneId: pane.id, withPaneId: other.id },
          };
        },
      }));
    }
    case "resize": {
      if (input.width === undefined && input.height === undefined) {
        throw new TmuxTargetError("resize needs width, height or both.", "invalid");
      }
      return execute(connection, "pane", "resize", before, () => ({
        argv: [
          "resize-pane",
          "-t",
          pane.id,
          ...cells(input.width, "-x", "width"),
          ...cells(input.height, "-y", "height"),
        ],
        detached: false,
        notes: notesFor(before, pane.windowId, `Resizing pane ${pane.id}`),
        verify: (_stdout, after) => {
          const read = paneIn(after, pane.id);
          const checks: VerbCheck[] = [];
          // tmux bounds a pane by its window and neighbours: a request it could
          // not meet is reported, not hidden.
          if (input.width !== undefined) checks.push(eq("width", input.width, read?.width ?? null));
          if (input.height !== undefined)
            checks.push(eq("height", input.height, read?.height ?? null));
          return {
            checks,
            result: { paneId: pane.id, width: read?.width ?? null, height: read?.height ?? null },
          };
        },
      }));
    }
    case "title": {
      const title = text(input.title, "title", "title");
      return execute(connection, "pane", "title", before, () => ({
        // select-pane -T sets the title and returns without selecting the pane;
        // the focus check proves it.
        argv: ["select-pane", "-t", pane.id, "-T", literal(title)],
        detached: true,
        verify: (_stdout, after) => {
          const read = paneIn(after, pane.id);
          return {
            checks: [eq("title reads back exactly", title, read?.title ?? null)],
            result: { paneId: pane.id, title: read?.title ?? null },
          };
        },
      }));
    }
  }
}
