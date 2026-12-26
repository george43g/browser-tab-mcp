/**
 * Static guard on the BUILT dist/ — the global-install contract CI cannot see
 * otherwise. The bin must be SELF-CONTAINED: `@george43g/*` workspace packages
 * are unpublished, so they bundle inline, and every npm package the bundle
 * imports is a declared dependency. Then the bin runs outside the workspace.
 *
 * Requires a prior build: this package's turbo.json makes `test` depend on its
 * own `build`, so dist/ is fresh whenever the suite runs.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readBundle } from "@george43g/test-kit/bundle";
import { describe, expect, it } from "vitest";

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const bundle = readBundle(DIST);
const declared = Object.keys(
  (
    JSON.parse(readFileSync(join(DIST, "..", "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    }
  ).dependencies,
);

describe("built bin is self-contained (global-install contract)", () => {
  it("bundles every @george43g/* workspace package inline", () => {
    expect(bundle.workspaceImports).toEqual([]);
  });

  it("declares every package it imports", () => {
    // mcp-kit is inlined but the MCP SDK is external, so a kit bump that starts
    // using a new SDK package breaks the installed bin while the workspace,
    // which hoists it, stays green. 3.3.0 did exactly that.
    const packages = bundle.startupImports
      .filter((spec) => !spec.startsWith("node:"))
      .map((spec) =>
        spec
          .split("/")
          .slice(0, spec.startsWith("@") ? 2 : 1)
          .join("/"),
      );
    expect(bundle.sdkPackages.length, "no SDK import found: blind check").toBeGreaterThan(0);
    expect([...packages, ...bundle.sdkPackages].filter((name) => !declared.includes(name))).toEqual(
      [],
    );
  });

  it("starts without loading the MCP SDK", () => {
    // Importing the SDK takes ~100 ms, more than the rest of start-up together.
    // Only the `mcp` command may reach it, through a dynamic import.
    expect(bundle.startupImports, "blind check").toContain("commander");
    expect(bundle.startupImports.filter((s) => s.startsWith("@modelcontextprotocol/"))).toEqual([]);
  });

  it("carries the app's own skill, identical to its source", () => {
    const at = (dir: string) => readFileSync(join(dir, "skills/tmux-control/SKILL.md"), "utf8");
    expect(at(DIST)).toBe(at(resolve(DIST, "../../..")));
  });

  it("carries the node shebang", () => {
    expect(readFileSync(join(DIST, "cli.js"), "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
  });
});

/** A literal ESC would be an invisible control byte in source; spell it. */
const ANSI_SEQ = /\u001b\[/g;

// Vite prefers a dependency's browser build by default, and picocolors' browser
// build has no colours. The `resolve` block in vite.config.ts prevents it.
describe("the bundle takes node builds, never browser builds", () => {
  it("emits colour when it is forced", () => {
    // `tui` without a terminal refuses in yellow: no tmux server needed.
    const { stderr } = spawnSync(process.execPath, [join(DIST, "cli.js"), "tui"], {
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, FORCE_COLOR: "1", NO_COLOR: "" },
    });
    expect(stderr).toContain("Refusing to launch TUI");
    expect(stderr.match(ANSI_SEQ)?.length ?? 0).toBeGreaterThan(0);
  });

  it("contains no dependency's browser build", () => {
    expect(bundle.browserBuilds).toEqual([]);
  });
});
