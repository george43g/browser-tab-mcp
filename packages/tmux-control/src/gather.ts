import { assertValid, resolveSelector, type Selector } from "@george43g/control-language";
import { readTmuxSnapshot, runTmux, type TmuxConnection } from "./adapter/read.js";
import { makeTmuxDomain } from "./binding.js";
import type { TmuxPane, TmuxRef, TmuxSnapshot } from "./model.js";
import { linkedWindowNote, sharedSlotsOf } from "./preview.js";
import { resolveWindow, TmuxTargetError } from "./targets.js";
import { snapshotToken } from "./token.js";
import { readSnapshotOrNull, type VerbCheck } from "./verbs.js";

/**
 * M4 (plan §4, decision D1): *gather* — move the last pane of each selected
 * window into a target window — previewed as data, applied, and verified.
 *
 * Preview returns every effect with its preconditions, INCLUDING the one
 * nobody asked for: a window whose only pane is moved out ceases to exist
 * (measured: `join-pane` removes the emptied source window), so it is declared
 * as `windowRemoved`. Apply refuses a stale plan (M5), runs `join-pane -d`,
 * then re-reads tmux and checks that each pane landed with its pid and each
 * declared removal happened. A mismatch is a reported failure.
 */

/** Same vocabulary as browser-tab's plan risk classes. */
export type TmuxRiskClass = "live-layout" | "additive" | "destructive";

/**
 * tmux's own risk table — its first entries (plan §2: "Is break-pane
 * additive? Is kill-pane destructive?" are tmux's to author).
 *
 * - joinPane is live-layout: the pane, its process and its scrollback move
 *   intact (id and pid kept, measured).
 * - windowRemoved is live-layout: no process ends, because the window's only
 *   pane has just moved. What goes is the window object: its name, its
 *   layout, and its slots in every session it was linked into. The preview
 *   says so in `notes`.
 * - sessionRemoved is live-layout when no client is attached to the session:
 *   tmux destroys a session whose last slot goes (Codex P2 on #228), but its
 *   panes have moved and no process ends; the session's name and window order
 *   go. With a client attached it is destructive (`sessionRemovedAttached`):
 *   tmux would detach or switch that client, moving a user's screen, so
 *   apply_tmux_layout, which applies live-layout plans only, refuses it.
 * - The kill verbs (tmux_session, tmux_window, tmux_pane) would be
 *   destructive; no planned operation emits them yet.
 */
export const TMUX_EFFECT_RISK = {
  joinPane: "live-layout",
  windowRemoved: "live-layout",
  sessionRemoved: "live-layout",
  sessionRemovedAttached: "destructive",
  killPane: "destructive",
  killWindow: "destructive",
  killSession: "destructive",
} as const satisfies Record<string, TmuxRiskClass>;

const RISK_ORDER: readonly TmuxRiskClass[] = ["live-layout", "additive", "destructive"];

export type GatherPrecondition =
  | { kind: "snapshotToken"; token: string }
  | { kind: "paneInWindow"; paneId: string; windowId: string; pid: number; isLast: boolean }
  | { kind: "windowExists"; windowId: string }
  | { kind: "sessionExists"; sessionId: string }
  | { kind: "sourceIsNotTarget"; sourceWindowId: string; targetWindowId: string };

export type GatherEffect =
  | {
      kind: "joinPane";
      risk: TmuxRiskClass;
      paneId: string;
      pid: number;
      fromWindowId: string;
      toWindowId: string;
      preconditions: GatherPrecondition[];
    }
  | {
      kind: "windowRemoved";
      risk: TmuxRiskClass;
      windowId: string;
      /** The join that empties it. */
      causedBy: string;
      /** Every slot that showed it; all of them go. */
      slots: { sessionId: string; sessionName: string; index: number }[];
      preconditions: GatherPrecondition[];
    }
  | {
      kind: "sessionRemoved";
      risk: TmuxRiskClass;
      sessionId: string;
      sessionName: string;
      /** The joins that empty its last slots; it goes once all have applied. */
      causedBy: string[];
      /** Clients attached to it now; tmux would detach or switch them. */
      attachedClients: string[];
      preconditions: GatherPrecondition[];
    };

export interface GatherPlan {
  operation: "gather";
  /** `'<bootId>:<revision>'`; compared by equality only. */
  snapshotToken: string;
  targetWindowId: string;
  direction: "horizontal" | "vertical";
  riskClass: TmuxRiskClass;
  /** Source windows in selection order. */
  selectionKeys: string[];
  effects: GatherEffect[];
  /** Plain-words consequences, including windows seen in other sessions. */
  notes: string[];
  warnings: string[];
}

