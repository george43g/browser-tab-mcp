/**
 * Static guard on the BUILT dist/ — the global-install contract CI cannot see
 * otherwise. The bin must be SELF-CONTAINED: `@george43g/*` workspace packages
 * are unpublished, so they bundle inline, and every npm package the bundle
 * imports is a declared dependency. Then the bin runs outside the workspace.
 *
 * Requires a prior build: this package's turbo.json makes `test` depend on its
 * own `build`, so dist/ is fresh whenever the suite runs.
 */

import { execFileSync } from "node:child_process";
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
    const at = (dir: string) => readFileSync(join(dir, "skills/browser-tab/SKILL.md"), "utf8");
    expect(at(DIST)).toBe(at(resolve(DIST, "../../..")));
  });

  it("carries the node shebang", () => {
    expect(readFileSync(join(DIST, "cli.js"), "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
  });
});

/**
 * Colour survived the bundler.
 *
 * Vite's default `resolve.mainFields`/`conditions` lead with `"browser"`, so a
 * dependency that ships a browser build gets it — silently, with no warning and
 * no failure. `picocolors` ships `picocolors.browser.js` whose every colour
 * function is `String`, so the whole human CLI rendered in flat monochrome
 * while `tsx src/cli.ts` and vitest (which resolve like Node) stayed colourful.
 * The defect was invisible to every test that ran on source.
 *
 * The behavioural check below is the one that matters: it runs the REAL bin and
 * asserts bytes on the wire, so it catches the class regardless of which
 * dependency gets swapped next. Reverting the `resolve` block in
 * `vite.config.ts` MUST turn it red.
 */
/** A literal ESC would be an invisible control byte in source; spell it. */
const ANSI_SEQ = /\u001b\[/g;

describe("colour survives the bundler (node build must not take browser builds)", () => {
  /**
   * `FORCE_HUMAN` defeats the piped-stdout/CI inference that would otherwise
   * select JSON; `FORCE_COLOR` defeats the isatty check. Both are cli-kit's
   * documented escape hatches, so this needs no pty. `BROWSER_TAB_FAKE_ADAPTER`
   * keeps it hermetic — no daemon, no browser, no osascript.
   */
  const runList = (): string =>
    execFileSync(process.execPath, [join(DIST, "cli.js"), "list"], {
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        FORCE_HUMAN: "1",
        FORCE_COLOR: "1",
        BROWSER_TAB_FAKE_ADAPTER: "1",
        NO_COLOR: "",
      },
    });

  it("the built bin emits ANSI when colour is forced", () => {
    const out = runList();
    expect(out, "fake-adapter `list` produced no output at all").toContain("chrome");
    const ansi = out.match(ANSI_SEQ) ?? [];
    expect(
      ansi.length,
      "the built bin emitted ZERO ANSI sequences under FORCE_COLOR — a dependency's " +
        "browser build was bundled (check `resolve.mainFields`/`conditions` in vite.config.ts)",
    ).toBeGreaterThan(0);
  });

  it("no dist chunk contains a dependency's browser build", () => {
    expect(bundle.browserBuilds, "this is a NODE build").toEqual([]);
  });
});
