import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

/**
 * A private, throwaway tmux server for effect tests. Every command carries
 * `-L <unique socket>`, so a test can never reach the user's own server, and
 * `kill()` removes it. The first command starts the server with `-f /dev/null`
 * so the user's tmux.conf cannot change what a test measures.
 */
export interface TestServer {
  socket: string;
  /** Run `tmux -L <socket> …args`; throws on a nonzero exit. Returns stdout, trimmed. */
  tmux: (...args: string[]) => string;
  /** Like `tmux`, but returns the exit status and stderr instead of throwing. */
  tryTmux: (...args: string[]) => { status: number | null; stdout: string; stderr: string };
  kill: () => void;
}

export const tmuxAvailable = spawnSync("tmux", ["-V"], { encoding: "utf8" }).status === 0;

let counter = 0;

export function startTestServer(prefix: string, firstSession = "base"): TestServer {
  counter += 1;
  const socket = `${prefix}-${process.pid}-${Date.now()}-${counter}`;
  const tryTmux = (...args: string[]) => {
    const result = spawnSync("tmux", ["-L", socket, ...args], {
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, TMUX: "" },
    });
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  const tmux = (...args: string[]) => {
    const result = tryTmux(...args);
    if (result.status !== 0) throw new Error(`tmux ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  tmux(
    "-f",
    "/dev/null",
    "new-session",
    "-d",
    "-s",
    firstSession,
    "-x",
    "200",
    "-y",
    "50",
    "sleep 600",
  );
  // kill-server leaves the socket file behind (measured, tmux 3.7b); remove it too.
  const socketPath = tmux("display-message", "-p", "#{socket_path}");
  return {
    socket,
    tmux,
    tryTmux,
    kill: () => {
      tryTmux("kill-server");
      if (socketPath.endsWith(`/${socket}`)) rmSync(socketPath, { force: true });
    },
  };
}
