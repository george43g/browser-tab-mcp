/**
 * tmux-control's text output: what `--human` and a terminal show.
 *
 * Sessions of one group show the same windows, so a group is printed once,
 * under its attached member. Ids (`$1`, `@2`, `%3`) are what the next command
 * takes, so they are never dropped. Names, titles and paths are untrusted text
 * from programs; `truncate` flattens control characters out of them.
 */

import { homedir } from "node:os";
import { basename } from "node:path";
import { type Cell, DEFAULT_WIDTH, layoutRow, truncate } from "@george43g/app-cli";
import { color } from "@george43g/cli-kit";
import type { z } from "zod";
import type { ListOutputSchema } from "./tools/list.js";
import type {
  ApplyTmuxLayoutOutputSchema,
  PlanTmuxChangeOutputSchema,
} from "./tools/plan-apply.js";
import type { VerbOutputSchema } from "./tools/verbs.js";

type Snapshot = z.infer<typeof ListOutputSchema>;
type Session = Snapshot["sessions"][number];
type VerbResult = z.infer<typeof VerbOutputSchema>;
type Plan = z.infer<typeof PlanTmuxChangeOutputSchema>;
type Applied = z.infer<typeof ApplyTmuxLayoutOutputSchema>;

const tilde = (path: string, home = homedir()) =>
  path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

/** Sessions to print, each with the members of its group that show the same windows. */
function byGroup(sessions: readonly Session[]): { lead: Session; mates: Session[] }[] {
  const groups = new Map<string, Session[]>();
  for (const session of sessions) {
    const key = session.group === undefined ? session.id : `group:${session.group}`;
    groups.set(key, [...(groups.get(key) ?? []), session]);
  }
  return [...groups.values()].map((members) => {
    const lead = members.find((m) => m.attached) ?? (members[0] as Session);
    return { lead, mates: members.filter((m) => m !== lead) };
  });
}

export function renderList(snap: Snapshot, width = DEFAULT_WIDTH): string {
  const windows = new Map(snap.windows.map((w) => [w.id, w]));
  const activeSlot = (sessionId: string) =>
    snap.slots.find((slot) => slot.sessionId === sessionId && slot.active);
  // Grouped sessions share windows, but each has its own current one.
  const mateLabel = (mate: Session, lead: Session) => {
    const own = activeSlot(mate.id);
    const elsewhere = own !== undefined && own.windowId !== activeSlot(lead.id)?.windowId;
    return `${mate.id} ${truncate(mate.name, 24)}${elsewhere ? ` on ${own.windowId}` : ""}`;
  };
  const out: string[] = [];
  for (const { lead, mates } of byGroup(snap.sessions)) {
    out.push(
      layoutRow(
        [
          { text: lead.id, paint: color.cyan },
          { text: truncate(lead.name, 40), paint: color.bold },
          { text: lead.attached ? "attached" : "", paint: color.green },
          {
            text: mates.length
              ? `same windows: ${mates.map((m) => mateLabel(m, lead)).join(", ")}`
              : "",
            paint: color.dim,
          },
        ],
        width,
      ),
    );
    const slots = snap.slots
      .filter((slot) => slot.sessionId === lead.id)
      .sort((a, b) => a.index - b.index);
    for (const slot of slots) {
      out.push(
        layoutRow(
          [
            { text: String(slot.index).padStart(2), paint: color.dim },
            { text: slot.windowId, paint: color.cyan, gap: " " },
            { text: windows.get(slot.windowId)?.name ?? "?", flex: true, paint: color.bold },
            { text: slot.active ? "active" : "", paint: color.green, sacrifice: 1 },
          ],
          width,
          "  ",
        ),
      );
      for (const pane of snap.panes.filter((p) => p.windowId === slot.windowId)) {
        const running = pane.foreground ? basename(pane.foreground.command) : pane.command;
        const cells: Cell[] = [
          { text: pane.id, paint: color.cyan },
          { text: truncate(running, 20) },
          { text: pane.foreground ? `pid ${pane.foreground.pid}` : "", sacrifice: 2 },
          { text: pane.title, flex: true },
          { text: truncate(tilde(pane.path), 40), paint: color.dim, sacrifice: 1 },
        ];
        out.push(layoutRow(cells, width, "       "));
      }
    }
  }
  for (const client of snap.clients) {
    const where = client.osWindow
      ? `${client.terminal?.app ?? "?"} window cg:${client.osWindow.cgWindowId}`
      : client.ambiguous
        ? `window unknown: ${client.ambiguous}`
        : "";
    out.push(
      layoutRow(
        [
          { text: "client", paint: color.dim },
          { text: client.tty || client.name },
          { text: `on ${client.sessionId}`, paint: color.cyan },
          { text: where, flex: true },
        ],
        width,
      ),
    );
  }
  return out.length ? out.join("\n") : "No tmux sessions.";
}

const failedChecks = (checks: readonly { check: string; ok: boolean }[]) =>
  checks.filter((c) => !c.ok).map((c) => color.red(`check failed: ${truncate(c.check, 160)}`));

export function renderVerb(value: VerbResult): string {
  const result = Object.entries(value.result)
    .map(([key, v]) => `${key}=${truncate(String(v), 80)}`)
    .join(" ");
  const gone = Object.entries(value.removed)
    .filter(([, ids]) => ids.length > 0)
    .map(([kind, ids]) => `removed ${kind}: ${ids.join(" ")}`);
  return [
    `${value.object} ${value.verb}: ${value.status}${result ? `  ${result}` : ""}`,
    ...gone,
    ...value.notes.map((note) => `note: ${truncate(note, 400)}`),
    ...failedChecks(value.checks),
  ].join("\n");
}

export function renderPlan(plan: Plan): string {
  const sources = plan.selectionKeys.join(" ");
  return [
    `plan ${plan.planId}  ${plan.operation} ${sources} into ${plan.targetWindowId}  risk: ${plan.riskClass}`,
    ...plan.notes.map((note) => `note: ${truncate(note, 400)}`),
    ...plan.warnings.map((warning) => color.yellow(`warning: ${truncate(warning, 400)}`)),
    plan.riskClass === "live-layout"
      ? `apply: tmux-control apply --plan ${plan.planId}`
      : `apply refuses a ${plan.riskClass} plan`,
  ].join("\n");
}

export function renderApplied(value: Applied): string {
  const count = (status: string) => value.results.filter((r) => r.status === status).length;
  return [
    `applied plan ${value.planId}: ${count("applied")} of ${value.results.length} effects, ${value.checks.length} checks passed`,
    ...failedChecks(value.checks),
  ].join("\n");
}

/** Text for a tool's result, or undefined: the printer then prints whole JSON. */
export function renderForTool(tool: string, value: unknown, width?: number): string | undefined {
  switch (tool) {
    case "list":
      return renderList(value as Snapshot, width);
    case "tmux_session":
    case "tmux_window":
    case "tmux_pane":
      return renderVerb(value as VerbResult);
    case "plan_tmux_change":
      return renderPlan(value as Plan);
    case "apply_tmux_layout":
      return renderApplied(value as Applied);
    default:
      return undefined;
  }
}
