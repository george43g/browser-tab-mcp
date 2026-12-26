/**
 * Which app is on the other end of a loopback socket.
 *
 * ChatGPT's built-in browser says it is Google Chrome in every field an
 * extension can read (measured 2026-12-14), so on Auto its connector claims
 * "chrome", and since the newest session per browser wins, it evicts the real
 * Chrome. The operating system does know: the socket belongs to a process
 * inside ChatGPT.app.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BrowserId } from "@george43g/shared-types";

const run = promisify(execFile);
/** Full paths: the daemon runs under launchd, whose PATH is short. */
const LSOF = "/usr/sbin/lsof";
const PS = "/bin/ps";
const TIMEOUT_MS = 2_000;

/** The executable path of the process that owns local TCP port `port`. */
export async function peerExecutable(port: number): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined;
  try {
    const { stdout } = await run(
      LSOF,
      ["-nP", "-a", `-iTCP:${port}`, "-sTCP:ESTABLISHED", "-Fpn"],
      { timeout: TIMEOUT_MS },
    );
    const pid = ownerPid(stdout, port);
    if (pid === undefined) return undefined;
    const ps = await run(PS, ["-o", "comm=", "-p", String(pid)], { timeout: TIMEOUT_MS });
    return ps.stdout.trim() || undefined;
  } catch {
    // Unknown is a fine answer: the extension's own claim then stands.
    return undefined;
  }
}

/** The pid whose LOCAL end is `port`. Our own end lists the same port second. */
export function ownerPid(lsofFields: string, port: number): number | undefined {
  let pid: number | undefined;
  for (const line of lsofFields.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && line.split("->")[0]?.endsWith(`:${port}`)) return pid;
  }
  return undefined;
}

/** Correct a "chrome" claim made from inside ChatGPT.app; trust any other. */
export function browserFor(claimed: BrowserId, executable: string | undefined): BrowserId {
  return claimed === "chrome" && executable?.includes("/ChatGPT.app/") ? "chatgpt" : claimed;
}
