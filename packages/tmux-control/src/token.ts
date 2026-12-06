import { createHash } from "node:crypto";
import type { TmuxSnapshot } from "./model.js";

/**
 * The staleness token, `'<bootId>:<revision>'`: the same written contract as
 * browser-tab's (`packages/shared-types/src/contract.ts`, `snapshotToken`),
 * compared by EQUALITY ONLY. Never parse or order it.
 *
 * With no daemon there is no revision counter, so (plan §4, M5):
 * - `bootId` is the tmux server's `#{pid}` and `#{start_time}`, so a restarted
 *   server never matches a token from the old one;
 * - `revision` is a hash of the structural snapshot: which panes (and pids)
 *   sit at which index of which window, and which windows sit at which index
 *   of which session.
 *
 * Deliberately left out: names, titles, commands, paths, sizes, layouts,
 * active flags and clients. Those change while a person simply works (a
 * program starts, a pane is focused, a terminal resizes); none of them changes
 * which pane a plan would move, and including them would make every plan go
 * stale under a busy human.
 */
export function snapshotToken(snapshot: TmuxSnapshot): string {
  const bootId = `${snapshot.server.pid}.${snapshot.server.startTime}`;
  const structure = {
    sessions: snapshot.sessions.map((session) => session.id).sort(),
    slots: snapshot.slots.map((slot) => `${slot.sessionId}|${slot.index}|${slot.windowId}`).sort(),
    panes: snapshot.panes
      .map((pane) => `${pane.windowId}|${pane.index}|${pane.id}|${pane.pid}`)
      .sort(),
  };
  const revision = createHash("sha256")
    .update(JSON.stringify(structure))
    .digest("hex")
    .slice(0, 16);
  return `${bootId}:${revision}`;
}
