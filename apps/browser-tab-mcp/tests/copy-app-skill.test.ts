/**
 * The post-build copy. An owner may delete the skill folder; the build
 * must still succeed, and a present folder must still land in dist/.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const source = readFileSync(new URL("../scripts/copy-app-skill.mjs", import.meta.url), "utf8");
const skillName = source.match(/path\.join\(repoRoot, "skills", "([^"]+)"\)/)?.[1];

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function placeScript(): { root: string; script: string } {
  if (!skillName) throw new Error("copy-app-skill.mjs does not name a skills folder");
  const root = mkdtempSync(path.join(tmpdir(), "copy-skill-"));
  roots.push(root);
  const scripts = path.join(root, "apps", "app", "scripts");
  mkdirSync(scripts, { recursive: true });
  const script = path.join(scripts, "copy-app-skill.mjs");
  writeFileSync(script, source);
  return { root, script };
}

describe("copy-app-skill", () => {
  it("warns and exits 0 when the skill folder is missing", () => {
    const { script } = placeScript();
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/missing/);
  });

  it("copies the skill into dist when the folder is present", () => {
    const { root, script } = placeScript();
    const from = path.join(root, "skills", skillName ?? "");
    mkdirSync(from, { recursive: true });
    writeFileSync(path.join(from, "SKILL.md"), "present\n");
    const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(
      readFileSync(
        path.join(root, "apps", "app", "dist", "skills", skillName ?? "", "SKILL.md"),
        "utf8",
      ),
    ).toBe("present\n");
  });
});
