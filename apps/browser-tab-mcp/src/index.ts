/**
 * MCP server entry — stdio transport.
 *
 * This file is BOTH a library entry (exports `runMcpServer`, `callMcpTool`
 * for in-process consumers) AND a direct-invocation entry (the stress
 * harness and other tooling spawns `tsx src/index.ts` directly, falling
 * through to the `isMain` block below).
 *
 * The single bin (`dist/cli.js`) does NOT route through this file — it
 * imports `runMcpServer` and calls it directly.
 *
 * INVARIANT: never console.log after the stdio transport opens. All output
 * goes through @george43g/robustness/logger.
 *
 * To remove the dev-only get_logs tool: drop it from src/tools/registry.ts.
 */

import { createMcpServer, type McpServer, startStdio } from "@george43g/mcp-kit";
import { envBool, setLogFilePrefix } from "@george43g/robustness";
import { getDispatcher } from "./dispatcher.js";
import { APP_NAME, APP_VERSION } from "./meta.js";
import { makeResourcesProvider } from "./resources/registry.js";
import { SERVER_INSTRUCTIONS } from "./server-instructions.js";
import { loadAppSkills } from "./skills.js";
import { devModeEnabled, makeAppRegistry } from "./tools/registry.js";

export async function runMcpServer(): Promise<void> {
  // Brand the log directory so different tools' logs don't collide.
  const slug = APP_NAME.replace(/^@[^/]+\//, "");
  setLogFilePrefix(slug);

  await startStdio({ createServer: buildMcpServer, entrypoint: APP_NAME });
}

/**
 * The configured server, before any transport. The kit calls this once per
 * connection (per request over HTTP), so anything slow is loaded once outside
 * it: `loadAppSkills` caches. It serves old and new protocol clients alike.
 */
export async function buildMcpServer(): Promise<McpServer> {
  const resourcesEnabled = process.env.MCP_DISABLE_RESOURCES !== "1";
  return createMcpServer({
    name: APP_NAME,
    // Bare semver on purpose, NOT the build stamp: a client may compare or
    // parse this protocol field. `--version` carries the stamp instead.
    version: APP_VERSION,
    instructions: SERVER_INSTRUCTIONS,
    registry: makeAppRegistry(),
    dispatch: getDispatcher(),
    includeDevOnly: devModeEnabled(),
    resources: resourcesEnabled ? makeResourcesProvider() : undefined,
    skills: await loadAppSkills(),
  });
}

// Run when invoked directly (stress harness, manual node invocation).
// The bin (dist/cli.js) goes through cli.ts and never trips this branch.
//
// THE SAME WINDOWS BUG cli.ts's isEntryPoint FIXED (#64), in its second home:
// process.argv[1] uses backslashes on Windows, so an unnormalized
// endsWith("/src/index.ts") was false there — the module loaded as a library
// and exited 0 instead of serving. The stress harness's child died cleanly at
// import time, which its phantom-pass bug (fixed alongside this) then hid.
export function isDirectInvocation(argv1: string | undefined): boolean {
  const arg = (argv1 ?? "").replace(/\\/g, "/");
  return arg.endsWith("/dist/index.js") || arg.endsWith("/src/index.ts");
}

const isMain = (() => {
  try {
    return isDirectInvocation(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isMain) {
  runMcpServer().catch((err) => {
    process.stderr.write(`${APP_NAME}: ${(err as Error).message}\n`);
    process.exit(1);
  });
}

export { callMcpTool } from "./dispatcher.js";

// Suppress unused-import warning while keeping the env helper available
// for tools that read MCP_DEV etc. before main runs.
void envBool;