export interface GatherRequest {
  /** A control-language selector resolving to windows (or slots, read as their windows). */
  selector?: Selector;
  /** Or: window ids or exact names. */
  windows?: readonly string[];
  /** The window to gather into: id or exact name. */
  target: string;
  direction?: "horizontal" | "vertical";
}

export class TmuxPlanStaleError extends Error {
  readonly code = "E_STALE";
  constructor(
    readonly planToken: string,
    readonly currentToken: string,
  ) {
    super(
      `Plan is stale: tmux structure changed since the preview (snapshot token ${planToken}, now ${currentToken}). Nothing was applied; preview again and apply the fresh plan.`,
    );
    this.name = "TmuxPlanStaleError";
  }
}

function sourceWindows(snapshot: TmuxSnapshot, request: GatherRequest): string[] {
  if ((request.selector === undefined) === (request.windows === undefined)) {
    throw new TmuxTargetError("gather needs exactly one of selector or windows.", "invalid");
  }
  if (request.windows !== undefined) {
    return [...new Set(request.windows.map((ref) => resolveWindow(snapshot, ref).id))];
  }
  const domain = makeTmuxDomain(snapshot);
  const selector = request.selector as Selector;
  assertValid(selector, domain);
  const resolved = resolveSelector(selector, domain);
  if (resolved.occurrences.length === 0) return [];
  if (resolved.kind === "window") return resolved.occurrences.map((o) => o.key);
  if (resolved.kind === "slot") {
    const ids = resolved.occurrences.map(
      (o) => (o.entity as Extract<TmuxRef, { kind: "slot" }>).windowId,
    );
    return [...new Set(ids)];
  }
  throw new TmuxTargetError(
    `gather's selector must resolve to windows or slots, not ${resolved.kind}s.`,
    "invalid",
  );
}

/** Preview: effects as data, each with explicit preconditions. Changes nothing. */
export function planGather(snapshot: TmuxSnapshot, request: GatherRequest): GatherPlan {
  const token = snapshotToken(snapshot);
  const target = resolveWindow(snapshot, request.target);
  const warnings: string[] = [];
  const selected = sourceWindows(snapshot, request);
  const sources = selected.filter((id) => id !== target.id);
  if (sources.length < selected.length) {
    warnings.push(
      `Target window ${target.id} is in the selection; its own panes stay where they are.`,
    );
  }
  if (sources.length === 0) {
    throw new TmuxTargetError(
      "The selection names no window other than the target; nothing to gather.",
      "invalid",
    );
  }

  // The selection language does the choosing: withinEach source window, the
  // pane at position -1 (plan §4: "withinEach + position −1").
  const domain = makeTmuxDomain(snapshot);
  const lastPanes = resolveSelector(
    {
      kind: "withinEach",
      branches: { kind: "ids", ids: sources },
      relation: "panes",
      select: { kind: "positions", positions: [-1] },
    },
    domain,
  );
  warnings.push(...lastPanes.warnings);

  const tokenPre: GatherPrecondition = { kind: "snapshotToken", token };
  const targetPre: GatherPrecondition = { kind: "windowExists", windowId: target.id };
  const effects: GatherEffect[] = [];
  const notes: string[] = [];
  const removedWindows = new Map<string, string>();
  for (const occurrence of lastPanes.occurrences) {
    const pane = occurrence.entity as TmuxPane;
    const siblings = snapshot.panes.filter((p) => p.windowId === pane.windowId);
    effects.push({
      kind: "joinPane",
      risk: TMUX_EFFECT_RISK.joinPane,
      paneId: pane.id,
      pid: pane.pid,
      fromWindowId: pane.windowId,
      toWindowId: target.id,
      preconditions: [
        tokenPre,
        {
          kind: "paneInWindow",
          paneId: pane.id,
          windowId: pane.windowId,
          pid: pane.pid,
          isLast: true,
        },
        targetPre,
        { kind: "sourceIsNotTarget", sourceWindowId: pane.windowId, targetWindowId: target.id },
      ],
    });
    if (siblings.length === 1) {
      const slots = sharedSlotsOf(snapshot, pane.windowId).map((slot) => ({
        sessionId: slot.key.split(":")[0] as string,
        sessionName: slot.sessionName,
        index: slot.index,
      }));
      removedWindows.set(pane.windowId, pane.id);
      effects.push({
        kind: "windowRemoved",
        risk: TMUX_EFFECT_RISK.windowRemoved,
        windowId: pane.windowId,
        causedBy: pane.id,
        slots,
        preconditions: [tokenPre, { kind: "windowExists", windowId: pane.windowId }],
      });
      notes.push(
        `Window ${pane.windowId} loses its only pane and is removed from ${slots
          .map((slot) => `session ${slot.sessionName} (slot ${slot.index})`)
          .join(", ")}; pane ${pane.id} and its process live on in ${target.id}.`,
      );
    } else {
      const note = linkedWindowNote(
        snapshot,
        pane.windowId,
        `Moving pane ${pane.id} out of window ${pane.windowId}`,
      );
      if (note) notes.push(note);
    }
  }
  // tmux destroys a session with no slots left. A session survives while any
  // of its slots shows a window this plan does not remove (a linked window
  // counts: it is a slot of this session too).
  for (const session of snapshot.sessions) {
    const slots = snapshot.slots.filter((slot) => slot.sessionId === session.id);
    if (slots.length === 0 || !slots.every((slot) => removedWindows.has(slot.windowId))) continue;
    const attachedClients = snapshot.clients
      .filter((client) => client.sessionId === session.id)
      .map((client) => client.tty || client.name);
    effects.push({
      kind: "sessionRemoved",
      risk:
        attachedClients.length > 0
          ? TMUX_EFFECT_RISK.sessionRemovedAttached
          : TMUX_EFFECT_RISK.sessionRemoved,
      sessionId: session.id,
      sessionName: session.name,
      causedBy: [...new Set(slots.map((slot) => removedWindows.get(slot.windowId) as string))],
      attachedClients,
      preconditions: [tokenPre, { kind: "sessionExists", sessionId: session.id }],
    });
    notes.push(
      `Session ${session.name} (${session.id}) loses its last window and is destroyed${
        attachedClients.length > 0
          ? `; ${attachedClients.length} attached client(s) (${attachedClients.join(", ")}) would be detached or switched, so this plan is destructive`
          : ""
      }.`,
    );
  }

  const targetNote = linkedWindowNote(
    snapshot,
    target.id,
    `Gathering panes into window ${target.id}`,
  );
  if (targetNote) notes.unshift(targetNote);

  const riskClass = effects
    .map((effect) => effect.risk)
    .reduce<TmuxRiskClass>(
      (worst, risk) => (RISK_ORDER.indexOf(risk) > RISK_ORDER.indexOf(worst) ? risk : worst),
      "live-layout",
    );

  return {
    operation: "gather",
    snapshotToken: token,
    targetWindowId: target.id,
    direction: request.direction ?? "vertical",
    riskClass,
    selectionKeys: sources,
    effects,
    notes,
    warnings,
  };
}

