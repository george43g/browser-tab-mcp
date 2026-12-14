/**
 * A new-protocol client through the dev proxy. The child restarts when its
 * source changes. The next call has to work without a replayed handshake:
 * each new-protocol request carries its own version details.
 */

import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";

const appRoot = path.resolve(import.meta.dirname, "..");
const fixtureDir = path.join(appRoot, ".proxy-fixture");
const fixture = path.join(fixtureDir, "server.ts");

const FIXTURE = `import { z } from "zod";
import { buildDispatcher, createMcpServer, makeRegistry, startStdio } from "@george43g/mcp-kit";

const registry = makeRegistry([
  {
    name: "echo",
    description: "Echo",
    input: z.object({ x: z.string() }),
    output: z.object({ y: z.string() }),
    annotations: { readOnlyHint: true },
    handler: async () => ({ y: String(process.pid) }),
  },
]);

await startStdio({
  createServer: () =>
    createMcpServer({
      name: "proxy-fixture",
      version: "0.0.0",
      registry,
      dispatch: buildDispatcher({ registry }),
    }),
  entrypoint: "proxy-fixture",
});
`;

afterEach(() => {
  rmSync(fixtureDir, { recursive: true, force: true });
});

function pidOf(result: unknown): string {
  const structured = (result as { structuredContent?: { y?: unknown } }).structuredContent?.y;
  if (typeof structured === "number") return String(structured);
  if (typeof structured === "string" && structured.length > 0) return structured;
  const match = JSON.stringify(result).match(/"y":"?(\d+)"?/);
  if (!match?.[1]) throw new Error(`no pid in ${JSON.stringify(result)}`);
  return match[1];
}

// The proxy restarts its child by signalling a process group, which Windows
// does not have, so it cannot restart anything there.
describe.skipIf(process.platform === "win32")("dev proxy", () => {
  it("serves a new client again after the child restarts", async () => {
    mkdirSync(fixtureDir, { recursive: true });
    writeFileSync(fixture, FIXTURE);

    const client = new Client(
      { name: "proxy", version: "0" },
      { versionNegotiation: { mode: "auto" } },
    );
    const tsx = pathToFileURL(
      createRequire(path.join(appRoot, "package.json")).resolve("tsx"),
    ).href;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", tsx, path.join(appRoot, "scripts/mcp-dev-proxy.ts")],
      cwd: appRoot,
      env: {
        ...process.env,
        MCP_DEV_ENTRY: fixture,
        MCP_DEV_WATCH_DIR: fixtureDir,
      } as Record<string, string>,
      stderr: "pipe",
    });
    await client.connect(transport);
    try {
      const first = await client.callTool({ name: "echo", arguments: { x: "one" } });
      const firstPid = pidOf(first);

      writeFileSync(fixture, `${FIXTURE}\n// restart\n`);

      await expect
        .poll(async () => pidOf(await client.callTool({ name: "echo", arguments: { x: "two" } })), {
          timeout: 12_000,
          interval: 200,
        })
        .not.toBe(firstPid);
    } finally {
      await client.close();
    }
  }, 30_000);

  // Found by recall: a proxy was still running 7 minutes after its host had gone.
  it("exits when the host closes stdin", async () => {
    mkdirSync(fixtureDir, { recursive: true });
    writeFileSync(fixture, FIXTURE);
    const tsx = pathToFileURL(
      createRequire(path.join(appRoot, "package.json")).resolve("tsx"),
    ).href;
    const proxy = spawn(
      process.execPath,
      ["--import", tsx, path.join(appRoot, "scripts/mcp-dev-proxy.ts")],
      {
        cwd: appRoot,
        env: { ...process.env, MCP_DEV_ENTRY: fixture, MCP_DEV_WATCH_DIR: fixtureDir },
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    try {
      // An answer proves the server behind the proxy is up before the host leaves.
      const answered = new Promise((resolve) => proxy.stdout.once("data", resolve));
      const initialize = {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "host", version: "0" },
        },
      };
      proxy.stdin.write(`${JSON.stringify(initialize)}\n`);
      await answered;
      proxy.stdin.end();
      await expect.poll(() => proxy.exitCode, { timeout: 10_000 }).toBe(0);
    } finally {
      proxy.kill("SIGTERM");
    }
  }, 30_000);
});
