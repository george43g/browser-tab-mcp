import { afterEach, describe, expect, it, vi } from "vitest";
import { readTmuxSnapshot } from "./adapter/read.js";
import {
  applyGather,
  type GatherPlan,
  planGather,
  TmuxPlanBecameDestructiveError,
  TmuxPlanStaleError,
} from "./gather.js";
import {
  attachControlClient,
  startTestServer,
  type TestServer,
  tmuxAvailable,
} from "./test-server.js";
import { snapshotToken } from "./token.js";

// These tests spawn real processes (tmux servers, built bins, a fake daemon).
// Under a loaded machine or a slow CI runner they take 6-9 s, past vitest's
// 5 s default, and fail as timeouts rather than as wrong behaviour.
vi.setConfig({ testTimeout: 30_000 });

// M4 and M5 on a private `-L` server, killed after each case.
const effectIt = tmuxAvailable ? it : it.skip;
let server: TestServer | undefined;
afterEach(() => {
  server?.kill();
  server = undefined;
});

const fmt = (s: TestServer, target: string, format: string) =>
  s.tmux("display-message", "-p", "-t", target, format);

/**
 * base:0 "target" (1 pane), linked into session "show" too.
 * base: "src-a" with two panes; "src-b" with one; "src-c" with one, linked into "show".
 */
function scene() {
  const s = startTestServer("tmux-gather-test", "base");
  server = s;
  const connection = { socketName: s.socket };
  s.tmux("rename-window", "-t", "base:0", "target");
  const target = fmt(s, "base:target", "#{window_id}");
  const mk = (name: string) =>
    s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:", "-n", name, "sleep 600");
  const a = mk("src-a");
  s.tmux("split-window", "-d", "-t", a, "sleep 600");
  const b = mk("src-b");
  const c = mk("src-c");
  s.tmux("new-session", "-d", "-s", "show", "-n", "spare", "sleep 600");
  s.tmux("link-window", "-d", "-s", target, "-t", "show:");
  s.tmux("link-window", "-d", "-s", c, "-t", "show:");
  const last = (w: string) =>
    s
      .tmux("list-panes", "-t", w, "-F", "#{pane_id} #{pane_pid}")
      .split("\n")
      .at(-1)
      ?.split(" ") as [string, string];
  return { s, connection, target, a, b, c, last };
}

const sources = {
  kind: "where",
  scope: { kind: "scope", scope: "windows" },
  predicate: { kind: "cmp", field: "name", op: "prefix", value: "src-" },
} as const;

