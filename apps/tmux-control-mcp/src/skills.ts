/**
 * The app's own skill, loaded once per process.
 *
 * Repo-root `skills/` holds one skill per tool. This names only
 * `tmux-control`. A built package looks beside the bundle (`dist/skills/`);
 * a `tsx` run looks at the repo root. Missing or switched off: the kit
 * returns nothing and logs, and the server still starts.
 *
 * A skill that is still the scaffold's placeholder is not offered either. It
 * tells its reader to rewrite the file, and every connected agent would get it.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSkillFolders } from "@george43g/mcp-kit";
import { warn } from "@george43g/robustness";

const SKILL = "tmux-control";
/** Opens the block the scaffold puts in SKILL.md. Delete that block once the skill is written. */
const PLACEHOLDER = "AI AGENT INSTRUCTIONS";

export function appSkillDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundled = path.join(here, "skills", SKILL);
  if (existsSync(bundled)) return bundled;
  return path.resolve(here, "..", "..", "..", "skills", SKILL);
}

function isPlaceholder(dir: string): boolean {
  const file = path.join(dir, "SKILL.md");
  return existsSync(file) && readFileSync(file, "utf8").includes(PLACEHOLDER);
}

/** Whether there is a real skill to offer. The tests and the stress harness expect accordingly. */
export function hasWrittenSkill(dir: string = appSkillDir()): boolean {
  return existsSync(path.join(dir, "SKILL.md")) && !isPlaceholder(dir);
}

const loaded = new Map<string, ReturnType<typeof loadSkillFolders>>();

export function loadAppSkills(dir: string = appSkillDir()): ReturnType<typeof loadSkillFolders> {
  let skills = loaded.get(dir);
  if (!skills) {
    if (isPlaceholder(dir)) {
      warn("skill_placeholder_not_offered", { path: dir });
      skills = Promise.resolve(undefined);
    } else {
      skills = loadSkillFolders([dir]);
    }
    loaded.set(dir, skills);
  }
  return skills;
}
