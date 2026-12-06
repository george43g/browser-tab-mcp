import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { envNum, envStr } from "@george43g/robustness";
import type { GatherPlan } from "@george43g/tmux-control";

/**
 * Where a previewed plan waits for apply. browser-tab keeps plans in its
 * daemon; tmux-control has no daemon (plan §4), and `tmux-control plan` and
 * `tmux-control apply` are separate processes, so a plan is a small file,
 * owner-only, that expires. The plan carries its own staleness token, so an
 * old file can never apply against changed tmux — the TTL only keeps the
 * directory small.
 */
const PLAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface StoredPlan {
  planId: string;
  /** The `-L` socket the plan was made against; apply uses the same one. */
  socketName?: string;
  createdAt: number;
  expiresAt: number;
  plan: GatherPlan;
}

/**
 * Per user (Codex P2 on #228): on a host whose tmpdir() is shared, such as
 * Linux /tmp, one fixed name would be created 0700 by the first account and
 * unreadable to every other. macOS's $TMPDIR is already per user; the suffix
 * costs nothing there.
 */
export function defaultPlanDir(): string {
  let who: string;
  try {
    const u = userInfo();
    who = u.uid >= 0 ? String(u.uid) : u.username;
  } catch {
    who = String(process.getuid?.() ?? "user");
  }
  return join(tmpdir(), `tmux-control-plans-${who.replace(/[^A-Za-z0-9._-]/g, "_")}`);
}

function planDir(): string {
  return envStr("MCP_PLAN_DIR", defaultPlanDir());
}

function ttlMs(): number {
  return envNum("MCP_PLAN_TTL_MS", 10 * 60_000);
}

function prune(dir: string, now: number): void {
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      if (now - statSync(join(dir, name)).mtimeMs > ttlMs())
        rmSync(join(dir, name), { force: true });
    } catch {
      // Another process pruned it first.
    }
  }
}

export function savePlan(plan: GatherPlan, socketName: string | undefined): StoredPlan {
  const dir = planDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  prune(dir, now);
  const stored: StoredPlan = {
    planId: randomUUID(),
    ...(socketName === undefined ? {} : { socketName }),
    createdAt: now,
    expiresAt: now + ttlMs(),
    plan,
  };
  writeFileSync(join(dir, `${stored.planId}.json`), JSON.stringify(stored), {
    mode: 0o600,
    flag: "wx",
  });
  return stored;
}

export function loadPlan(planId: string): StoredPlan {
  if (!PLAN_ID.test(planId)) {
    throw new Error(
      `Unknown planId ${JSON.stringify(planId)}; run plan_tmux_change for a fresh one.`,
    );
  }
  let stored: StoredPlan;
  try {
    stored = JSON.parse(readFileSync(join(planDir(), `${planId}.json`), "utf8")) as StoredPlan;
  } catch {
    throw new Error(`Unknown or expired planId ${planId}; run plan_tmux_change for a fresh one.`);
  }
  if (Date.now() > stored.expiresAt) {
    discardPlan(planId);
    throw new Error(`planId ${planId} expired; run plan_tmux_change for a fresh one.`);
  }
  return stored;
}

/** A plan is single-use: once apply has run it, its token no longer matches anyway. */
export function discardPlan(planId: string): void {
  if (PLAN_ID.test(planId)) rmSync(join(planDir(), `${planId}.json`), { force: true });
}
