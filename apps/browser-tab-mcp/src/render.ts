/**
 * Human-readable renderers for CLI results.
 *
 * WHY THIS LIVES HERE, not in mcp-kit: `dispatch.ts` builds its text block with
 * `JSON.stringify(result)` and that is the MCP protocol surface — a host parses
 * it. Rendering for humans therefore belongs on the CLI side of the boundary and
 * runs only when the resolved output mode is "human". `--json`, a piped stdout
 * and `CI=true` all keep the exact JSON that scripts already depend on.
 *
 * Every renderer is a pure `value -> string`, so they unit-test without a TTY.
 * Colour depends on the ambient environment (`NO_COLOR`, `FORCE_COLOR`, isatty),
 * so tests strip SGR rather than assuming it is off.
 *
 * TWO RULES every row here obeys, both learned the hard way:
 *
 *   1. Width is a promise. Rows go through `layoutRow`, which DROPS optional
 *      columns before squeezing the flexible one. The previous
 *      `Math.max(12, width - fixed)` was a floor, and a floor cannot prevent an
 *      overflow — it hands the title more room than the row has.
 *   2. The actionable field is load-bearing. A handle (`t:chrome:x11`,
 *      `w:chrome:x1`) and the `cg:` join key are never dropped, because a row
 *      you can read but cannot feed back into `focus`/`window set` has lost the
 *      only reason it was printed.
 */

import {
  type Cell,
  clockOf,
  DEFAULT_WIDTH,
  layoutRow,
  shortDuration,
  truncate,
} from "@george43g/app-cli";
import { color } from "@george43g/cli-kit";

/** Host portion of a URL, falling back to the raw string for non-URLs. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

interface TabLike {
  tabId?: string;
  title?: string;
  url?: string;
  active?: boolean;
  pinned?: boolean;
  audible?: boolean;
  muted?: boolean;
  discarded?: boolean;
  frozen?: boolean;
  groupId?: string;
}

interface WindowLike {
  windowId?: string;
  cgWindowId?: number | null;
  state?: string;
  focused?: boolean;
  incognito?: boolean;
  bounds?: { x: number; y: number; w: number; h: number };
  tabs?: TabLike[];
  tabCount?: number;
}

interface TabGroupLike {
  groupId?: string;
  title?: string;
  color?: string;
}

interface BrowserLike {
  browser?: string;
  running?: boolean;
  dataSource?: string;
  extensionConnected?: boolean;
  windows?: WindowLike[];
  tabGroups?: TabGroupLike[];
}

interface SnapshotLike {
  browsers?: BrowserLike[];
  focusedBrowser?: string | null;
  generatedAt?: number;
}

/**
 * Chrome's tab-group palette → the closest terminal colour.
 *
 * WHY THIS EXISTS AT ALL. `color` has been in `TabGroupSchema` since v2: the
 * extension maps it from Chrome, `group_tabs --color` writes it, and the
 * snapshot carries it end to end — and no renderer has ever shown it, so the
 * one visual property of a tab group was invisible in every human surface.
 *
 * Painted, never spelled: the cell's TEXT is the group title, so width maths
 * sees exactly the glyphs that print. Colour rides in `paint`, which
 * `layoutRow` applies after the arithmetic — an SGR escape costs bytes and zero
 * columns. Terminals have no pink; magenta is the honest approximation, and an
 * unknown colour name falls through undecorated rather than guessing.
 */
const GROUP_PAINT: Record<string, (s: string) => string> = {
  grey: color.dim,
  blue: color.blue,
  red: color.red,
  yellow: color.yellow,
  green: color.green,
  pink: color.magenta,
  purple: color.magenta,
  cyan: color.cyan,
  orange: color.yellow,
};

/** The `⊞title` cell for a tab, or an empty cell when it is ungrouped. */
function groupCell(t: TabLike, groups: readonly TabGroupLike[]): Cell {
  if (!t.groupId) return { text: "" };
  const g = groups.find((x) => x.groupId === t.groupId);
  const label = g?.title?.trim() ? g.title.trim() : (g?.color ?? "group");
  const paint = g?.color ? GROUP_PAINT[g.color] : undefined;
  return {
    text: `⊞${label}`,
    ...(paint ? { paint } : {}),
    // Below the host but above the state flags: the group is a stronger
    // organising signal than "pinned", weaker than where the tab points.
    sacrifice: 3,
  };
}

