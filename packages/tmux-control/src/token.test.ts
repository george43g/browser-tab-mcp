import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SnapshotSchema } from "@george43g/shared-types";
import { describe, expect, it } from "vitest";
import { parseTmuxSnapshot, type TmuxRawSnapshot } from "./adapter/read.js";
import type { TmuxSnapshot } from "./model.js";
import { snapshotToken } from "./token.js";

const snapshot = parseTmuxSnapshot(
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL("./fixtures/linked-2026-09-27.json", import.meta.url)),
      "utf8",
    ),
  ) as TmuxRawSnapshot,
);

describe("snapshot token contract (M5)", () => {
  it("is '<bootId>:<revision>', with the bootId from the server's pid and start time", () => {
    const token = snapshotToken(snapshot);
    expect(token).toMatch(/^[^:]+:[0-9a-f]{16}$/);
    expect(token.split(":")[0]).toBe("35143.1790452339");
  });

  it("is the same contract browser-tab writes: an opaque string the shared schema accepts", () => {
    // The shared contract documents the format and equality-only comparison;
    // the tmux token must satisfy the same field.
    const field = SnapshotSchema.shape.snapshotToken;
    expect(field.safeParse(snapshotToken(snapshot)).success).toBe(true);
    expect(field.description).toMatch(/'<bootId>:<revision>'.*EQUALITY/s);
  });

  it("control: the same structure gives the same token", () => {
    const copy = JSON.parse(JSON.stringify(snapshot)) as TmuxSnapshot;
    expect(snapshotToken(copy)).toBe(snapshotToken(snapshot));
  });

  it("ignores what a person changes while working: names, titles, commands, sizes, focus", () => {
    const busy: TmuxSnapshot = {
      ...snapshot,
      windows: snapshot.windows.map((w) => ({ ...w, name: "renamed", layout: "x", width: 1 })),
      panes: snapshot.panes.map((p) => ({ ...p, title: "t", command: "vim", path: "/tmp" })),
      slots: snapshot.slots.map((s) => ({ ...s, active: !s.active })),
      clients: [],
    };
    expect(snapshotToken(busy)).toBe(snapshotToken(snapshot));
  });

  it("changes when a pane moves, a pane appears, or the server restarts", () => {
    const base = snapshotToken(snapshot);
    const moved: TmuxSnapshot = {
      ...snapshot,
      panes: snapshot.panes.map((p) => (p.id === "%1" ? { ...p, windowId: "@1", index: 1 } : p)),
    };
    const added: TmuxSnapshot = {
      ...snapshot,
      panes: [
        ...snapshot.panes,
        { ...(snapshot.panes[0] as TmuxSnapshot["panes"][number]), id: "%9", key: "%9", index: 2 },
      ],
    };
    const restarted: TmuxSnapshot = { ...snapshot, server: { ...snapshot.server, startTime: 1 } };
    expect(snapshotToken(moved)).not.toBe(base);
    expect(snapshotToken(added)).not.toBe(base);
    expect(snapshotToken(restarted).split(":")[0]).not.toBe(base.split(":")[0]);
  });
});
