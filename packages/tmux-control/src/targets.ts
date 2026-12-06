import type { TmuxPane, TmuxSession, TmuxSlot, TmuxSnapshot, TmuxWindow } from "./model.js";

/**
 * Resolve a caller's target against a snapshot: a tmux id (`$n`, `@n`, `%n`)
 * or an exact name. Only the resolved id ever reaches tmux, so caller text is
 * never parsed as a tmux target (`a:b.c`, `=x`, `{last}` and the like).
 */
export class TmuxTargetError extends Error {
  constructor(
    message: string,
    readonly reason: "not-found" | "ambiguous" | "invalid",
  ) {
    super(message);
    this.name = "TmuxTargetError";
  }
}

const ID = { session: /^\$\d+$/, window: /^@\d+$/, pane: /^%\d+$/ } as const;

function pick<T extends { id: string }>(
  kind: "session" | "window" | "pane",
  ref: string,
  items: readonly T[],
  nameOf: (item: T) => string,
  nameWord: string,
): T {
  if (ref.length === 0) throw new TmuxTargetError(`Empty tmux ${kind} target.`, "invalid");
  if (ID[kind].test(ref)) {
    const hit = items.find((item) => item.id === ref);
    if (!hit) {
      throw new TmuxTargetError(
        `No tmux ${kind} ${ref} exists; run list and use a current id.`,
        "not-found",
      );
    }
    return hit;
  }
  const hits = items.filter((item) => nameOf(item) === ref);
  if (hits.length === 1) return hits[0] as T;
  if (hits.length === 0) {
    throw new TmuxTargetError(
      `No tmux ${kind} has id or exact ${nameWord} ${JSON.stringify(ref)}; run list and pass its id.`,
      "not-found",
    );
  }
  throw new TmuxTargetError(
    `${hits.length} tmux ${kind}s have the ${nameWord} ${JSON.stringify(ref)} (${hits
      .map((hit) => hit.id)
      .join(", ")}); pass one id instead.`,
    "ambiguous",
  );
}

export function resolveSession(snapshot: TmuxSnapshot, ref: string): TmuxSession {
  return pick("session", ref, snapshot.sessions, (s) => s.name, "name");
}

export function resolveWindow(snapshot: TmuxSnapshot, ref: string): TmuxWindow {
  return pick("window", ref, snapshot.windows, (w) => w.name, "name");
}

export function resolvePane(snapshot: TmuxSnapshot, ref: string): TmuxPane {
  return pick("pane", ref, snapshot.panes, (p) => p.title, "title");
}

/** Every session-specific occurrence of a window, in session then index order. */
export function slotsOfWindow(snapshot: TmuxSnapshot, windowId: string): TmuxSlot[] {
  return snapshot.slots.filter((slot) => slot.windowId === windowId);
}

/**
 * The one slot of `window` to act on. A window linked into several sessions
 * needs `sessionRef` to say which occurrence; guessing would act on the wrong
 * session's view.
 */
export function resolveSlot(
  snapshot: TmuxSnapshot,
  window: TmuxWindow,
  sessionRef: string | undefined,
): TmuxSlot {
  const slots = slotsOfWindow(snapshot, window.id);
  if (sessionRef !== undefined) {
    const session = resolveSession(snapshot, sessionRef);
    const slot = slots.find((candidate) => candidate.sessionId === session.id);
    if (!slot) {
      throw new TmuxTargetError(
        `Window ${window.id} is not linked into session ${session.id}; run list to see its slots.`,
        "not-found",
      );
    }
    return slot;
  }
  if (slots.length === 1) return slots[0] as TmuxSlot;
  throw new TmuxTargetError(
    `Window ${window.id} is linked into ${slots.length} sessions (${slots
      .map((slot) => slot.sessionId)
      .join(", ")}); pass the session to say which occurrence.`,
    "ambiguous",
  );
}

/** A tmux slot target built only from ids: `$s:@w`. */
export function slotTarget(slot: TmuxSlot): string {
  return `${slot.sessionId}:${slot.windowId}`;
}

/** A destination in a session: `$s:` (next free index) or `$s:N`. */
export function sessionIndexTarget(sessionId: string, index: number | undefined): string {
  if (index !== undefined && (!Number.isInteger(index) || index < 0)) {
    throw new TmuxTargetError(
      `Window index must be a non-negative integer, got ${index}.`,
      "invalid",
    );
  }
  return `${sessionId}:${index ?? ""}`;
}
