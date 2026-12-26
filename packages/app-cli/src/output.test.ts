import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addOutputFlags, layoutRow, makePrinter, truncate } from "./index.js";

let out = "";
beforeEach(() => {
  out = "";
  vi.stubEnv("FORCE_HUMAN", "");
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

const render = (tool: string, value: unknown) =>
  tool === "known" ? `rows: ${(value as { n: number }).n}` : undefined;
const printer = (...flags: string[]) => {
  const program = addOutputFlags(new Command()).exitOverride();
  program.parse(["node", "x", ...flags]);
  const made = makePrinter(render);
  made.applyFlags(program);
  return made;
};
const ok = { structuredContent: { n: 2 }, content: [{ type: "text" as const, text: '{"n":…' }] };

// vitest's stdout is not a TTY, so these run exactly as an agent does.
describe("makePrinter with stdout piped", () => {
  it("prints JSON by default, and text with --human", async () => {
    await printer().print(ok, false, "known");
    expect(JSON.parse(out)).toEqual({ n: 2 });
    out = "";
    await printer("--human").print(ok, false, "known");
    expect(out).toBe("rows: 2\n");
  });

  it("lets --json win over --human", async () => {
    await printer("--human").print(ok, true, "known");
    expect(JSON.parse(out)).toEqual({ n: 2 });
  });

  it("prints whole JSON for a tool with no renderer, never the capped text block", async () => {
    await printer("--human").print(ok, false, "unknown");
    expect(JSON.parse(out)).toEqual({ n: 2 });
  });

  it("gives a failure one shape and exit code 1 in both modes, even with --quiet", async () => {
    const failed = { isError: true, content: [{ type: "text" as const, text: "no server" }] };
    await printer("--quiet").print(failed, false, "known");
    expect(JSON.parse(out)).toEqual({ error: { tool: "known", message: "no server" } });
    expect(process.exitCode).toBe(1);
    out = "";
    await printer("--human").print(failed, false, "known");
    expect(out).toBe("no server\n");
  });

  it("--quiet hides a success", async () => {
    await printer("--quiet").print(ok, false, "known");
    expect(out).toBe("");
  });
});

describe("layout", () => {
  it("drops optional columns and never the id", () => {
    const row = layoutRow(
      [
        { text: "%12345" },
        { text: "a long title that has to give way", flex: true },
        { text: "~/some/quite/long/path", sacrifice: 1 },
      ],
      30,
    );
    expect(row.length).toBeLessThanOrEqual(30);
    expect(row).toContain("%12345");
    expect(row).not.toContain("path");
  });

  it("strips control characters, so a title cannot carry an escape sequence", () => {
    expect(truncate("a\u001b[31mred\u0007\nb", 40)).toBe("a [31mred b");
  });
});
