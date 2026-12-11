/**
 * Dispatch-level gates this app relies on from the published @george43g/mcp-kit
 * (BACKLOG B4). The vendored copy that used to carry its own tests is gone, so
 * the two guarantees we depend on are pinned here, against the real registry
 * and dispatcher rather than the kit's fixtures:
 *
 *  1. `devOnly` is enforced on the CALL path, not only by hiding the tool from
 *     `tools/list`: without MCP_DEV, `get_logs` called by name is refused as an
 *     unknown tool. (The stress harness pins the same over stdio.)
 *  2. `strictArgs` is on: an argument name a tool does not declare is refused
 *     before the handler runs, with a "did you mean" hint, instead of being
 *     stripped silently.
 */

import { buildDispatcher } from "@george43g/mcp-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { devModeEnabled, makeAppRegistry } from "../src/tools/registry.js";

function dispatcher() {
  return buildDispatcher({ registry: makeAppRegistry(), devOnlyEnabled: devModeEnabled });
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("\n");
}

describe("dispatch gates (published mcp-kit)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses the devOnly get_logs by name when dev mode is off", async () => {
    vi.stubEnv("MCP_DEV", "");
    const result = await dispatcher()("get_logs", {});
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/unknown tool/i);
  });

  it("refuses an undeclared argument with a did-you-mean hint", async () => {
    const result = await dispatcher()("noop", { input: "hi", uper: true });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/unknown argument uper; did you mean upper/i);
  });

  it("still runs a call whose arguments are all declared", async () => {
    const result = await dispatcher()("noop", { input: "hi", upper: true });
    expect(result.isError).toBeFalsy();
  });
});