describe("M4: gather — preview, apply, verify", () => {
  effectIt(
    "preview declares joins, windowRemoved for emptied windows, and linked-window notes",
    async () => {
      const { connection, target, a, b, c, last } = scene();
      const plan = planGather(await readTmuxSnapshot(connection), {
        selector: sources,
        target: "target",
      });

      expect(plan.selectionKeys).toEqual([a, b, c]);
      expect(plan.riskClass).toBe("live-layout");
      const joins = plan.effects.filter((e) => e.kind === "joinPane");
      expect(joins.map((e) => [e.paneId, String(e.pid), e.fromWindowId, e.toWindowId])).toEqual([
        [...last(a), a, target],
        [...last(b), b, target],
        [...last(c), c, target],
      ]);
      // src-a keeps a pane, so only src-b and src-c are emptied.
      const removed = plan.effects.filter((e) => e.kind === "windowRemoved");
      expect(removed.map((e) => e.windowId)).toEqual([b, c]);
      expect(
        removed[1]?.kind === "windowRemoved" && removed[1].slots.map((s) => s.sessionName),
      ).toEqual(["base", "show"]);
      for (const effect of plan.effects) {
        expect(effect.preconditions).toContainEqual({
          kind: "snapshotToken",
          token: plan.snapshotToken,
        });
      }
      expect(joins[0]?.preconditions.map((p) => p.kind)).toEqual([
        "snapshotToken",
        "paneInWindow",
        "windowExists",
        "sourceIsNotTarget",
      ]);
      expect(plan.notes.join("\n")).toContain(
        `also changes window ${target} as seen in session base (slot 0), session show`,
      );
      expect(plan.notes.join("\n")).toContain(
        `Window ${c} loses its only pane and is removed from session base`,
      );
    },
  );

  effectIt(
    "apply moves each last pane with its pid and removes exactly the declared windows",
    async () => {
      const { s, connection, target, a, b, c, last } = scene();
      const moved = [last(a), last(b), last(c)];
      const targetActive = fmt(s, target, "#{pane_id}");
      const plan = planGather(await readTmuxSnapshot(connection), { windows: [a, b, c], target });
      const result = await applyGather(connection, plan);

      expect(result.status).toBe("success");
      expect(result.checks.every((check) => check.ok)).toBe(true);
      expect(result.results.map((r) => r.status)).toEqual(Array(5).fill("applied"));
      // Read back from tmux directly.
      for (const [paneId, pid] of moved) {
        expect(fmt(s, paneId, "#{window_id} #{pane_pid}")).toBe(`${target} ${pid}`);
      }
      const windows = s.tmux("list-windows", "-a", "-F", "#{window_id}");
      expect(windows).toContain(a);
      expect(windows).not.toContain(b);
      expect(windows).not.toContain(c);
      expect(s.tmux("list-panes", "-t", a, "-F", "#{pane_id}").split("\n")).toHaveLength(1);
      // -d: the target window keeps its active pane.
      expect(fmt(s, target, "#{pane_id}")).toBe(targetActive);
      expect(result.snapshotTokenAfter).not.toBe(result.snapshotTokenBefore);
    },
  );

  effectIt("a declared windowRemoved that does not happen is a reported failure", async () => {
    const { connection, target, a } = scene();
    const real = planGather(await readTmuxSnapshot(connection), { windows: [a], target });
    const join = real.effects[0];
    if (join?.kind !== "joinPane") throw new Error("expected a join");
    // src-a keeps one pane after the join; claim it would be removed.
    const lying: GatherPlan = {
      ...real,
      effects: [
        ...real.effects,
        {
          kind: "windowRemoved",
          risk: "live-layout",
          windowId: a,
          causedBy: join.paneId,
          slots: [],
          preconditions: [],
        },
      ],
    };
    const result = await applyGather(connection, lying);
    expect(result.status).toBe("failed");
    expect(result.checks.find((check) => !check.ok)?.check).toBe(`window ${a} is gone`);
  });

  effectIt("a selector resolving to panes is refused before anything runs", async () => {
    const { connection } = scene();
    const snapshot = await readTmuxSnapshot(connection);
    expect(() =>
      planGather(snapshot, { selector: { kind: "scope", scope: "panes" }, target: "target" }),
    ).toThrow(/must resolve to windows or slots/);
  });
});

describe("M4: a gather that empties a session", () => {
  effectIt(
    "declares sessionRemoved, keeps a session that still has a linked slot, and verifies",
    async () => {
      const s = startTestServer("tmux-gather-test", "base");
      server = s;
      const connection = { socketName: s.socket };
      const target = fmt(s, "base:0", "#{window_id}");
      // "solo": one window, one pane. "pair": one window, one pane, plus a link
      // of base's target window, so it keeps a slot after the gather.
      s.tmux("new-session", "-d", "-s", "solo", "sleep 600");
      s.tmux("new-session", "-d", "-s", "pair", "sleep 600");
      s.tmux("link-window", "-d", "-s", target, "-t", "pair:");
      const soloId = fmt(s, "solo", "#{session_id}");
      const pairId = fmt(s, "pair", "#{session_id}");
      const soloWin = fmt(s, "solo:0", "#{window_id}");
      const pairWin = fmt(s, "pair:0", "#{window_id}");

      const snapshot = await readTmuxSnapshot(connection);
      const plan = planGather(snapshot, { windows: [soloWin, pairWin], target });
      const sessionEffects = plan.effects.filter((e) => e.kind === "sessionRemoved");
      expect(sessionEffects).toEqual([
        {
          kind: "sessionRemoved",
          risk: "live-layout",
          sessionId: soloId,
          sessionName: "solo",
          causedBy: [fmt(s, soloWin, "#{pane_id}")],
          attachedClients: [],
          preconditions: [
            { kind: "snapshotToken", token: plan.snapshotToken },
            { kind: "sessionExists", sessionId: soloId },
          ],
        },
      ]);
      expect(plan.riskClass).toBe("live-layout");
      expect(plan.notes.join("\n")).toContain(`Session solo (${soloId}) loses its last window`);

      // With a client attached the same effect is destructive (apply refuses it).
      const attached = planGather(
        {
          ...snapshot,
          clients: [
            {
              kind: "client",
              key: "client:1",
              tty: "/dev/ttys999",
              name: "c",
              pid: 1,
              sessionId: soloId,
            },
          ],
        },
        { windows: [soloWin, pairWin], target },
      );
      expect(attached.effects.find((e) => e.kind === "sessionRemoved")?.risk).toBe("destructive");
      expect(attached.riskClass).toBe("destructive");

      const result = await applyGather(connection, plan);
      expect(result.status).toBe("success");
      expect(result.checks.map((c) => c.check)).toContain(`session ${soloId} is gone`);
      const sessions = s.tmux("list-sessions", "-F", "#{session_id}").split("\n");
      expect(sessions).not.toContain(soloId);
      expect(sessions).toContain(pairId);
      expect(s.tmux("list-windows", "-t", pairId, "-F", "#{window_id}")).toBe(target);
    },
  );
});

