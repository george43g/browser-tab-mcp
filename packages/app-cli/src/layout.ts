/**
 * Width-safe text rows, shared by every app's renderer.
 *
 * TWO RULES, both learned the hard way in browser-tab:
 *
 *   1. Width is a promise. `layoutRow` DROPS optional columns before squeezing
 *      the flexible one. A floor such as `Math.max(12, width - fixed)` cannot
 *      prevent an overflow; it hands the title more room than the row has.
 *   2. The actionable field is load-bearing. An id you would paste into the
 *      next command has no `sacrifice`, so it is never dropped: a row you can
 *      read but cannot act on has lost the only reason it was printed.
 */

export const DEFAULT_WIDTH = 100;

/** Terminal width to lay out for, clamped to something sane for pipes/tests. */
export function layoutWidth(columns = process.stdout.columns): number {
  if (!Number.isFinite(columns) || (columns as number) <= 0) return DEFAULT_WIDTH;
  return Math.max(40, Math.min(200, Math.floor(columns as number)));
}

/**
 * Truncate to `max` display columns, marking elision with a single ellipsis.
 * Control characters become spaces first: titles and names come from web pages
 * and programs, and an escape sequence in one must not reach the terminal.
 */
export function truncate(s: string, max: number): string {
  const flat = String(s ?? "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  if (max <= 1) return flat.slice(0, Math.max(0, max));
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

const GAP = "  ";
/** Below this a title is unreadable, so drop a column instead of squeezing. */
const MIN_FLEX = 12;

/**
 * One column of a row. `text` is always PLAIN — width maths must never see
 * colour, because an SGR escape costs bytes and zero columns.
 */
export interface Cell {
  text: string;
  /** Applied after the maths, so colour cannot push a row over the width. */
  paint?: (s: string) => string;
  /** Drop order when the row won't fit; higher goes first. Absent = never. */
  sacrifice?: number;
  /** The one cell that absorbs slack. At most one per row. */
  flex?: boolean;
  /** Separator before this cell. Defaults to `GAP`; `" "` keeps a marker tight. */
  gap?: string;
}

/**
 * Lay out one row inside `width`, dropping optional columns before squeezing
 * the flexible one.
 *
 * The old shape — `truncate(title, Math.max(12, width - fixed))` — used a FLOOR
 * where a clamp was needed. Once the fixed columns exceeded `width - 12` the
 * floor handed the title more room than the row actually had, so the line ran
 * over: at 60 columns a journal row overflowed by 2 characters. A floor cannot
 * prevent overflow. Only dropping a column, or truncating to what is genuinely
 * left, can — so this does both, in that order.
 *
 * Empty cells are omitted entirely (no double gap), and a cell with no
 * `sacrifice` is load-bearing: the handle you'd paste into `focus` survives
 * even at 40 columns, because a row you can read but can't act on is useless.
 */
export function layoutRow(cells: Cell[], width: number, indent = ""): string {
  let live = cells.filter((c) => c.text !== "");
  const fixedWidth = (cs: Cell[]): number =>
    cs.reduce(
      (n, c, i) => n + (c.flex ? 0 : c.text.length) + (i === 0 ? 0 : (c.gap ?? GAP).length),
      indent.length,
    );

  const flex = live.find((c) => c.flex);
  while (width - fixedWidth(live) < (flex ? MIN_FLEX : 0)) {
    // Highest sacrifice first; ties resolve to the rightmost, which reads as
    // "trim from the end".
    let victim = -1;
    let worst = -1;
    live.forEach((c, i) => {
      if (c.sacrifice !== undefined && c.sacrifice >= worst) {
        worst = c.sacrifice;
        victim = i;
      }
    });
    if (victim < 0) break;
    live = live.filter((_, i) => i !== victim);
  }

  const budget = Math.max(1, width - fixedWidth(live));
  return live.reduce((line, c, i) => {
    const text = c.flex ? truncate(c.text, budget) : c.text;
    return line + (i === 0 ? "" : (c.gap ?? GAP)) + (c.paint ? c.paint(text) : text);
  }, indent);
}

/**
 * Local wall-clock for an epoch-ms timestamp — `HH:MM:SS` today, `MM-DD
 * HH:MM:SS` on any other day.
 *
 * WHY THE DATE APPEARS AT ALL. `journal` and `history` are reverse-chronological
 * lists that routinely span midnight. With a time-only column, `23:59:01` sits
 * directly above `00:05:12` and the list reads as mis-sorted — the reader
 * distrusts the ordering, which is the one thing those views are for.
 *
 * The date is shown only when it differs from `reference`, so the common case
 * keeps its 8-column width. That makes mixed-day rows ragged on purpose: the
 * wider row IS the signal that the day changed.
 */
export function clockOf(ts: number, reference: Date = new Date()): string {
  if (!Number.isFinite(ts)) return "--:--:--";
  const at = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  const time = `${p(at.getHours())}:${p(at.getMinutes())}:${p(at.getSeconds())}`;
  const sameDay =
    at.getFullYear() === reference.getFullYear() &&
    at.getMonth() === reference.getMonth() &&
    at.getDate() === reference.getDate();
  return sameDay ? time : `${p(at.getMonth() + 1)}-${p(at.getDate())} ${time}`;
}

/** Compact duration for an elapsed second count (uptime, age). */
export function shortDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "?";
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86_400)}d${Math.floor((s % 86_400) / 3600)}h`;
}
