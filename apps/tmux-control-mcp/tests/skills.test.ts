/**
 * Which skill the app offers. A scaffolded SKILL.md tells its reader to rewrite
 * it, so serving one would hand that instruction to every connected agent.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAppSkills } from "../src/skills.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function skillDir(body: string): string {
  const root = mkdtempSync(path.join(tmpdir(), "app-skill-"));
  roots.push(root);
  const dir = path.join(root, "demo");
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, "SKILL.md"),
    `---\nname: demo\ndescription: Demo skill.\n---\n\n${body}\n`,
  );
  return dir;
}

describe("loadAppSkills", () => {
  it("offers this app's own skill", async () => {
    // The loader only warns and skips when a SKILL.md does not parse, so a bad
    // frontmatter line would otherwise drop the skill with every test green.
    const skills = await loadAppSkills();
    expect(skills?.entries.map((entry) => entry.frontmatter.name)).toEqual(["tmux-control"]);
  });

  it("offers a skill somebody has written", async () => {
    const skills = await loadAppSkills(skillDir("# Demo"));
    expect(skills?.entries.map((entry) => entry.frontmatter.name)).toEqual(["demo"]);
  });

  it("does not offer the scaffold's placeholder", async () => {
    const dir = skillDir("<!--\nAI AGENT INSTRUCTIONS — READ THIS BLOCK FIRST.\n-->\n# Demo");
    expect(await loadAppSkills(dir)).toBeUndefined();
  });

  it("starts without skills when the folder is missing", async () => {
    expect(await loadAppSkills(path.join(tmpdir(), "no-such-skill"))).toBeUndefined();
  });
});
