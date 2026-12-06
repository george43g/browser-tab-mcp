import type { TmuxSnapshot } from "./model.js";

export interface SharedSlotImpact {
  key: string;
  sessionName: string;
  index: number;
}

function sessionNameOf(snapshot: TmuxSnapshot, id: string): string {
  const session = snapshot.sessions.find((candidate) => candidate.id === id);
  if (!session) throw new Error(`Unknown tmux session ${id}; refresh the snapshot and retry.`);
  return session.name;
}

/**
 * Every slot that shows `windowId`, except `exceptSlotKey`. A window linked into
 * several sessions is ONE window: a change made through any slot is seen in all.
 */
export function sharedSlotsOf(
  snapshot: TmuxSnapshot,
  windowId: string,
  exceptSlotKey?: string,
): SharedSlotImpact[] {
  return snapshot.slots
    .filter((candidate) => candidate.windowId === windowId && candidate.key !== exceptSlotKey)
    .map((candidate) => ({
      key: candidate.key,
      sessionName: sessionNameOf(snapshot, candidate.sessionId),
      index: candidate.index,
    }));
}

/**
 * The plain-words note a preview owes when a change to `windowId` is visible in
 * more than one session (plan §4, M3): "this also changes window @N as seen in
 * session X". Null when only one session shows the window.
 */
export function linkedWindowNote(
  snapshot: TmuxSnapshot,
  windowId: string,
  action: string,
): string | null {
  const slots = sharedSlotsOf(snapshot, windowId);
  if (slots.length < 2) return null;
  return `${action} also changes window ${windowId} as seen in ${slots
    .map((slot) => `session ${slot.sessionName} (slot ${slot.index})`)
    .join(", ")}; these slots share the same window and panes.`;
}

/** Describe the visible consequence of splitting a window reached through a slot. */
export function previewSplitImpact(
  snapshot: TmuxSnapshot,
  slotKey: string,
): { windowId: string; affectedSlots: SharedSlotImpact[]; message: string } {
  const slot = snapshot.slots.find((candidate) => candidate.key === slotKey);
  if (!slot) throw new Error(`Unknown tmux slot ${slotKey}; refresh the snapshot and retry.`);
  const sourceName = sessionNameOf(snapshot, slot.sessionId);
  const affectedSlots = sharedSlotsOf(snapshot, slot.windowId, slot.key);
  const prefix = `Splitting window ${slot.windowId} through slot ${slot.index} in session ${sourceName}`;
  const message =
    affectedSlots.length === 0
      ? `${prefix} changes that window and its panes. No other slot links to it.`
      : `${prefix} also changes window ${slot.windowId} as seen in ${affectedSlots
          .map((other) => `session ${other.sessionName} (slot ${other.index})`)
          .join(", ")}; these slots share the same window and panes.`;
  return { windowId: slot.windowId, affectedSlots, message };
}
