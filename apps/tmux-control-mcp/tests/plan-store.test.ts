/**
 * The plan directory must be private (Codex P3 on #228): a real directory,
 * owned by this uid, mode 700. Another account on a shared tmpdir could
 * otherwise pre-create it, or a symlink by its name, and read or plant plans.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { GatherPlan } from "@george43g/tmux-control";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPrivateDir, defaultPlanDir, loadPlan, savePlan } from "../src/plan-store.js";

const posix = process.getuid !== undefined;
const plan = { operation: "gather", effects: [], notes: [] } as unknown as GatherPlan;
let root = "";
let prior: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tmux-control-plan-store-"));
  prior = process.env.MCP_PLAN_DIR;
});
afterEach(() => {
  if (prior === undefined) delete process.env.MCP_PLAN_DIR;
  else process.env.MCP_PLAN_DIR = prior;
  rmSync(root, { recursive: true, force: true });
});

describe("plan store directory", () => {
  it("is namespaced per user, so a shared tmpdir cannot lock other accounts out", () => {
    const u = userInfo();
    const id = u.uid >= 0 ? String(u.uid) : u.username;
    expect(defaultPlanDir()).toMatch(new RegExp(`tmux-control-plans-${id}$`));
  });
});

describe("plan directory safety", () => {
  it("control: a 700 directory this process created is accepted, and a plan round-trips", () => {
    const dir = join(root, "plans");
    process.env.MCP_PLAN_DIR = dir;
    const stored = savePlan(plan, "sock");
    expect(() => assertPrivateDir(dir)).not.toThrow();
    expect(loadPlan(stored.planId).socketName).toBe("sock");
  });

  it.skipIf(!posix)(
    "a directory others can read (755) is refused, naming the path and the fix",
    () => {
      const dir = join(root, "plans");
      mkdirSync(dir, { mode: 0o700 });
      chmodSync(dir, 0o755);
      process.env.MCP_PLAN_DIR = dir;
      expect(() => savePlan(plan, undefined)).toThrow(
        new RegExp(`Plan directory ${dir.replaceAll("/", "\\/")} has mode 755; it must be 700`),
      );
      expect(() => loadPlan("00000000-0000-0000-0000-000000000000")).toThrow(/has mode 755/);
    },
  );

  it("a symlink in the directory's place is refused, even to a private directory", () => {
    const real = join(root, "real");
    mkdirSync(real, { mode: 0o700 });
    const link = join(root, "plans");
    symlinkSync(real, link, "dir");
    process.env.MCP_PLAN_DIR = link;
    expect(() => savePlan(plan, undefined)).toThrow(
      /Plan directory .*plans is a symlink, refusing to use it\. Remove it/,
    );
  });
});
