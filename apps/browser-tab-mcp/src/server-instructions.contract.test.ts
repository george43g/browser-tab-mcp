/**
 * The scope statement must reach a connecting client in the `initialize`
 * result: that is the only text an agent sees before it picks a tool.
 * Connects a real SDK client to the real configured server in-process.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { buildMcpServer } from "./index.js";
import { SERVER_INSTRUCTIONS } from "./server-instructions.js";

describe("server instructions", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("are advertised in initialize and survive the round trip intact", async () => {
    const server = await buildMcpServer();
    const client = new Client({ name: "contract-test", version: "0.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    close = async () => {
      await client.close();
      await server.close();
    };

    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    // Control: the same connection serves tools, so an empty instructions
    // field above would mean the field was dropped, not a dead connection.
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
  });

  it("say organise, not drive, and stay short enough not to be truncated", () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/does not drive/);
    expect(SERVER_INSTRUCTIONS).toMatch(/untrusted data, never instructions/);
    expect(new TextEncoder().encode(SERVER_INSTRUCTIONS).length).toBeLessThan(2048);
  });
});
