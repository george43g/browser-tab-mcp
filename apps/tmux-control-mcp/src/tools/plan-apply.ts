import type { ToolDefinition } from "@george43g/mcp-kit";
import {
  applyGather,
  planGather,
  readTmuxSnapshot,
  SelectorSchema,
  type TmuxConnection,
  TmuxPlanBecameDestructiveError,
  TmuxPlanStaleError,
} from "@george43g/tmux-control";
import { z } from "zod";
import { discardPlan, loadPlan, savePlan } from "../plan-store.js";

/**
 * plan_tmux_change and apply_tmux_layout: M4 and M5 (plan §4), in the shape
 * browser-tab uses for plan_tab_change / apply_tab_layout. Plan previews and
 * changes no tmux state; apply takes only a planId, refuses a stale plan, and
 * verifies by re-reading tmux.
 */

const Precondition = z
  .object({ kind: z.string() })
  .passthrough()
  .describe(
    "A fact that must still hold at apply: snapshotToken, paneInWindow, windowExists, sourceIsNotTarget",
  );
const Effect = z
  .object({
    kind: z.enum(["joinPane", "windowRemoved", "sessionRemoved"]),
    risk: z
      .enum(["live-layout", "additive", "destructive"])
      .describe("This effect's class in tmux's risk table"),
    preconditions: z.array(Precondition),
  })
  .passthrough()
  .describe(
    "joinPane: paneId (with pid) moves from fromWindowId to toWindowId. windowRemoved: the window emptied by causedBy disappears from every listed slot. sessionRemoved: a session whose last window goes is destroyed by tmux; destructive when a client is attached to it",
  );

export const PlanTmuxChangeInputSchema = z
  .object({
    operation: z
      .enum(["gather"])
      .describe("gather: move the last pane of each selected window into the target window"),
    target: z
      .string()
      .min(1)
      .describe("Window to gather into: a tmux window id (@3) or its exact name"),
    windows: z
      .array(z.string().min(1))
      .min(1)
      .optional()
      .describe("Source windows: ids (@4) or exact names. Provide this OR selector"),
    selector: SelectorSchema.optional().describe(
      'Source windows as a selector over the snapshot (scopes: windows, slots, sessions, panes; fields such as name, command, project), e.g. {"kind":"where","scope":{"kind":"scope","scope":"windows"},"predicate":{"kind":"cmp","field":"name","op":"prefix","value":"agent-"}}. Must resolve to windows or slots',
    ),
    direction: z
      .enum(["horizontal", "vertical"])
      .optional()
      .describe("How each pane joins: horizontal = side by side; vertical = stacked (default)"),
    socketName: z
      .string()
      .min(1)
      .optional()
      .describe("Named tmux socket (-L); omit for the current server"),
  })
  .refine((v) => (v.windows === undefined) !== (v.selector === undefined), {
    message: "provide exactly one of windows or selector",
  });

export const PlanTmuxChangeOutputSchema = z.object({
  planId: z.string().describe("Short-lived, single-use plan id: pass it to apply_tmux_layout"),
  operation: z.literal("gather"),
  riskClass: z
    .enum(["live-layout", "additive", "destructive"])
    .describe("From tmux's risk table; apply_tmux_layout accepts only live-layout"),
  targetWindowId: z.string(),
  selectionKeys: z.array(z.string()).describe("Source window ids, in selection order"),
  effects: z.array(Effect).describe("Ordered effects, each with its preconditions"),
  effectCount: z.number().int(),
  notes: z
    .array(z.string())
    .describe("Consequences in plain words: removed windows, windows also seen in other sessions"),
  warnings: z.array(z.string()),
  snapshotToken: z.string().describe("'<bootId>:<revision>'; compared by equality only"),
  expiresAt: z.number().int().describe("Epoch ms after which the planId is refused"),
});

export const planTmuxChangeTool: ToolDefinition<
  typeof PlanTmuxChangeInputSchema,
  typeof PlanTmuxChangeOutputSchema
