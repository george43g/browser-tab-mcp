import { describe, expect, it } from "vitest";
import { renderForTool, renderList } from "./render.js";

const session = (id: string, name: string, attached: boolean, group?: string) => ({
  kind: "session" as const,
  key: id,
  id,
  name,
  windowCount: 1,
  attached,
  ...(group === undefined ? {} : { group }),
});
const slot = (sessionId: string, windowId: string, index: number) => ({
  kind: "slot" as const,
  key: `${sessionId}:${windowId}`,
  sessionId,
  windowId,
  index,
  active: true,
});
const snapshot = {
  server: { kind: "server" as const, key: "s", pid: 1, startTime: 1 },
  sessions: [session("$2", "fleet-agent", false, "fleet"), session("$1", "fleet", true, "fleet")],
  slots: [slot("$1", "@7", 3), slot("$2", "@7", 3)],
  windows: [
    {
      kind: "window" as const,
      key: "@7",
      id: "@7",
      name: "work",
      layout: "",
      width: 80,
      height: 24,
    },
  ],
  panes: [
    {
      kind: "pane" as const,
      key: "%9",
      id: "%9",
      windowId: "@7",
      index: 0,
      title: "evil\u001b]0;x\u0007title",
      command: "zsh",
      path: "/tmp/p",
      pid: 5,
      width: 80,
      height: 24,
    },
  ],
  clients: [],
};
// Colour depends on the environment, so compare plain text.
const plain = (s: string) =>
  s.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");

describe("renderList", () => {
  const text = plain(renderList(snapshot));

  it("prints a session group once, under its attached member", () => {
    expect(text.match(/@7/g)).toHaveLength(1);
    expect(text).toContain("$1  fleet  attached  same windows: $2 fleet-agent");
  });

  it("says which window a grouped session is on when it differs", () => {
    const idle = (sessionId: string, windowId: string, index: number) => ({
      ...slot(sessionId, windowId, index),
      active: false,
    });
    const slots = [
      slot("$1", "@7", 3),
      idle("$1", "@8", 4),
      idle("$2", "@7", 3),
      slot("$2", "@8", 4),
    ];
    expect(plain(renderList({ ...snapshot, slots }))).toContain(
      "same windows: $2 fleet-agent on @8",
    );
  });

  it("keeps every id and drops escape sequences from titles", () => {
    expect(text).toContain("%9  zsh");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u0007");
  });

  it("keeps ids when the row is very narrow", () => {
    const narrow = plain(renderList(snapshot, 40));
    expect(narrow).toContain("%9");
    expect(narrow).toContain("@7");
  });
});

describe("renderForTool", () => {
  it("names a verb's effect, what it removed and any failed check", () => {
    const text = plain(
      renderForTool("tmux_window", {
        object: "window",
        verb: "move",
        status: "mismatch",
        tmux: [],
        result: { windowId: "@7", index: 9 },
        removed: { sessions: ["$4"], windows: [], panes: [] },
        checks: [{ check: "slot index", ok: false }],
        notes: ["moved within $1"],
      }) ?? "",
    );
    expect(text).toBe(
      "window move: mismatch  windowId=@7 index=9\nremoved sessions: $4\nnote: moved within $1\ncheck failed: slot index",
    );
  });

  it("gives the exact apply command for a plan", () => {
    expect(
      renderForTool("plan_tmux_change", {
        planId: "p1",
        operation: "gather",
        riskClass: "live-layout",
        targetWindowId: "@1",
        selectionKeys: ["@2"],
        effects: [],
        effectCount: 0,
        notes: [],
        warnings: [],
        snapshotToken: "t",
        expiresAt: 0,
      }),
    ).toContain("tmux-control apply --plan p1");
  });

  it("leaves a tool it does not know to the JSON fallback", () => {
    expect(renderForTool("health_check", {})).toBeUndefined();
  });
});
