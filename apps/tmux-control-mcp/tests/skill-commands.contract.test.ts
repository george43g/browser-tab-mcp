/**
 * The skill is how agents learn this tool, so a command in it that does not
 * exist is a broken instruction. Every one is checked against the real CLI.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkDocumentedCommands } from "@george43g/test-kit/cli-docs";
import { describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli.js";

const skill = readFileSync(
  resolve(import.meta.dirname, "../../../skills/tmux-control/SKILL.md"),
  "utf8",
);

describe("skills/tmux-control", () => {
  it("shows only commands and flags the CLI has", () => {
    const { checked, problems } = checkDocumentedCommands(skill, buildProgram());
    expect(checked, "found no commands: blind check").toBeGreaterThan(8);
    expect(problems).toEqual([]);
  });

  it("control: catches a wrong command and a wrong flag", () => {
    const bad = "```bash\ntmux-control lst --human\ntmux-control list --nope\n```";
    expect(checkDocumentedCommands(bad, buildProgram()).problems).toHaveLength(2);
  });

  // A filter drops the <untrusted> markers around names other programs chose.
  it("never pipes --human output through a filter", () => {
    expect(skill.match(/--human[^\n#]*\|.*/g)).toBeNull();
  });

  it("tells the agent to use --human", () => {
    expect(skill).toMatch(/Always add `--human`/);
  });
});