export interface GatherEffectOutcome {
  kind: GatherEffect["kind"];
  id: string;
  status: "applied" | "failed" | "skipped";
  error?: string;
}

export interface GatherApplyResult {
  /** success: every effect applied and verified. partial: an effect failed after others applied. failed: nothing applied, or a read-back disagrees. */
  status: "success" | "partial" | "failed";
  snapshotTokenBefore: string;
  snapshotTokenAfter: string | null;
  results: GatherEffectOutcome[];
  checks: VerbCheck[];
}

/**
 * The token ignores clients, so a plan previewed as live-layout can turn
 * destructive if someone attaches to a session it will remove (Codex P1 on
 * #228). Apply re-reads attachment and refuses before any join runs.
 */
export class TmuxPlanBecameDestructiveError extends Error {
  readonly code = "E_RISK_CHANGED";
  constructor(readonly sessions: readonly { sessionId: string; clients: string[] }[]) {
    super(
      `Plan became destructive since the preview: ${sessions
        .map((s) => `session ${s.sessionId} now has attached client(s) ${s.clients.join(", ")}`)
        .join(
          "; ",
        )}, and applying would destroy it, detaching or switching them. Nothing was applied; preview again.`,
    );
    this.name = "TmuxPlanBecameDestructiveError";
  }
}

function unmet(snapshot: TmuxSnapshot, pre: GatherPrecondition): string | null {
  switch (pre.kind) {
    case "snapshotToken":
      return null; // checked first, by equality
    case "windowExists":
      return snapshot.windows.some((w) => w.id === pre.windowId)
        ? null
        : `window ${pre.windowId} is gone`;
    case "sessionExists":
      return snapshot.sessions.some((x) => x.id === pre.sessionId)
        ? null
        : `session ${pre.sessionId} is gone`;
    case "sourceIsNotTarget":
      return pre.sourceWindowId === pre.targetWindowId
        ? `pane source and target are both ${pre.targetWindowId}`
        : null;
    case "paneInWindow": {
      const pane = snapshot.panes.find((p) => p.id === pre.paneId);
      if (!pane || pane.windowId !== pre.windowId || pane.pid !== pre.pid) {
        return `pane ${pre.paneId} is no longer in ${pre.windowId} with pid ${pre.pid}`;
      }
      return null;
    }
  }
}

