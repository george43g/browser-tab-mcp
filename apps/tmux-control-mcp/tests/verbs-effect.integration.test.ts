/**
 * The tmux-effect tier for tmux_session, tmux_window and tmux_pane: the BUILT
 * bin acts on a private throwaway tmux server (`-L`, killed afterwards), and
 * each effect is read back straight from tmux, not through the tool. Every verb
 * also has a library-level effect test in
 * packages/tmux-control/src/verbs.integration.test.ts.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startTestServer, type TestServer, tmuxAvailable } from "@george43g/tmux-control/testing";
import { afterEach, expect, it, vi } from "vitest";
import { callMcpTool } from "../src/dispatcher.js";

// These tests spawn real processes (tmux servers, built bins, a fake daemon).
// Under a loaded machine or a slow CI runner they take 6-9 s, past vitest's
// 5 s default, and fail as timeouts rather than as wrong behaviour.
vi.setConfig({ testTimeout: 30_000 });

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist", "cli.js");
const effectIt = tmuxAvailable ? it : it.skip;
let server: TestServer | undefined;
afterEach(() => {
  server?.kill();
  server = undefined;
});
const start = () => {
  server = startTestServer("tmux-verbs-bin");
  return server;
};

function bin(s: TestServer, ...args: string[]) {
  expect(existsSync(BIN), "Build the bin before the tmux-effect tier runs").toBe(true);
  const result = spawnSync(process.execPath, [BIN, "--json", ...args, "--socket-name", s.socket], {
    encoding: "utf8",
    timeout: 20_000,
  });
  return { status: result.status, stderr: result.stderr, stdout: result.stdout };
}

function ok(s: TestServer, ...args: string[]) {
  const result = bin(s, ...args);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  const data = JSON.parse(result.stdout) as {
    status: string;
    result: Record<string, unknown>;
    removed: { windows: string[] };
  };
  expect(data.status).toBe("verified");
  return data;
}

const fmt = (s: TestServer, target: string, format: string) =>
  s.tmux("display-message", "-p", "-t", target, format);

effectIt("built session new creates a detached session with a literal name", () => {
  const s = start();
  const data = ok(s, "session", "new", "--name", "demo #{pid}");
  const id = data.result.sessionId as string;
  expect(fmt(s, id, "#{session_name}")).toBe("demo #{pid}");
  expect(s.tmux("list-clients")).toBe("");
});

effectIt("built window move keeps the pane and its pid", () => {
  const s = start();
  s.tmux("new-session", "-d", "-s", "dest", "sleep 600");
  const win = s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:", "sleep 600");
  const [pane, pid] = fmt(s, win, "#{pane_id} #{pane_pid}").split(" ");
  ok(s, "window", "move", "--window", win, "--to-session", "dest", "--index", "4");
  expect(fmt(s, "dest:4", "#{window_id}")).toBe(win);
  expect(fmt(s, pane as string, "#{window_id} #{pane_pid}")).toBe(`${win} ${pid}`);
});

effectIt("built pane join reports the emptied window as removed", () => {
  const s = start();
  const target = fmt(s, "base", "#{window_id}");
  const source = s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:", "sleep 600");
  const pane = fmt(s, source, "#{pane_id}");
  const data = ok(
    s,
    "pane",
    "join",
    "--pane",
    pane,
    "--to-window",
    target,
    "--direction",
    "horizontal",
  );
  expect(data.removed.windows).toEqual([source]);
  expect(fmt(s, pane, "#{window_id}")).toBe(target);
});

effectIt("built kill is refused without --confirm-destruction, naming what would end", () => {
  const s = start();
  const win = s.tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t", "base:", "sleep 600");
  const pane = fmt(s, win, "#{pane_id}");
  for (const [object, flag, target] of [
    ["pane", "--pane", pane],
    ["window", "--window", win],
  ] as const) {
    const refused = bin(s, object, "kill", flag, target);
    expect(refused.status).toBe(1);
    // --json prints the tool result; its text is the refusal.
    const text = (JSON.parse(refused.stdout) as { content: { text: string }[] }).content[0]?.text;
    expect(text).toContain(`would end 1 pane and the processes in it: ${pane} ("sleep")`);
    // Control: the refusal touched nothing.
    expect(fmt(s, pane, "#{pane_id} #{window_id}")).toBe(`${pane} ${win}`);
  }
  const killed = ok(s, "pane", "kill", "--pane", pane, "--confirm-destruction");
  expect(killed.removed.windows).toEqual([win]);
  expect(s.tmux("list-panes", "-a", "-F", "#{pane_id}")).not.toContain(pane);
});

effectIt("MCP session kill needs confirmDestruction: true", async () => {
  const s = start();
  s.tmux("new-session", "-d", "-s", "doomed", "sleep 600");
  const refused = await callMcpTool("tmux_session", {
    verb: "kill",
    session: "doomed",
    socketName: s.socket,
  });
  expect(refused.isError).toBe(true);
  const text = refused.content[0]?.type === "text" ? refused.content[0].text : "";
  expect(text).toMatch(/kill-session \$\d+ would end 1 pane .*confirmDestruction: true/s);
  // The refusal quotes each pane's current command, which another program
  // controls, so the error text is marked untrusted like a success is.
  expect(text).toMatch(/^<untrusted>\n/);
  expect(s.tmux("list-sessions", "-F", "#{session_name}")).toContain("doomed");
  const killed = await callMcpTool("tmux_session", {
    verb: "kill",
    session: "doomed",
    confirmDestruction: true,
    socketName: s.socket,
  });
  expect(killed.isError).toBeUndefined();
  expect(s.tmux("list-sessions", "-F", "#{session_name}")).not.toContain("doomed");
});

effectIt("built CLI rejects a verb outside the enum before touching tmux", () => {
  const s = start();
  const result = bin(s, "pane", "send");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(
    /Allowed choices are split, kill, join, break, swap, resize, title/,
  );
});

effectIt("MCP: a read-back that disagrees is an error naming the check", async () => {
  const s = start();
  const pane = fmt(s, "base", "#{pane_id}");
  s.tmux("split-window", "-d", "-t", pane, "sleep 600");
  const result = await callMcpTool("tmux_pane", {
    verb: "resize",
    pane,
    height: 400,
    socketName: s.socket,
  });
  expect(result.isError).toBe(true);
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  expect(text).toMatch(/read-back disagrees \(height: expected 400/);
  expect(text).toMatch(/^<untrusted>\n/);
});

effectIt("MCP: verb text is marked untrusted; structured names stay exact", async () => {
  const s = start();
  const win = fmt(s, "base", "#{window_id}");
  const result = await callMcpTool("tmux_window", {
    verb: "rename",
    window: win,
    name: "Agent| One",
    socketName: s.socket,
  });
  expect(result.isError).toBeUndefined();
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  expect(text).toMatch(/^<untrusted>\n/);
  expect((result.structuredContent as { result: { name: string } }).result.name).toBe("Agent| One");
});
