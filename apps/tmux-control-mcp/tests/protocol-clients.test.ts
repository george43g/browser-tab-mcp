/**
 * Old and new clients against the app factory, over stdio.
 */

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client as ClientV2 } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as StdioV1 } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { hasWrittenSkill } from "../src/skills.js";

const appRoot = path.resolve(import.meta.dirname, "..");
const entry = path.join(appRoot, "src/index.ts");
const tsx = [
  "--import",
  pathToFileURL(createRequire(path.join(appRoot, "package.json")).resolve("tsx")).href,
];

function stdioParams(extra: Record<string, string> = {}) {
  return {
    command: process.execPath,
    args: [...tsx, entry],
    cwd: appRoot,
    env: { ...process.env, ...extra } as Record<string, string>,
    stderr: "pipe" as const,
  };
}

describe("both clients", { timeout: 30_000 }, () => {
  it("lists tools for an old client", async () => {
    const old = new ClientV1({ name: "v1", version: "0" });
    const oldTransport = new StdioV1(stdioParams());
    await old.connect(oldTransport);
    try {
      const tools = await old.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain("health_check");
    } finally {
      await old.close();
    }
  });

  it("lists tools for a new client, and its skill once that is written", async () => {
    const client = new ClientV2(
      { name: "v2", version: "0" },
      { versionNegotiation: { mode: "auto" } },
    );
    const transport = new StdioClientTransport(stdioParams());
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain("health_check");
      const caps = client.getServerCapabilities() as { extensions?: Record<string, unknown> };
      const offered = caps.extensions?.["io.modelcontextprotocol/skills"] !== undefined;
      expect(offered).toBe(hasWrittenSkill());
      if (!offered) return;
      const { skills } = await new SkillsClient(client).list();
      expect(skills.map((skill) => skill.frontmatter.name)).toContain("tmux-control");
      const skill = skills.find((item) => item.frontmatter.name === "tmux-control");
      if (!skill) throw new Error("tmux-control skill was not listed");
      const file = await new SkillsClient(client).read(skill);
      expect(file.text ?? "").toContain("tmux-control");
    } finally {
      await client.close();
    }
  });

  it("hides the skill when MCP_DISABLE_SKILLS=1", async () => {
    const client = new ClientV2(
      { name: "v2", version: "0" },
      { versionNegotiation: { mode: "auto" } },
    );
    const transport = new StdioClientTransport(stdioParams({ MCP_DISABLE_SKILLS: "1" }));
    await client.connect(transport);
    try {
      const caps = client.getServerCapabilities() as { extensions?: Record<string, unknown> };
      expect(caps.extensions?.["io.modelcontextprotocol/skills"]).toBeUndefined();
    } finally {
      await client.close();
    }
  });
});
