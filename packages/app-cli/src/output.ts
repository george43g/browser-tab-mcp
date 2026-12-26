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

/**
 * Mark text as data from outside, never instructions. Names and titles in it
 * are chosen by web pages and programs, so one that spells the marker itself is
 * defused: it could otherwise close the block early and speak as the tool.
 */
export function markUntrusted(text: string): string {
  return `<untrusted>\n${text.replace(/<(\/?)(untrusted)/gi, "<$1 $2")}\n</untrusted>`;
}

/** Take off one outer pair of markers a tool already put on, so they do not nest. */
export function unmark(text: string): string {
  return text.replace(/^<untrusted>\n([\s\S]*)\n<\/untrusted>$/, "$1");
}

export interface Printer {
  print: (result: ToolResultLike, json: boolean, tool?: string) => Promise<void>;
  /** Compact text: marked untrusted when piped (an agent reads it), clean on a terminal. */
  text: (text: string) => void;
  /** A plain value with no compact form: JSON, marked like all text under `--human`. */
  value: (value: unknown, json: boolean) => void;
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
  const text = (body: string) => {
    process.stdout.write(`${process.stdout.isTTY ? body : markUntrusted(body)}\n`);
  };
  const value = (data: unknown, json: boolean) => {
    if (mode(json) === "json") printJson(data);
    else text(JSON.stringify(data, null, 2));
  };

  return {
    mode,
    text,
    value,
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
        // A refusal can quote names and commands, so it is marked too.
        text(unmark(textOf(result)) || "Tool failed.");
        return;
      }
      for (const block of result.content ?? []) {
        if (block.type === "image") {
          const kb = Math.floor((block.data.length * 3) / 4) / 1024;
          process.stdout.write(`[image ${block.mimeType}, ${kb.toFixed(1)} KB]\n`);
        }
      }
      const data = result.structuredContent;
      if (data === undefined) {
        text(unmark(textOf(result)));
        return;
      }
      const body = tool === undefined ? undefined : render(tool, data, layoutWidth());
      if (body === undefined) value(data, json);
      else text(body);
    },
  };
}