/** Compact state flags for one tab, e.g. "pinned audible". */
function tabBadges(t: TabLike): string {
  const on: string[] = [];
  if (t.pinned) on.push("pinned");
  if (t.audible && !t.muted) on.push("audible");
  if (t.muted) on.push("muted");
  if (t.frozen) on.push("frozen");
  else if (t.discarded) on.push("asleep");
  return on.length ? on.join(" ") : "";
}

/**
 * browser → window → tab tree. A flat table cannot show the nesting that makes
 * this data usable (and the TUI already proves the tree reads well).
 */
export function renderSnapshot(snap: SnapshotLike, width = DEFAULT_WIDTH): string {
  const browsers = snap.browsers ?? [];
  if (browsers.length === 0) return "No browsers reported.";
  const out: string[] = [];

  for (const b of browsers) {
    const name = b.browser ?? "?";
    if (!b.running) {
      out.push(`${color.bold(name)} ${color.dim("— not running")}`);
      continue;
    }
    const windows = b.windows ?? [];
    const tabCount = windows.reduce(
      (n, w) => n + (w.tabs?.length ? w.tabs.length : (w.tabCount ?? 0)),
      0,
    );
    const src = b.dataSource ?? "?";
    out.push(
      layoutRow(
        [
          { text: name, paint: color.bold },
          {
            text: `${src} · ${plural(windows.length, "window")} · ${plural(tabCount, "tab")}`,
            paint: color.dim,
            flex: true,
          },
          {
            text: snap.focusedBrowser === name ? "← focused" : "",
            paint: color.green,
            sacrifice: 1,
          },
        ],
        width,
      ),
    );

    for (const w of windows) {
      const hasCg = w.cgWindowId != null;
      out.push(
        layoutRow(
          [
            { text: w.windowId ?? "?", paint: color.cyan },
            { text: w.state ?? "normal", paint: color.dim, sacrifice: 3 },
            { text: w.bounds ? `${w.bounds.w}×${w.bounds.h}` : "", paint: color.dim, sacrifice: 4 },
            // The join key. A window with no cgWindowId is the thing you most
            // need to see, so `cg:` outlives every cosmetic column around it.
            {
              text: hasCg ? `cg:${w.cgWindowId}` : "cg:none",
              paint: hasCg ? color.dim : color.yellow,
            },
            { text: w.incognito ? "incognito" : "", paint: color.dim, sacrifice: 2 },
            { text: w.focused ? "focused" : "", paint: color.dim, sacrifice: 1 },
          ],
          width,
          "  ",
        ),
      );

      for (const t of w.tabs ?? []) {
        out.push(
          layoutRow(
            [
              { text: t.active ? "▸" : " ", ...(t.active ? { paint: color.green } : {}) },
              // The handle is what you paste into `focus`/`act`, so it never
              // gets dropped — a row you can read but can't act on is useless.
              { text: t.tabId ?? "?", paint: color.dim, gap: " " },
              { text: t.title ?? "(untitled)", flex: true },
              { text: hostOf(t.url ?? ""), paint: color.dim, sacrifice: 2 },
              groupCell(t, b.tabGroups ?? []),
              { text: tabBadges(t), paint: color.yellow, sacrifice: 4 },
            ],
            width,
            "    ",
          ),
        );
      }
    }
  }
  return out.join("\n");
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

interface JournalRecordLike {
  ts?: number;
  browser?: string;
  kind?: string;
  title?: string;
  url?: string;
  tabId?: string;
  windowId?: string;
}

/**
 * The handle this row is ABOUT — the one you'd act on.
 *
 * `windowMru` answers "which window did I use last", so its answer is a window
 * handle for `focus` / `window set`; every other view is tab-shaped. `nav`
 * records carry no window at all. Falling back keeps a row actionable rather
 * than printing an empty column.
 */
function handleOf(r: JournalRecordLike, section: string, view: string): string {
  if (section === "nav") return r.tabId ?? "?";
  if (view === "windowMru") return r.windowId ?? r.tabId ?? "?";
  return r.tabId ?? r.windowId ?? "?";
}

/** Journal views all carry arrays of focus/nav records; render them uniformly. */
export function renderJournal(value: unknown, width = DEFAULT_WIDTH): string {
  const v = (value ?? {}) as Record<string, unknown>;
  const view = typeof v.view === "string" ? v.view : "journal";
  const sections = Object.entries(v).filter(([, val]) => Array.isArray(val)) as Array<
    [string, JournalRecordLike[]]
  >;
  if (sections.length === 0 || sections.every(([, rows]) => rows.length === 0)) {
    return `${color.bold(view)} ${color.dim("— no records")}`;
  }

  const out: string[] = [];
  for (const [key, rows] of sections) {
    // A journal result carries every view's array, most of them empty. Printing
    // a header per empty section buries the one section that has data.
    if (rows.length === 0) continue;
    out.push(`${color.bold(view)} ${color.dim(`· ${key} · ${plural(rows.length, "record")}`)}`);
    for (const r of rows) {
      out.push(
        layoutRow(
          [
            { text: clockOf(r.ts ?? Number.NaN), paint: color.dim, sacrifice: 2 },
            { text: r.browser ?? "?", sacrifice: 1 },
            { text: (r.kind ?? "?").padEnd(12), paint: color.cyan, sacrifice: 4 },
            // THE POINT OF AN MRU VIEW. Without a handle the output cannot be
            // fed to `focus` / `window set`, which is the only reason to ask
            // "which window did I use last" — so this is never dropped, and at
            // 40 columns it is the last column standing beside the title.
            { text: handleOf(r, key, view), paint: color.cyan },
            { text: r.title ?? r.url ?? "(no title)", flex: true },
            { text: hostOf(r.url ?? ""), paint: color.dim, sacrifice: 3 },
          ],
          width,
          "  ",
        ),
      );
    }
  }
  return out.join("\n");
}

interface HistoryRowLike {
  url?: string;
  title?: string;
  visitTime?: number;
  visitCount?: number;
  browser?: string;
}

interface HistorySourceLike {
  browser?: string;
  source?: string;
  status?: string;
  rows?: number;
  reason?: string;
}

/**
 * Per-source outcome — the field that makes an empty answer legible.
 *
 * `sources` exists because "Chrome-only rows" and "Safari had nothing" and
 * "Safari was never asked" were indistinguishable. Dropping it from the human
 * view reintroduced exactly the ambiguity the field was added to kill, and it
 * matters MOST on the empty path, where there are no rows to reason from — so
 * this prints there too.
 */
function renderSources(sources: HistorySourceLike[], width: number): string[] {
  if (sources.length === 0) return [];
  const paint = (status: string) =>
    status === "error" ? color.red : status === "unavailable" ? color.yellow : color.dim;
  return [
    color.dim("  sources"),
    ...sources.map((s) => {
      const status = s.status ?? "?";
      return layoutRow(
        [
          { text: (s.browser ?? "?").padEnd(8) },
          // At a narrow width the REASON is what you need — losing "extension"
          // vs "safari-db" costs you less than losing "Full Disk Access denied".
          { text: (s.source ?? "?").padEnd(10), paint: color.dim, sacrifice: 1 },
          { text: status.padEnd(11), paint: paint(status) },
          { text: s.reason ?? `${s.rows ?? 0} rows`, paint: color.dim, flex: true },
        ],
        width,
        "    ",
      );
    }),
  ];
}

export function renderHistory(value: unknown, width = DEFAULT_WIDTH): string {
  const v = (value ?? {}) as {
    rows?: HistoryRowLike[];
    truncated?: boolean;
    sources?: HistorySourceLike[];
  };
  const rows = v.rows ?? [];
  const sources = v.sources ?? [];
  if (rows.length === 0) {
    return [`${color.bold("history")} ${color.dim("— no rows")}`, ...renderSources(sources, width)]
      .join("\n")
      .trimEnd();
  }
  const out: string[] = [
    `${color.bold("history")} ${color.dim(`· ${plural(rows.length, "row")}${v.truncated ? " (truncated)" : ""}`)}`,
  ];
  for (const r of rows) {
    out.push(
      layoutRow(
        [
          { text: clockOf(r.visitTime ?? Number.NaN), paint: color.dim, sacrifice: 2 },
          { text: r.browser ?? "?", sacrifice: 1 },
          { text: r.title ?? r.url ?? "", flex: true },
          { text: hostOf(r.url ?? ""), paint: color.dim, sacrifice: 3 },
          {
            text: (r.visitCount ?? 1) > 1 ? `×${r.visitCount}` : "",
            paint: color.dim,
            sacrifice: 4,
          },
        ],
        width,
        "  ",
      ),
    );
  }
  out.push(...renderSources(sources, width));
  return out.join("\n");
}

interface DaemonStatusLike {
  reachable?: boolean;
  pid?: number | null;
  build?: string;
  version?: string;
  socket?: string;
  launchAgent?: string;
  contractVersion?: number;
  wsPort?: number;
  pollMs?: number;
  uptimeS?: number;
  correlationTier?: string;
  subscribers?: number;
  extensionInfo?: Array<{ browser?: string; extVersion?: string; stale?: boolean }>;
}

export function renderDaemonStatus(value: unknown): string {
  const s = (value ?? {}) as DaemonStatusLike;
  const head = s.reachable
    ? `${color.green("● running")}  ${color.dim(`pid ${s.pid ?? "?"} · up ${shortDuration(s.uptimeS ?? Number.NaN)}`)}`
    : color.red("○ not reachable");
  const rows: Array<[string, string]> = [
    ["build", s.build ?? s.version ?? "?"],
    ["socket", s.socket ?? "?"],
    ["launchd", s.launchAgent ?? "?"],
    [
      "wiring",
      `contract v${s.contractVersion ?? "?"} · ws :${s.wsPort ?? "?"} · poll ${s.pollMs ?? "?"}ms · tier ${s.correlationTier ?? "?"}`,
    ],
  ];
  const ext = s.extensionInfo ?? [];
  rows.push([
    "extensions",
    ext.length === 0
      ? color.dim("none connected")
      : ext
          .map(
            (e) =>
              `${e.browser ?? "?"} ${e.extVersion ?? "?"}${e.stale ? color.yellow(" STALE") : ""}`,
          )
          .join(" · "),
  ]);
  if (s.subscribers !== undefined) rows.push(["subscribers", String(s.subscribers)]);

  const pad = Math.max(...rows.map(([k]) => k.length));
  return [
    `${color.bold("daemon")}  ${head}`,
    ...rows.map(([k, v]) => `  ${color.dim(k.padEnd(pad))}  ${v}`),
  ].join("\n");
}

/** A page's text as text. Metadata and state modes have none, so they stay JSON. */
export function renderPage(value: unknown): string | undefined {
  const page = value as { text?: string; title?: string; url?: string; truncated?: boolean };
  if (page.text === undefined) return undefined;
  // get_page already marks its text; the printer marks the whole output instead.
  const text = page.text.replace(/^<untrusted>\n([\s\S]*)\n<\/untrusted>$/, "$1");
  const head = [page.title, page.url].filter(Boolean).map((line) => truncate(String(line), 200));
  return [...head, "", text, ...(page.truncated ? ["", "(cut off at the size limit)"] : [])]
    .join("\n")
    .trimStart();
}

export function renderClosed(value: unknown, width = DEFAULT_WIDTH): string {
  const rows =
    (
      value as {
        closedTabs?: { closedTabId?: string; title?: string; url?: string; closedAt?: number }[];
      }
    ).closedTabs ?? [];
  if (rows.length === 0) return "No recently closed tabs.";
  return rows
    .map((tab) =>
      layoutRow(
        [
          { text: tab.closedTabId ?? "?", paint: color.cyan },
          { text: tab.closedAt === undefined ? "" : clockOf(tab.closedAt), sacrifice: 2 },
          { text: tab.title ?? "(untitled)", flex: true },
          { text: hostOf(tab.url ?? ""), paint: color.dim, sacrifice: 1 },
        ],
        width,
      ),
    )
    .join("\n");
}

/**
 * Human rendering for a tool result, or `undefined` when the tool has no
 * dedicated renderer — callers fall back to the JSON text block, so adding a
 * tool never silently degrades its output.
 */
export function renderForTool(
  tool: string,
  value: unknown,
  width = DEFAULT_WIDTH,
): string | undefined {
  if (value === null || typeof value !== "object") return undefined;
  switch (tool) {
    case "list_tabs":
      return renderSnapshot(value as SnapshotLike, width);
    case "journal":
      return renderJournal(value, width);
    case "history":
      return renderHistory(value, width);
    case "daemon_status":
      return renderDaemonStatus(value);
    case "get_page":
      return renderPage(value);
    case "closed_tabs":
      return renderClosed(value, width);
    default:
      return undefined;
  }
}
