import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";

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
/** The private socket directory, while any test server of this process is up. */
let socketDir: string | undefined;
const live = new Set<string>();

/**
 * Cut this test process, and everything it starts, off from the user's tmux:
 * no inherited `TMUX` or `TMUX_PANE`, and a private socket directory. The code
 * under test and any bin it spawns inherit it, so a call that forgets `-L` finds
 * no server at all instead of the user's. Under /tmp because a socket path has
 * a limit of about 104 bytes, and macOS's $TMPDIR uses half of it.
 */
function isolateTmux(): void {
  if (socketDir !== undefined) return;
  delete process.env.TMUX;
  delete process.env.TMUX_PANE;
  socketDir = mkdtempSync("/tmp/tmux-test-");
  process.env.TMUX_TMPDIR = socketDir;
}

/** Remove the socket directory with the last server; the next one makes its own. */
function release(socket: string): void {
  live.delete(socket);
  if (live.size > 0 || socketDir === undefined) return;
  rmSync(socketDir, { recursive: true, force: true });
  socketDir = undefined;
}

/**
 * Kill the private server on `socket` and remove its socket file, which
 * kill-server leaves behind (measured, tmux 3.7b). Only a path tmux itself
 * reports for this socket name is removed, and never the default socket, so
 * nothing else in the socket directory can be touched.
 */
export function killPrivateServer(socket: string): void {
  if (socket.length === 0 || socket === "default" || socket.includes("/")) {
    throw new Error(
      `Refusing to kill tmux socket ${JSON.stringify(socket)}: not a private test socket.`,
    );
  }
  const run = (...args: string[]) =>
    spawnSync("tmux", ["-L", socket, ...args], {
      encoding: "utf8",
      timeout: 10_000,
    });
  const path = run("display-message", "-p", "#{socket_path}").stdout?.trim() ?? "";
  run("kill-server");
  if (path.endsWith(`/${socket}`)) rmSync(path, { force: true });
}

export function startTestServer(prefix: string, firstSession = "base"): TestServer {
  isolateTmux();
  counter += 1;
  const socket = `${prefix}-${process.pid}-${Date.now()}-${counter}`;
  live.add(socket);
  const tryTmux = (...args: string[]) => {
    const result = spawnSync("tmux", ["-L", socket, ...args], {
      encoding: "utf8",
      timeout: 10_000,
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
  // `default-shell` is still the user's, and it would load their startup files
  // in every pane a test splits.
  tmux("set-option", "-g", "default-command", "/bin/sh");
  return {
    socket,
    tmux,
    tryTmux,
    kill: () => {
      killPrivateServer(socket);
      release(socket);
    },
  };
}

/**
 * Attach a headless control-mode client (`tmux -C attach`) to `session` on a
 * private server, kept alive by an open stdin pipe. Resolves once tmux lists
 * it. `close()` ends it.
 */
export async function attachControlClient(
  server: TestServer,
  session: string,
): Promise<{ close: () => void }> {
  const before = server.tmux("list-clients", "-F", "#{client_pid}");
  const child = spawn("tmux", ["-L", server.socket, "-C", "attach", "-t", session], {
    stdio: ["pipe", "ignore", "ignore"],
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.tmux("list-clients", "-F", "#{client_pid}") !== before) {
      return { close: () => void child.kill() };
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill();
  throw new Error(`A control client did not attach to ${session}`);
}