/** Apply: refuse a stale plan, join with -d, re-read and verify. */
export async function applyGather(
  connection: TmuxConnection,
  plan: GatherPlan,
): Promise<GatherApplyResult> {
  const before = await readTmuxSnapshot(connection);
  const tokenBefore = snapshotToken(before);
  if (tokenBefore !== plan.snapshotToken)
    throw new TmuxPlanStaleError(plan.snapshotToken, tokenBefore);
  for (const effect of plan.effects) {
    for (const pre of effect.preconditions) {
      const reason = unmet(before, pre);
      if (reason)
        throw new TmuxTargetError(
          `Precondition failed (${reason}); nothing was applied. Preview again.`,
          "not-found",
        );
    }
  }
  const nowAttached = plan.effects
    .filter((effect) => effect.kind === "sessionRemoved")
    .map((effect) => ({
      sessionId: effect.sessionId,
      clients: before.clients
        .filter((client) => client.sessionId === effect.sessionId)
        .map((client) => client.tty || client.name),
    }))
    .filter((session) => session.clients.length > 0);
  if (nowAttached.length > 0) throw new TmuxPlanBecameDestructiveError(nowAttached);

  const results: GatherEffectOutcome[] = [];
  const applied = new Set<string>();
  let failed = false;
  for (const effect of plan.effects) {
    if (effect.kind === "windowRemoved") {
      // Not a command: the consequence of its join, checked on re-read.
      results.push({
        kind: effect.kind,
        id: effect.windowId,
        status: applied.has(effect.causedBy) ? "applied" : "skipped",
      });
      continue;
    }
    if (effect.kind === "sessionRemoved") {
      results.push({
        kind: effect.kind,
        id: effect.sessionId,
        status: effect.causedBy.every((pane) => applied.has(pane)) ? "applied" : "skipped",
      });
      continue;
    }
    if (failed || connection.signal?.aborted) {
      results.push({ kind: effect.kind, id: effect.paneId, status: "skipped" });
      continue;
    }
    try {
      await runTmux(connection, [
        "join-pane",
        "-d",
        "-s",
        effect.paneId,
        "-t",
        effect.toWindowId,
        plan.direction === "horizontal" ? "-h" : "-v",
      ]);
      applied.add(effect.paneId);
      results.push({ kind: effect.kind, id: effect.paneId, status: "applied" });
    } catch (error) {
      failed = true;
      results.push({
        kind: effect.kind,
        id: effect.paneId,
        status: "failed",
        error: (error as Error).message,
      });
    }
  }

  const after = await readSnapshotOrNull(connection);
  const checks: VerbCheck[] = [];
  for (const effect of plan.effects) {
    if (effect.kind === "joinPane" && applied.has(effect.paneId)) {
      const pane = after?.panes.find((p) => p.id === effect.paneId);
      checks.push({
        check: `pane ${effect.paneId} is in ${effect.toWindowId} with pid ${effect.pid}`,
        ok: pane?.windowId === effect.toWindowId && pane.pid === effect.pid,
        expected: { windowId: effect.toWindowId, pid: effect.pid },
        actual: pane ? { windowId: pane.windowId, pid: pane.pid } : null,
      });
    }
    if (effect.kind === "windowRemoved" && applied.has(effect.causedBy)) {
      const still = after?.windows.some((w) => w.id === effect.windowId) ?? false;
      checks.push({
        check: `window ${effect.windowId} is gone`,
        ok: !still,
        expected: false,
        actual: still,
      });
    }
  }
  for (const effect of plan.effects) {
    if (effect.kind === "sessionRemoved" && effect.causedBy.every((pane) => applied.has(pane))) {
      const still = after?.sessions.some((x) => x.id === effect.sessionId) ?? false;
      checks.push({
        check: `session ${effect.sessionId} is gone`,
        ok: !still,
        expected: false,
        actual: still,
      });
    }
  }
  const verified = checks.every((c) => c.ok);
  const status = !verified || applied.size === 0 ? "failed" : failed ? "partial" : "success";
  return {
    status,
    snapshotTokenBefore: tokenBefore,
    snapshotTokenAfter: after ? snapshotToken(after) : null,
    results,
    checks,
  };
}