describe("apply re-checks attachment for sessions it removes", () => {
  for (const attach of [false, true]) {
    effectIt(
      attach
        ? "inversion: a client attached after the preview makes apply refuse; nothing moves"
        : "control: the same flow with nothing attached applies",
      async () => {
        const s = startTestServer("tmux-gather-test", "base");
        server = s;
        const connection = { socketName: s.socket };
        const target = fmt(s, "base:0", "#{window_id}");
        s.tmux("new-session", "-d", "-s", "solo", "sleep 600");
        const soloWin = fmt(s, "solo:0", "#{window_id}");
        const plan = planGather(await readTmuxSnapshot(connection), { windows: [soloWin], target });
        const removal = plan.effects.find((e) => e.kind === "sessionRemoved");
        expect(removal?.risk).toBe("live-layout");

        const client = attach ? await attachControlClient(s, "solo") : undefined;
        try {
          const layout = s.tmux("list-panes", "-a", "-F", "#{pane_id} #{window_id}");
          if (attach) {
            const refusal = applyGather(connection, plan);
            await expect(refusal).rejects.toBeInstanceOf(TmuxPlanBecameDestructiveError);
            await expect(refusal).rejects.toThrow(
              /Plan became destructive since the preview: session \$\d+ now has attached client/,
            );
            expect(s.tmux("list-panes", "-a", "-F", "#{pane_id} #{window_id}")).toBe(layout);
            expect(s.tmux("list-sessions", "-F", "#{session_name}")).toContain("solo");
          } else {
            const result = await applyGather(connection, plan);
            expect(result.status).toBe("success");
            expect(s.tmux("list-sessions", "-F", "#{session_name}")).not.toContain("solo");
          }
        } finally {
          client?.close();
        }
      },
    );
  }
});

describe("M5: staleness token", () => {
  effectIt("control: two reads with no change give equal tokens", async () => {
    const { connection } = scene();
    const first = snapshotToken(await readTmuxSnapshot(connection));
    const second = snapshotToken(await readTmuxSnapshot(connection));
    expect(second).toBe(first);
  });

  effectIt(
    "a human split between preview and apply is refused as stale; a fresh plan applies",
    async () => {
      const { s, connection, target, a } = scene();
      const plan = planGather(await readTmuxSnapshot(connection), { windows: [a], target });
      const planned = plan.effects[0];
      if (planned?.kind !== "joinPane") throw new Error("expected a join");

      // A person splits src-a the ordinary way (no -d): the plan's "last pane" is no longer last.
      // Splitting the planned pane puts the new pane after it, at the end.
      s.tmux("split-window", "-t", planned.paneId, "sleep 600");
      const panesBefore = s.tmux("list-panes", "-a", "-F", "#{pane_id} #{window_id}");

      const refusal = applyGather(connection, plan);
      await expect(refusal).rejects.toBeInstanceOf(TmuxPlanStaleError);
      await expect(applyGather(connection, plan)).rejects.toThrow(
        /Plan is stale: tmux structure changed since the preview/,
      );
      expect(s.tmux("list-panes", "-a", "-F", "#{pane_id} #{window_id}")).toBe(panesBefore);

      const fresh = planGather(await readTmuxSnapshot(connection), { windows: [a], target });
      const freshJoin = fresh.effects[0];
      expect(freshJoin?.kind === "joinPane" && freshJoin.paneId).not.toBe(planned.paneId);
      const result = await applyGather(connection, fresh);
      expect(result.status).toBe("success");
      expect(freshJoin?.kind === "joinPane" && fmt(s, freshJoin.paneId, "#{window_id}")).toBe(
        target,
      );
    },
  );
});
