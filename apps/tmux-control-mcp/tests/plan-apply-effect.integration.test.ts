/**
 * The tmux-effect tier for plan_tmux_change and apply_tmux_layout (M4, M5):
 * the BUILT bin plans and applies a gather on a private throwaway tmux server
 * (`-L`, killed afterwards), and the effect is read back straight from tmux.
 * Plans go to a temp MCP_PLAN_DIR, never the user's.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startTestServer, type TestServer, tmuxAvailable } from "@george43g/tmux-control/testing";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { callMcpTool } from "../src/dispatcher.js";

// These tests spawn real processes (tmux servers, built bins, a fake daemon).
// Under a loaded machine or a slow CI runner they take 6-9 s, past vitest's
// 5 s default, and fail as timeouts rather than as wrong behaviour.
vi.setConfig({ testTimeout: 30_000 });

const BIN = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist", "cli.js");
const effectIt = tmuxAvailable ? it : it.skip;
let planDir = "";
let priorPlanDir: string | undefined;
let server: TestServer | undefined;

beforeAll(() => {
  planDir = mkdtempSync(join(tmpdir(), "tmux-control-plans-test-"));
  priorPlanDir = process.env.MCP_PLAN_DIR;
  process.env.MCP_PLAN_DIR = planDir;
});
afterAll(() => {
  if (priorPlanDir === undefined) delete process.env.MCP_PLAN_DIR;
  else process.env.MCP_PLAN_DIR = priorPlanDir;
  rmSync(planDir, { recursive: true, force: true });
});
afterEach(() => {
  server?.kill();
  server = undefined;
});

const fmt = (s: TestServer, target: string, format: string) =>
  s.tmux("display-message", "-p", "-t", target, format);

function bin(...args: string[]) {
  expect(existsSync(BIN), "Build the bin before the tmux-effect tier runs").toBe(true);
  return spawnSync(process.execPath, [BIN, "--json", ...args], {
    encoding: "utf8",
    timeout: 20_000,
    env: { ...process.env, MCP_PLAN_DIR: planDir },
  });
}

/** base:0 is the target; "one" has a single pane, "two" has two. */
function scene() {
  const s = startTestServer("tmux-plan-bin");
  server = s;
  const target = fmt(s, "base:0", "#{window_id}");
  const one = s.tmux(
    "new-window",
    "-d",
    "-P",
    "-F",
    "#{window_id}",
    "-t",
    "base:",
    "-n",
    "one",
    "sleep 600",
  );
  const two = s.tmux(
    "new-window",
    "-d",
    "-P",
    "-F",
    "#{window_id}",
    "-t",
    "base:",
    "-n",
    "two",
    "sleep 600",
  );
  s.tmux("split-window", "-d", "-t", two, "sleep 600");
  return { s, target, one, two };
}

const lastPane = (s: TestServer, window: string) =>
  s.tmux("list-panes", "-t", window, "-F", "#{pane_id}").split("\n").at(-1) as string;

effectIt("built plan then apply gathers last panes with their pids", () => {
  const { s, target, one, two } = scene();
  const moved = [lastPane(s, one), lastPane(s, two)];
  const pids = moved.map((pane) => fmt(s, pane, "#{pane_pid}"));

  const planned = bin("plan", "--target", target, "--windows", one, two, "--socket-name", s.socket);
  expect(planned.status, planned.stderr + planned.stdout).toBe(0);
  const plan = JSON.parse(planned.stdout) as {
    planId: string;
    riskClass: string;
    effects: { kind: string; windowId?: string }[];
  };
  expect(plan.riskClass).toBe("live-layout");
  expect(plan.effects.filter((e) => e.kind === "windowRemoved").map((e) => e.windowId)).toEqual([
    one,
  ]);
  // The plan file is owner-only.
  const file = join(planDir, `${plan.planId}.json`);
  expect(statSync(file).mode & 0o777).toBe(0o600);

  const applied = bin("apply", "--plan", plan.planId);
  expect(applied.status, applied.stderr + applied.stdout).toBe(0);
  expect((JSON.parse(applied.stdout) as { status: string }).status).toBe("success");
  moved.forEach((pane, i) => {
    expect(fmt(s, pane, "#{window_id} #{pane_pid}")).toBe(`${target} ${pids[i]}`);
  });
  expect(s.tmux("list-windows", "-a", "-F", "#{window_id}")).not.toContain(one);
  expect(existsSync(file), "a plan is single-use").toBe(false);
});

effectIt("built apply refuses a plan made stale by a human split; a fresh plan applies", () => {
  const { s, target, two } = scene();
  const planned = bin("plan", "--target", target, "--windows", two, "--socket-name", s.socket);
  const { planId } = JSON.parse(planned.stdout) as { planId: string };

  s.tmux("split-window", "-t", lastPane(s, two), "sleep 600");
  const layout = s.tmux("list-panes", "-a", "-F", "#{pane_id} #{window_id}");
  const refused = bin("apply", "--plan", planId);
  expect(refused.status).toBe(1);
  expect(refused.stdout + refused.stderr).toMatch(/Plan is stale/);
  expect(s.tmux("list-panes", "-a", "-F", "#{pane_id} #{window_id}")).toBe(layout);

  const fresh = JSON.parse(
    bin("plan", "--target", target, "--windows", two, "--socket-name", s.socket).stdout,
  ) as { planId: string };
  const newest = lastPane(s, two);
  const applied = bin("apply", "--plan", fresh.planId);
  expect(applied.status, applied.stderr + applied.stdout).toBe(0);
  expect(fmt(s, newest, "#{window_id}")).toBe(target);
});

effectIt(
  "MCP plan with a selector marks its text untrusted and declares windowRemoved",
  async () => {
    const { s, target, one } = scene();
    const result = await callMcpTool("plan_tmux_change", {
      operation: "gather",
      target,
      selector: {
        kind: "where",
        scope: { kind: "scope", scope: "windows" },
        predicate: { kind: "cmp", field: "name", op: "eq", value: "one" },
      },
      socketName: s.socket,
    });
    expect(result.isError).toBeUndefined();
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toMatch(/^<untrusted>\n/);
    const plan = result.structuredContent as { selectionKeys: string[]; notes: string[] };
    expect(plan.selectionKeys).toEqual([one]);
    expect(plan.notes.join(" ")).toContain(`Window ${one} loses its only pane`);
  },
);

it("apply refuses a planId that is not one (no path is read)", async () => {
  const before = readdirSync(planDir);
  for (const planId of ["../../etc/passwd", "00000000-0000-0000-0000-000000000000"]) {
    const result = await callMcpTool("apply_tmux_layout", { planId });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toMatch(/Unknown (or expired )?planId/);
  }
  expect(readdirSync(planDir)).toEqual(before);
});
