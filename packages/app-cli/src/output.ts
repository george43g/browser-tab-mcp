/**
 * One result printer for every app CLI.
 *
 * Mode comes from cli-kit's `resolveOutputMode`: `--json` wins, then `--human`,
 * then `FORCE_HUMAN`; with none of them a piped stdout or `CI=true` means JSON
 * and a terminal means text. An agent's stdout is always a pipe, so `--human`
 * is how it asks for the compact form.
 *
 * The app passes a renderer. A result the renderer does not know is printed as
 * whole JSON, never as the dispatcher's text block: that block is cut off at
 * 4 KB for MCP hosts, and a script or an agent cannot use half an object.
 */

import { disableColors, printJson, resolveOutputMode } from "@george43g/cli-kit";
import type { Command } from "commander";
import { layoutWidth } from "./layout.js";

type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** The part of a dispatcher result a CLI needs. */
export interface ToolResultLike {
  content?: readonly Block[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** Text for a tool's result, or undefined when the tool has no renderer. */
export type Render = (tool: string, value: unknown, width: number) => string | undefined;

export interface Printer {
  print: (result: ToolResultLike, json: boolean, tool?: string) => Promise<void>;
  /** For a command that prints something other than a tool result. */
  mode: (json: boolean) => "json" | "human";
  applyFlags: (program: Command) => { verbose: boolean };
}

/** The global flags every app CLI takes. */
export function addOutputFlags(program: Command): Command {
  return program
    .option("--json", "Emit machine-readable JSON")
    .option("--human", "Emit compact text even when piped (what an agent should read)")
    .option("-q, --quiet", "Suppress non-error output")
    .option("-v, --verbose", "Log debug-level info to stderr")
    .option("--no-color", "Disable colors");
}

/**
 * A failing tool has no `structuredContent`, so JSON mode used to print the raw
 * MCP envelope: a different top-level shape from success, which made
 * `jq '.rows'` yield `null` instead of failing. One documented shape instead.
 */
export function errorEnvelope(
  result: ToolResultLike,
  tool?: string,
): { error: { tool: string; message: string } } | undefined {
  if (!result.isError) return undefined;
  return { error: { tool: tool ?? "unknown", message: textOf(result) || "Tool failed." } };
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? [])
    .map((block) => (block.type === "text" ? block.text : ""))
    .filter(Boolean)
    .join("\n");
}

export function makePrinter(render: Render): Printer {
  // Process-wide output modes, set once by applyFlags before any action runs.
  let quiet = false;
  let human = false;
  const mode = (json: boolean) => resolveOutputMode({ json, human });

  return {
    mode,
    applyFlags(program) {
      const opts = program.opts<{
        color?: boolean;
        quiet?: boolean;
        verbose?: boolean;
        human?: boolean;
      }>();
      // Commander maps `--no-color` to `color: false`, not `noColor`.
      if (opts.color === false) disableColors();
      quiet = opts.quiet === true;
      human = opts.human === true;
      return { verbose: opts.verbose === true };
    },
    async print(result, json, tool) {
      // The exit code is set before the mode switch, so a failing tool exits 1
      // for piped and `--json` callers too: they are the ones who cannot read
      // prose. `exitCode`, not `exit()`, which can cut off a pending write.
      if (result.isError) process.exitCode = 1;
      // `--quiet` hides a success only. A quiet failure would be a silent one.
      if (quiet && !result.isError) return;
      if (mode(json) === "json") {
        printJson(errorEnvelope(result, tool) ?? result.structuredContent ?? result);
        return;
      }
      if (result.isError) {
        process.stdout.write(`${textOf(result) || "Tool failed."}\n`);
        return;
      }
      for (const block of result.content ?? []) {
        if (block.type === "image") {
          const kb = Math.floor((block.data.length * 3) / 4) / 1024;
          process.stdout.write(`[image ${block.mimeType}, ${kb.toFixed(1)} KB]\n`);
        }
      }
      const value = result.structuredContent;
      if (value === undefined) {
        process.stdout.write(`${textOf(result)}\n`);
        return;
      }
      const text = tool === undefined ? undefined : render(tool, value, layoutWidth());
      if (text === undefined) printJson(value);
      else process.stdout.write(`${text}\n`);
    },
  };
}