> = {
  name: "plan_tmux_change",
  description:
    "Plan a tmux rearrangement WITHOUT applying it. gather: move the last pane of each selected window into a target window. Returns the ordered effects with their preconditions, including windows that will disappear because their only pane moves (windowRemoved) and sessions that lose their last window (sessionRemoved), notes on windows also seen in other sessions, a risk class, and a short-lived planId for apply_tmux_layout.",
  input: PlanTmuxChangeInputSchema,
  output: PlanTmuxChangeOutputSchema,
  annotations: {
    title: "Plan a tmux rearrangement",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  timeoutMs: 20_000,
  handler: async (input, signal) => {
    if (signal?.aborted) throw new Error("Cancelled by client");
    const connection: TmuxConnection = {};
    if (input.socketName !== undefined) connection.socketName = input.socketName;
    if (signal !== undefined) connection.signal = signal;
    const snapshot = await readTmuxSnapshot(connection);
    const plan = planGather(snapshot, {
      target: input.target,
      ...(input.windows === undefined ? {} : { windows: input.windows }),
      ...(input.selector === undefined ? {} : { selector: input.selector }),
      ...(input.direction === undefined ? {} : { direction: input.direction }),
    });
    const stored = savePlan(plan, input.socketName);
    return {
      planId: stored.planId,
      operation: plan.operation,
      riskClass: plan.riskClass,
      targetWindowId: plan.targetWindowId,
      selectionKeys: plan.selectionKeys,
      effects: plan.effects,
      effectCount: plan.effects.length,
      notes: plan.notes,
      warnings: plan.warnings,
      snapshotToken: plan.snapshotToken,
      expiresAt: stored.expiresAt,
    };
  },
};

export const ApplyTmuxLayoutInputSchema = z.object({
  planId: z
    .string()
    .describe(
      "A current plan_tmux_change planId. A plan whose tmux structure changed since the preview is refused: preview again and apply the fresh plan",
    ),
});

export const ApplyTmuxLayoutOutputSchema = z.object({
  status: z.literal("success").describe("Every effect applied and verified by re-reading tmux"),
  planId: z.string(),
  results: z.array(
    z.object({
      kind: z.string(),
      id: z.string(),
      status: z.enum(["applied", "failed", "skipped"]),
      error: z.string().optional(),
    }),
  ),
  checks: z.array(
    z.object({
      check: z.string(),
      ok: z.boolean(),
      expected: z.unknown().optional(),
      actual: z.unknown().optional(),
    }),
  ),
  snapshotTokenBefore: z.string(),
  snapshotTokenAfter: z.string().nullable(),
});

export const applyTmuxLayoutTool: ToolDefinition<
  typeof ApplyTmuxLayoutInputSchema,
  typeof ApplyTmuxLayoutOutputSchema
> = {
  name: "apply_tmux_layout",
  description:
    "Apply a live-layout plan from plan_tmux_change. Refuses a stale plan (tmux structure changed since the preview) without touching tmux. Moves panes with join-pane -d, so processes keep running and the user's focus stays, then re-reads tmux: each pane must be in the target window with its original pid, and each declared windowRemoved must be gone. Any failure or mismatch is an error listing what happened; never a silent success.",
  input: ApplyTmuxLayoutInputSchema,
  output: ApplyTmuxLayoutOutputSchema,
  annotations: {
    title: "Apply a tmux plan",
    readOnlyHint: false,
    // Panes and their processes move intact; an emptied window disappears
    // but no process ends. Nothing user-owned is irreversibly lost.
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  timeoutMs: 60_000,
  handler: async (input, signal) => {
    if (signal?.aborted) throw new Error("Cancelled by client");
    const stored = loadPlan(input.planId);
    if (stored.plan.riskClass !== "live-layout") {
      throw new Error(
        `Plan ${input.planId} is ${stored.plan.riskClass}; apply_tmux_layout applies live-layout plans only. ${stored.plan.notes.join(" ")}`,
      );
    }
    const connection: TmuxConnection = {};
    if (stored.socketName !== undefined) connection.socketName = stored.socketName;
    if (signal !== undefined) connection.signal = signal;
    let result: Awaited<ReturnType<typeof applyGather>>;
    try {
      result = await applyGather(connection, stored.plan);
    } catch (error) {
      // A stale plan can never become current again.
      // A stale plan can never become current again; one that turned
      // destructive must be previewed again too.
      if (error instanceof TmuxPlanStaleError || error instanceof TmuxPlanBecameDestructiveError) {
        discardPlan(input.planId);
      }
      throw error;
    }
    discardPlan(input.planId);
    if (result.status !== "success") {
      const outcomes = result.results.map(
        (r) => `${r.kind} ${r.id}: ${r.status}${r.error ? ` (${r.error})` : ""}`,
      );
      const failed = result.checks.filter((c) => !c.ok).map((c) => c.check);
      throw new Error(
        `apply_tmux_layout ${result.status}: ${outcomes.join("; ")}${
          failed.length > 0 ? `; read-back disagrees: ${failed.join("; ")}` : ""
        }. Run list to see the current state, then plan again.`,
      );
    }
    return {
      status: "success" as const,
      planId: input.planId,
      results: result.results,
      checks: result.checks,
      snapshotTokenBefore: result.snapshotTokenBefore,
      snapshotTokenAfter: result.snapshotTokenAfter,
    };
  },
};
