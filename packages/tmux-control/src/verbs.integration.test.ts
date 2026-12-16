import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachControlClient,
  startTestServer,
  type TestServer,
  tmuxAvailable,
} from "./test-server.js";
import { runPaneVerb, runSessionVerb, runWindowVerb, type VerbResult } from "./verbs.js";

// These tests spawn real processes (tmux servers, built bins, a fake daemon).
// Under a loaded machine or a slow CI runner they take 6-9 s, past vitest's
// 5 s default, and fail as timeouts rather than as wrong behaviour.
vi.setConfig({ testTimeout: 30_000 });

// Every case runs on its own private `-L` server and kills it afterwards.
const effectIt = tmuxAvailable ? it : it.skip;
let server: TestServer | undefined;
const start = (first = "base") => {
  server = startTestServer("tmux-verbs-test", first);
  return { server, connection: { socketName: server.socket } };
};
afterEach(() => {
  server?.kill();
  server = undefined;
});

/** Independent read-back: straight from tmux, not through the library. */
const fmt = (s: TestServer, target: string, format: string) =>
  s.tmux("display-message", "-p", "-t", target, format);
const verified = (result: VerbResult) => {
  expect(result.checks.filter((c) => !c.ok)).toEqual([]);
  expect(result.status).toBe("verified");
};

describe("why caller text is escaped", () => {
  effectIt("control: tmux itself expands formats in a window name", () => {
    const { server: s } = start();
    const win = fmt(s, "base", "#{window_id}");
    s.tmux("rename-window", "-t", win, "raw#{session_name}");
    // Unescaped, the stored name is the session's name, not the text sent.
    expect(fmt(s, win, "#{window_name}")).toBe("rawbase");
  });
});

describe("a trailing semicolon is text, not a command separator", () => {
  const windowIds = (s: TestServer) =>
    s.tmux("list-windows", "-a", "-F", "#{window_id}").split("\n");

  effectIt("control: unescaped, tmux splits on it and runs what follows", () => {
    const { server: s } = start();
    const win = fmt(s, "base", "#{window_id}");
    s.tmux("rename-window", "-t", win, "x;", "new-window", "-d", "-n", "injected");
    expect(fmt(s, win, "#{window_name}")).toBe("x");
    expect(s.tmux("list-windows", "-a", "-F", "#{window_name}")).toContain("injected");
  });

  effectIt("window names and pane titles ending in ; read back exactly", async () => {
    const { server: s, connection } = start();
    const win = fmt(s, "base", "#{window_id}");
    const pane = fmt(s, win, "#{pane_id}");
    const windowsBefore = windowIds(s);
    for (const text of ["x;", "a;b;", "c;"]) {
      verified(await runWindowVerb(connection, { verb: "rename", window: win, name: text }));
      expect(fmt(s, win, "#{window_name}")).toBe(text);
      verified(await runPaneVerb(connection, { verb: "title", pane, title: text }));
      expect(fmt(s, pane, "#{pane_title}")).toBe(text);
    }
    expect(windowIds(s)).toEqual(windowsBefore);
  });

  effectIt("arguments after a ;-ending name stay arguments of the same command", async () => {
    const { server: s, connection } = start();
    // new-session's argv continues after -s: -n and -c must still be options.
    const dir = mkdtempSync(join(tmpdir(), "tmux-verbs-semi-"));
    try {
      const created = await runSessionVerb(connection, {
        verb: "new",
        name: "s;",
        windowName: "w;",
        cwd: dir,
      });
      verified(created);
      const id = created.result.sessionId as string;
      expect(fmt(s, id, "#{session_name}|#{window_name}")).toBe("s;|w;");
      expect(s.tmux("list-sessions", "-F", "#{session_name}").split("\n").sort()).toEqual([
        "base",
        "s;",
      ]);
      expect(windowIds(s)).toHaveLength(2);
      const pane = s.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", id, "sleep 600");
      const broken = await runPaneVerb(connection, { verb: "break", pane, name: "b;" });
      verified(broken);
      expect(fmt(s, pane, "#{window_name}")).toBe("b;");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tmux_session verbs", () => {
  effectIt(
    "new: detached, names stay literal (no format expansion, no #() execution)",
    async () => {
      const { server: s, connection } = start();
      const dir = mkdtempSync(join(tmpdir(), "tmux-verbs-"));
      try {
        const marker = join(dir, "ran");
        const name = `x#{pid}y#(touch ${marker})`;
        const result = await runSessionVerb(connection, {
          verb: "new",
          name,
          windowName: "w#{session_name}",
          cwd: dir,
        });
        verified(result);
        expect(result.tmux).toContain("-d");
        const id = result.result.sessionId as string;
        expect(id).toMatch(/^\$\d+$/);
        expect(fmt(s, id, "#{session_name}")).toBe(name);
        expect(fmt(s, id, "#{window_name}")).toBe("w#{session_name}");
        await new Promise((r) => setTimeout(r, 300));
        expect(existsSync(marker)).toBe(false);
        // Nothing attached, and the first session still shows its window.
        expect(s.tmux("list-clients")).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  effectIt("rename: exact name, including a leading dash", async () => {
    const { server: s, connection } = start();
    const result = await runSessionVerb(connection, {
      verb: "rename",
      session: "base",
      name: "-dash #{pid}",
    });
    verified(result);
    expect(s.tmux("list-sessions", "-F", "#{session_name}")).toBe("-dash #{pid}");
  });

  effectIt("kill: windows linked elsewhere survive, the rest die", async () => {
    const { server: s, connection } = start();
    s.tmux("new-session", "-d", "-s", "doomed", "-n", "own", "sleep 600");
    s.tmux("new-window", "-d", "-t", "doomed:", "-n", "shared", "sleep 600");
    const shared = s.tmux("display-message", "-p", "-t", "doomed:shared", "#{window_id}");
    const own = s.tmux("display-message", "-p", "-t", "doomed:own", "#{window_id}");
    s.tmux("link-window", "-d", "-s", shared, "-t", "base:");
    const ownPane = fmt(s, own, "#{pane_id}");
    // Control: without confirmation nothing ends, and the refusal names what would.
    await expect(runSessionVerb(connection, { verb: "kill", session: "doomed" })).rejects.toThrow(
      new RegExp(
        `kill-session \\$\\d+ would end 1 pane and the processes in it: \\${ownPane} \\("sleep"\\)`,
      ),
    );
    expect(s.tmux("list-sessions", "-F", "#{session_name}")).toContain("doomed");
    const result = await runSessionVerb(connection, {
      verb: "kill",
      session: "doomed",
      confirmDestruction: true,
    });
    verified(result);
    expect(result.removed.windows).toEqual([own]);
    expect(s.tmux("list-sessions", "-F", "#{session_name}")).toBe("base");
    expect(s.tmux("list-windows", "-a", "-F", "#{window_id}")).toContain(shared);
  });
});

describe("tmux_window verbs", () => {
  effectIt(
    "new: -d by default keeps the session on its window; select: true moves it",
    async () => {
      const { server: s, connection } = start();
      const shown = fmt(s, "base", "#{window_id}");
      const result = await runWindowVerb(connection, {
        verb: "new",
        session: "base",
        index: 5,
        name: "n#{pid}",
      });
      verified(result);
      expect(result.result.index).toBe(5);
      expect(fmt(s, "base", "#{window_id}")).toBe(shown);
      expect(fmt(s, result.result.windowId as string, "#{window_name}")).toBe("n#{pid}");

      const selected = await runWindowVerb(connection, {
        verb: "new",
        session: "base",
        select: true,
      });
      expect(selected.tmux).not.toContain("-d");
      expect(fmt(s, "base", "#{window_id}")).toBe(selected.result.windowId);
    },
  );

  effectIt("rename and kill; kill of a linked window removes it from every session", async () => {
    const { server: s, connection } = start();
    s.tmux("new-session", "-d", "-s", "other", "sleep 600");
    const win = fmt(s, "base", "#{window_id}");
    s.tmux("new-window", "-d", "-t", "base:", "sleep 600");
    s.tmux("link-window", "-d", "-s", win, "-t", "other:");
    const renamed = await runWindowVerb(connection, {
      verb: "rename",
      window: win,
      name: "agent #1",
    });
    verified(renamed);
    expect(renamed.notes.join(" ")).toContain(`also changes window ${win} as seen in session base`);
    expect(fmt(s, win, "#{window_name}")).toBe("agent #1");

    const panes = s.tmux("list-panes", "-t", win, "-F", "#{pane_id}").split("\n");
    await expect(runWindowVerb(connection, { verb: "kill", window: "agent #1" })).rejects.toThrow(
      `kill-window ${win} would end ${panes.length} pane`,
    );
    expect(s.tmux("list-windows", "-a", "-F", "#{window_id}")).toContain(win);
    const killed = await runWindowVerb(connection, {
      verb: "kill",
      window: "agent #1",
      confirmDestruction: true,
    });
    verified(killed);
    expect(killed.notes.join(" ")).toContain("every session it is linked into");
    expect(s.tmux("list-windows", "-a", "-F", "#{window_id}")).not.toContain(win);
  });

  effectIt("move: to another session keeps pane ids and pids; the source slot goes", async () => {
    const { server: s, connection } = start();
    s.tmux("new-session", "-d", "-s", "dest", "sleep 600");
    const win = s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:", "sleep 600");
    const [paneId, pid] = fmt(s, win, "#{pane_id} #{pane_pid}").split(" ");
    const result = await runWindowVerb(connection, {
      verb: "move",
      window: win,
      toSession: "dest",
      index: 7,
    });
    verified(result);
    expect(
      s.tmux("list-windows", "-a", "-F", "#{session_name}:#{window_index}:#{window_id}"),
    ).toContain(`dest:7:${win}`);
    expect(s.tmux("list-windows", "-t", "base", "-F", "#{window_id}")).not.toContain(win);
    expect(fmt(s, paneId as string, "#{window_id} #{pane_pid}")).toBe(`${win} ${pid}`);
  });

  effectIt("link then unlink; unlinking the only link is refused, never -k", async () => {
    const { server: s, connection } = start();
    s.tmux("new-session", "-d", "-s", "show", "sleep 600");
    const win = fmt(s, "base", "#{window_id}");
    const linked = await runWindowVerb(connection, {
      verb: "link",
      window: win,
      toSession: "show",
    });
    verified(linked);
    expect(s.tmux("list-windows", "-t", "show", "-F", "#{window_id}")).toContain(win);

    const unlinked = await runWindowVerb(connection, {
      verb: "unlink",
      window: win,
      session: "show",
    });
    verified(unlinked);
    expect(unlinked.tmux).not.toContain("-k");
    expect(s.tmux("list-windows", "-t", "show", "-F", "#{window_id}")).not.toContain(win);
    expect(s.tmux("list-windows", "-t", "base", "-F", "#{window_id}")).toContain(win);

    await expect(runWindowVerb(connection, { verb: "unlink", window: win })).rejects.toThrow(
      /linked only into/,
    );
  });

  effectIt("swap: two slots exchange windows", async () => {
    const { server: s, connection } = start();
    const a = fmt(s, "base:0", "#{window_id}");
    const b = s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:3", "sleep 600");
    const result = await runWindowVerb(connection, { verb: "swap", window: a, withWindow: b });
    verified(result);
    expect(fmt(s, "base:0", "#{window_id}")).toBe(b);
    expect(fmt(s, "base:3", "#{window_id}")).toBe(a);
  });

  effectIt("select-layout: a #{window_layout} string round-trips exactly", async () => {
    const { server: s, connection } = start();
    const win = fmt(s, "base", "#{window_id}");
    s.tmux("split-window", "-d", "-t", win, "-h", "sleep 600");
    s.tmux("split-window", "-d", "-t", win, "-v", "sleep 600");
    const original = fmt(s, win, "#{window_layout}");
    const preset = await runWindowVerb(connection, {
      verb: "select-layout",
      window: win,
      layout: "even-vertical",
    });
    verified(preset);
    expect(fmt(s, win, "#{window_layout}")).not.toBe(original);
    const back = await runWindowVerb(connection, {
      verb: "select-layout",
      window: win,
      layout: original,
    });
    verified(back);
    expect(fmt(s, win, "#{window_layout}")).toBe(original);
    await expect(
      runWindowVerb(connection, {
        verb: "select-layout",
        window: win,
        layout: "tiled; kill-server",
      }),
    ).rejects.toThrow(/layout must be/);
  });
});

describe("tmux_pane verbs", () => {
  effectIt("split: -d keeps the active pane; the new pane is in the window", async () => {
    const { server: s, connection } = start();
    const win = fmt(s, "base", "#{window_id}");
    const active = fmt(s, win, "#{pane_id}");
    const result = await runPaneVerb(connection, {
      verb: "split",
      pane: active,
      direction: "horizontal",
      size: "30%",
    });
    verified(result);
    expect(fmt(s, result.result.paneId as string, "#{window_id}")).toBe(win);
    expect(fmt(s, win, "#{pane_id}")).toBe(active);
  });

  effectIt("kill: the last pane takes its window with it", async () => {
    const { server: s, connection } = start();
    const win = s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:", "sleep 600");
    const pane = fmt(s, win, "#{pane_id}");
    const refused = runPaneVerb(connection, { verb: "kill", pane });
    await expect(refused).rejects.toThrow(
      `kill-pane ${pane} would end 1 pane and the processes in it: ${pane} ("sleep"). This cannot be undone.`,
    );
    await expect(refused).rejects.toMatchObject({ code: "E_CONFIRM_REQUIRED" });
    expect(fmt(s, pane, "#{pane_id}")).toBe(pane);
    const result = await runPaneVerb(connection, { verb: "kill", pane, confirmDestruction: true });
    verified(result);
    expect(result.removed).toEqual({ sessions: [], windows: [win], panes: [pane] });
  });

  effectIt(
    "join: the pane keeps id and pid, the emptied window is removed, target focus stays",
    async () => {
      const { server: s, connection } = start();
      const target = fmt(s, "base", "#{window_id}");
      const targetActive = fmt(s, target, "#{pane_id}");
      const source = s.tmux(
        "new-window",
        "-d",
        "-P",
        "-F",
        "#{window_id}",
        "-t",
        "base:",
        "sleep 600",
      );
      const [pane, pid] = fmt(s, source, "#{pane_id} #{pane_pid}").split(" ");
      const result = await runPaneVerb(connection, { verb: "join", pane, toWindow: target });
      verified(result);
      expect(result.removed.windows).toEqual([source]);
      expect(fmt(s, pane as string, "#{window_id} #{pane_pid}")).toBe(`${target} ${pid}`);
      expect(fmt(s, target, "#{pane_id}")).toBe(targetActive);
      expect(s.tmux("list-windows", "-a", "-F", "#{window_id}")).not.toContain(source);
    },
  );

  effectIt("break: the pane moves to a new window with its pid", async () => {
    const { server: s, connection } = start();
    const win = fmt(s, "base", "#{window_id}");
    const pane = s.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", win, "sleep 600");
    const pid = fmt(s, pane, "#{pane_pid}");
    const result = await runPaneVerb(connection, { verb: "break", pane, name: "solo #1" });
    verified(result);
    const created = result.result.windowId as string;
    expect(created).not.toBe(win);
    expect(fmt(s, pane, "#{window_id} #{pane_pid} #{window_name}")).toBe(
      `${created} ${pid} solo #1`,
    );
    expect(fmt(s, "base", "#{window_id}")).toBe(win);
  });

  effectIt("swap: two panes exchange places across windows, pids kept", async () => {
    const { server: s, connection } = start();
    const a = fmt(s, "base", "#{pane_id}");
    const w2 = s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:", "sleep 600");
    const b = fmt(s, w2, "#{pane_id}");
    const [aWin, bWin] = [fmt(s, a, "#{window_id}"), fmt(s, b, "#{window_id}")];
    const result = await runPaneVerb(connection, { verb: "swap", pane: a, withPane: b });
    verified(result);
    expect(fmt(s, a, "#{window_id}")).toBe(bWin);
    expect(fmt(s, b, "#{window_id}")).toBe(aWin);
  });

  effectIt("resize: width reads back; an impossible size is a reported mismatch", async () => {
    const { server: s, connection } = start();
    const win = fmt(s, "base", "#{window_id}");
    const left = fmt(s, win, "#{pane_id}");
    s.tmux("split-window", "-d", "-h", "-t", left, "sleep 600");
    const result = await runPaneVerb(connection, { verb: "resize", pane: left, width: 50 });
    verified(result);
    expect(fmt(s, left, "#{pane_width}")).toBe("50");
    const impossible = await runPaneVerb(connection, { verb: "resize", pane: left, height: 400 });
    expect(impossible.status).toBe("mismatch");
  });

  effectIt("title: literal, and setting it does not select the pane", async () => {
    const { server: s, connection } = start();
    const win = fmt(s, "base", "#{window_id}");
    const active = fmt(s, win, "#{pane_id}");
    const other = s.tmux("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", win, "sleep 600");
    const result = await runPaneVerb(connection, {
      verb: "title",
      pane: other,
      title: "agent #{pid}",
    });
    verified(result);
    expect(fmt(s, other, "#{pane_title}")).toBe("agent #{pid}");
    expect(fmt(s, win, "#{pane_id}")).toBe(active);
  });
});

describe("verbs that would destroy a session with a client attached", () => {
  effectIt("move-window: refused unless confirmed; unattached, allowed and reported", async () => {
    const { server: s, connection } = start();
    s.tmux("new-session", "-d", "-s", "solo", "sleep 600");
    const win = fmt(s, "solo:0", "#{window_id}");
    const client = await attachControlClient(s, "solo");
    try {
      await expect(
        runWindowVerb(connection, { verb: "move", window: win, toSession: "base" }),
      ).rejects.toThrow(
        /move-window \$\d+:@\d+ would leave a session with no window, so tmux destroys it and detaches or switches the attached clients: \$\d+ \("solo"; attached: .+\)/,
      );
      // Control: refused means untouched.
      expect(fmt(s, "solo:0", "#{window_id}")).toBe(win);
      const moved = await runWindowVerb(connection, {
        verb: "move",
        window: win,
        toSession: "base",
        confirmDestruction: true,
      });
      verified(moved);
      expect(moved.result.sessionsRemoved).toMatch(/^\$\d+$/);
      expect(s.tmux("list-sessions", "-F", "#{session_name}")).toBe("base");
    } finally {
      client.close();
    }

    // Nothing attached: no confirmation needed, and the removal is reported.
    s.tmux("new-session", "-d", "-s", "quiet", "sleep 600");
    const quiet = fmt(s, "quiet", "#{session_id}");
    const result = await runWindowVerb(connection, {
      verb: "move",
      window: fmt(s, "quiet:0", "#{window_id}"),
      toSession: "base",
    });
    verified(result);
    expect(result.removed.sessions).toEqual([quiet]);
    expect(result.notes.join(" ")).toContain(
      `(${quiet}) loses its last window and is destroyed (sessionRemoved)`,
    );
  });

  effectIt("join-pane: refused unless confirmed; then the session is gone", async () => {
    const { server: s, connection } = start();
    const target = fmt(s, "base", "#{window_id}");
    s.tmux("new-session", "-d", "-s", "solo", "sleep 600");
    const pane = fmt(s, "solo:0", "#{pane_id}");
    const client = await attachControlClient(s, "solo");
    try {
      await expect(
        runPaneVerb(connection, { verb: "join", pane, toWindow: target }),
      ).rejects.toMatchObject({
        code: "E_CONFIRM_REQUIRED",
        message: expect.stringContaining('("solo"; attached:'),
      });
      expect(fmt(s, pane, "#{session_name}")).toBe("solo");
      const joined = await runPaneVerb(connection, {
        verb: "join",
        pane,
        toWindow: target,
        confirmDestruction: true,
      });
      verified(joined);
      expect(joined.checks.map((c) => c.check).join(" ")).toContain("(sessionRemoved)");
      expect(fmt(s, pane, "#{window_id}")).toBe(target);
      expect(s.tmux("list-sessions", "-F", "#{session_name}")).toBe("base");
    } finally {
      client.close();
    }
  });
});

describe("target resolution", () => {
  effectIt("exact names resolve; an ambiguous name is refused with the ids", async () => {
    const { server: s, connection } = start();
    s.tmux("new-window", "-d", "-t", "base:", "-n", "twin", "sleep 600");
    s.tmux("new-window", "-d", "-t", "base:", "-n", "twin", "sleep 600");
    await expect(
      runWindowVerb(connection, { verb: "rename", window: "twin", name: "x" }),
    ).rejects.toThrow(/2 tmux windows have the name "twin" \(@\d+, @\d+\)/);
    await expect(
      runWindowVerb(connection, { verb: "rename", window: "base:0", name: "x" }),
    ).rejects.toThrow(/No tmux window has id or exact name/);
    await expect(runPaneVerb(connection, { verb: "kill", pane: "%999" })).rejects.toThrow(
      /No tmux pane %999/,
    );
  });
});

describe("sessions in one group share every window", () => {
  // tmux refuses `move-window` between two sessions of a group ("sessions are
  // grouped"). The fleet runs every agent in such a pair (gmac-fleet and
  // fleet-agent), so this is the common case, not an edge.
  effectIt("control: tmux refuses a move between two grouped sessions", () => {
    const { server: s } = start();
    s.tmux("new-window", "-d", "-t", "base:", "sleep 600");
    s.tmux("new-session", "-d", "-t", "base", "-s", "base-agent");
    const result = s.tryTmux("move-window", "-d", "-s", "base:1", "-t", "base-agent:9");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/sessions are grouped/);
  });

  effectIt("move to another session of the group lands at the index in both", async () => {
    const { server: s, connection } = start();
    s.tmux("new-window", "-d", "-t", "base:", "sleep 600");
    s.tmux("new-session", "-d", "-t", "base", "-s", "base-agent");
    const win = fmt(s, "base:1", "#{window_id}");
    const pane = fmt(s, "base:1", "#{pane_id}");
    const result = await runWindowVerb(connection, {
      verb: "move",
      window: win,
      session: "base",
      toSession: "base-agent",
      index: 9,
    });
    verified(result);
    expect(fmt(s, "base:9", "#{window_id}|#{pane_id}")).toBe(`${win}|${pane}`);
    expect(fmt(s, "base-agent:9", "#{window_id}")).toBe(win);
    expect(result.notes.join(" ")).toMatch(/share every window, so the window moved within/);
  });

  effectIt("link into another session of the group is refused: it is already there", async () => {
    const { server: s, connection } = start();
    s.tmux("new-session", "-d", "-t", "base", "-s", "base-agent");
    const win = fmt(s, "base:0", "#{window_id}");
    await expect(
      runWindowVerb(connection, { verb: "link", window: win, toSession: "base-agent" }),
    ).rejects.toThrow(/is already shown in \$\d+: it is in session group "base"/);
  });

  effectIt("a session outside the group still moves the old way", async () => {
    const { server: s, connection } = start();
    s.tmux("new-window", "-d", "-t", "base:", "sleep 600");
    s.tmux("new-session", "-d", "-t", "base", "-s", "base-agent");
    s.tmux("new-session", "-d", "-s", "other", "sleep 600");
    const win = fmt(s, "base:1", "#{window_id}");
    verified(
      await runWindowVerb(connection, {
        verb: "move",
        window: win,
        session: "base",
        toSession: "other",
      }),
    );
    // It leaves every session of the group, not just the one named.
    for (const session of ["base", "base-agent"])
      expect(s.tmux("list-windows", "-t", session, "-F", "#{window_id}")).not.toContain(win);
    expect(s.tmux("list-windows", "-t", "other", "-F", "#{window_id}")).toContain(win);
  });

  effectIt("moving a group's last window out counts every session it destroys", async () => {
    const { server: s, connection } = start();
    s.tmux("new-session", "-d", "-t", "base", "-s", "base-agent");
    s.tmux("new-session", "-d", "-s", "other", "sleep 600");
    const ids = s.tmux("list-sessions", "-F", "#{session_name}=#{session_id}");
    const client = await attachControlClient(s, "base-agent");
    try {
      // The attached client is on base-agent, not the named source session.
      await expect(
        runWindowVerb(connection, {
          verb: "move",
          window: fmt(s, "base:0", "#{window_id}"),
          session: "base",
          toSession: "other",
        }),
      ).rejects.toThrow(/base-agent/);
      expect(s.tmux("list-sessions", "-F", "#{session_name}=#{session_id}")).toBe(ids);
    } finally {
      client.close();
    }
  });
});
