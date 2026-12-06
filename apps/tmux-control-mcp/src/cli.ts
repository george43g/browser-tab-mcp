/**
 * tmux-control — the single bin. Commander dispatch over subcommands.
 *
 * Subcommands:
 *   mcp [--http]        Run the MCP server (stdio default; --http via Streamable HTTP)
 *   tui                 Launch the Ink TUI
 *   doctor              Run preflight checks
 *   health              Print a health snapshot (calls health_check in-process)
 *   noop --input ...    Demo: call the noop tool in-process
 *   repl                Drop into an interactive REPL driving the dispatcher
 *
 * To remove HTTP support: delete `src/commands/http.ts` and the
 *   `registerHttpCommand(program)` call below.
 * To remove TUI support: delete the `tui` subcommand below + `src/tui/`.
 */

// MUST be first — brands the log directory at module scope, before anything
// that can log is imported. This file is the SOLE bin, so every subcommand
// enters here; it previously branded on no path at all, which sent every
// CLI invocation's perf spans to the shared default bucket. See src/log-brand.ts.
import "./log-brand.js";
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { color, isInteractive } from "@george43g/cli-kit";
import { PANE_VERBS, SESSION_VERBS, WINDOW_VERBS } from "@george43g/tmux-control";
import { Argument, Command, InvalidArgumentError, Option } from "commander";
import { checkLocalAccess, formatAccessReport } from "./access-check.js";
import { applyHttpEnvFromOpts, registerHttpCommand } from "./commands/http.js";
import { callMcpTool } from "./dispatcher.js";
import { runMcpServer } from "./index.js";
import { APP_NAME, buildStamp } from "./meta.js";

async function printResult(result: Awaited<ReturnType<typeof callMcpTool>>, json: boolean) {
  if (result.isError) process.exitCode = 1;
  if (json) {
    process.stdout.write(`${JSON.stringify(result.structuredContent ?? result, null, 2)}\n`);
    return;
  }
  for (const item of result.content ?? []) {
    // Narrow on `type`: since mcp-kit 0.2.0 a tool may emit an image block
    // ahead of the JSON summary, and the union has no catch-all member on
    // purpose — a new block type should fail HERE, where the decision about
    // rendering it belongs, rather than print `undefined`.
    if (item.type === "text") {
      process.stdout.write(`${item.text}\n`);
    } else {
      const bytes = Math.floor((item.data.length * 3) / 4);
      process.stdout.write(`[${item.type} ${item.mimeType}, ${(bytes / 1024).toFixed(1)} KB]\n`);
    }
  }
}

const int = (value: string): number => {
  if (!/^\d+$/.test(value)) throw new InvalidArgumentError("Expected a whole number.");
  return Number(value);
};

/** Commander's camelCase option bag, minus the unset ones, as tool arguments. */
function verbArgs(verb: string, opts: Record<string, unknown>): Record<string, unknown> {
  return {
    verb,
    ...Object.fromEntries(Object.entries(opts).filter(([, value]) => value !== undefined)),
  };
}

/**
 * `session|window|pane <verb>`: the CLI fronts of tmux_session, tmux_window and
 * tmux_pane. One leaf command per tool, the verb as its first argument, so a
 * verb reads as tmux's own (`tmux-control pane join --pane %5 --to-window @2`).
 */
function registerVerbCommands(program: Command): void {
  const json = () => program.opts<{ json?: boolean }>().json ?? false;
  const run = async (tool: string, verb: string, opts: Record<string, unknown>) =>
    printResult(await callMcpTool(tool, verbArgs(verb, opts)), json());

  program
    .command("session")
    .description("Create, rename or kill a tmux session (tmux_session)")
    .addArgument(new Argument("<verb>", "new | rename | kill").choices(SESSION_VERBS))
    .option("--session <id-or-name>", "rename, kill: the session ($1 or exact name)")
    .option("--name <name>", "new, rename: the session name (stored literally)")
    .option("--window-name <name>", "new: name of the first window")
    .option("--cwd <dir>", "new: start directory")
    .option("--width <cells>", "new: initial width", int)
    .option("--height <cells>", "new: initial height", int)
    .option(
      "--confirm-destruction",
      "kill: acknowledge that it ends the processes in the killed panes; they cannot be recovered",
    )
    .option("--socket-name <name>", "Use a named tmux socket (-L)")
    .action((verb: string, opts: Record<string, unknown>) => run("tmux_session", verb, opts));

  program
    .command("window")
    .description(
      "Organise tmux windows: new, rename, kill, move, link, unlink, swap, select-layout",
    )
    .addArgument(new Argument("<verb>", "a tmux_window verb").choices(WINDOW_VERBS))
    .option("--window <id-or-name>", "the window (@3 or exact name)")
    .option("--session <id-or-name>", "new: where; move/unlink/swap: which occurrence")
    .option("--to-session <id-or-name>", "move, link: destination session")
    .option("--index <n>", "new, move, link: destination index", int)
    .option("--name <name>", "new, rename: the window name (stored literally)")
    .option("--cwd <dir>", "new: start directory")
    .option("--with-window <id-or-name>", "swap: the other window")
    .option("--with-session <id-or-name>", "swap: which occurrence of the other window")
    .option("--layout <layout>", "select-layout: a preset or a layout string from list")
    .option("--select", "Let tmux change what a client shows (drops -d)")
    .option(
      "--confirm-destruction",
      "kill: acknowledge that it ends the processes in the killed panes; they cannot be recovered",
    )
    .option("--socket-name <name>", "Use a named tmux socket (-L)")
    .action((verb: string, opts: Record<string, unknown>) => run("tmux_window", verb, opts));

  program
    .command("pane")
    .description("Organise tmux panes: split, kill, join, break, swap, resize, title")
    .addArgument(new Argument("<verb>", "a tmux_pane verb").choices(PANE_VERBS))
    .option("--pane <id-or-title>", "the pane (%5 or exact title)")
    .option("--to-pane <id-or-title>", "join: the pane to join beside")
    .option("--to-window <id-or-name>", "join: the window to join into")
    .option("--with-pane <id-or-title>", "swap: the other pane")
    .addOption(
      new Option("--direction <dir>", "split, join: side by side or stacked").choices([
        "horizontal",
        "vertical",
      ]),
    )
    .option("--size <size>", "split, join: cells (20) or percent (30%)")
    .option("--before", "split, join: left of or above (tmux -b)")
    .option("--full", "split, join: span the whole window (tmux -f)")
    .option("--to-session <id-or-name>", "break: session for the new window")
    .option("--index <n>", "break: index for the new window", int)
    .option("--name <name>", "break: name of the new window")
    .option("--title <title>", "title: the pane title (stored literally)")
    .option("--cwd <dir>", "split: start directory")
    .option("--width <cells>", "resize: width", int)
    .option("--height <cells>", "resize: height", int)
    .option("--select", "Let tmux change what a client shows (drops -d)")
    .option(
      "--confirm-destruction",
      "kill: acknowledge that it ends the processes in the killed panes; they cannot be recovered",
    )
    .option("--socket-name <name>", "Use a named tmux socket (-L)")
    .action((verb: string, opts: Record<string, unknown>) => run("tmux_pane", verb, opts));
}

/**
 * The whole command tree, without parsing anything. Exported so tests can
 * INSPECT the surface (MCP↔CLI parity, the surface-coverage ledger) instead of
 * grepping this file. Registration only — no action runs until `parseAsync`.
 */
export function buildProgram(): Command {
  const program = new Command();
  // Bin name = the tool name (no -cli suffix). Subcommands route to MCP/TUI/etc.
  program
    .name(APP_NAME.replace(/^@[^/]+\//, "").replace(/-mcp$/, ""))
    .description("tmux-control — single bin; subcommands run the MCP server, TUI, doctor, etc.")
    .version(buildStamp(), "-V, --version")
    .option("--json", "Emit machine-readable JSON")
    .option("-q, --quiet", "Suppress non-error output")
    .option("-v, --verbose", "Log debug-level info to stderr")
    .option("--no-color", "Disable colors");

  const mcpCmd = program
    .command("mcp")
    .description("Run the MCP server (stdio by default; --http for Streamable HTTP)")
    .action(async (opts: { http?: boolean; port?: string; bind?: string }) => {
      if (opts.http) {
        applyHttpEnvFromOpts(opts);
        await runMcpServer({ transport: "http" });
      } else {
        await runMcpServer({ transport: "stdio" });
      }
    });
  // HTTP wiring lives in commands/http.ts — delete that file to drop HTTP support.
  registerHttpCommand(mcpCmd);

  program
    .command("tui")
    .description("Launch the Ink TUI")
    .action(async () => {
      if (!isInteractive()) {
        process.stderr.write(
          `${color.yellow("Refusing to launch TUI: stdin or stdout is not a TTY.")}\n`,
        );
        process.exit(1);
      }
      const { runTui } = await import("./tui/index.js");
      await runTui();
    });

  program
    .command("doctor")
    .description("Run preflight checks (Node version, tmux, native module, config dir)")
    .action(async () => {
      const report = await checkLocalAccess();
      process.stdout.write(`${formatAccessReport(report)}\n`);
      if (!report.ok) process.exit(1);
    });

  program
    .command("health")
    .description("Print server health snapshot")
    .action(async () => {
      const json = program.opts<{ json?: boolean }>().json ?? false;
      const result = await callMcpTool("health_check", {});
      await printResult(result, json);
    });

  program
    .command("list")
    .description("Read sessions, window slots, windows, panes and clients")
    .option("--socket-name <name>", "Use a named tmux socket (-L)")
    .option(
      "--processes",
      "Also map clients to terminal OS windows (cgWindowId) and panes to their foreground program",
    )
    .action(async (opts: { socketName?: string; processes?: boolean }) => {
      const json = program.opts<{ json?: boolean }>().json ?? false;
      const result = await callMcpTool("list", {
        socketName: opts.socketName,
        ...(opts.processes ? { processes: true } : {}),
      });
      await printResult(result, json);
    });

  registerVerbCommands(program);

  program
    .command("plan")
    .description("Plan a gather without applying it: last pane of each window into a target")
    .requiredOption("--target <id-or-name>", "the window to gather into")
    .option("--windows <ids-or-names...>", "source windows (ids or exact names)")
    .option("--selector <json|@file>", "source windows as a selector AST, inline JSON or @path")
    .addOption(
      new Option("--direction <dir>", "how each pane joins").choices(["horizontal", "vertical"]),
    )
    .option("--socket-name <name>", "Use a named tmux socket (-L)")
    .action(
      async (opts: {
        target: string;
        windows?: string[];
        selector?: string;
        direction?: string;
        socketName?: string;
      }) => {
        const selector =
          opts.selector === undefined
            ? undefined
            : JSON.parse(
                opts.selector.startsWith("@")
                  ? readFileSync(opts.selector.slice(1), "utf8")
                  : opts.selector,
              );
        const result = await callMcpTool("plan_tmux_change", {
          operation: "gather",
          target: opts.target,
          ...(opts.windows === undefined ? {} : { windows: opts.windows }),
          ...(selector === undefined ? {} : { selector }),
          ...(opts.direction === undefined ? {} : { direction: opts.direction }),
          ...(opts.socketName === undefined ? {} : { socketName: opts.socketName }),
        });
        await printResult(result, program.opts<{ json?: boolean }>().json ?? false);
      },
    );

  program
    .command("apply")
    .description("Apply a plan from `tmux-control plan`; a stale plan is refused")
    .requiredOption("--plan <id>", "planId from plan (must still be current)")
    .action(async (opts: { plan: string }) => {
      const result = await callMcpTool("apply_tmux_layout", { planId: opts.plan });
      await printResult(result, program.opts<{ json?: boolean }>().json ?? false);
    });

  program
    .command("noop")
    .description("Demo: call the noop tool")
    .requiredOption("--input <text>", "Input string to echo")
    .option("--upper", "Return upper-cased", false)
    .action(async (opts: { input: string; upper: boolean }) => {
      const json = program.opts<{ json?: boolean }>().json ?? false;
      const result = await callMcpTool("noop", { input: opts.input, upper: opts.upper });
      await printResult(result, json);
    });

  program
    .command("repl")
    .alias("console")
    .description("Interactive REPL driving the in-process dispatcher")
    .action(async () => {
      const { runRepl } = await import("@george43g/cli-kit");
      await runRepl({
        prompt: APP_NAME.replace(/^@[^/]+\//, "").replace(/-mcp$/, ""),
        banner: color.dim(`${APP_NAME} ${buildStamp()} — type 'help' for commands.`),
        dispatcher: {
          async listTools() {
            const { makeAppRegistry } = await import("./tools/registry.js");
            return makeAppRegistry().tools.map((t) => ({
              name: t.name,
              description: t.description,
            }));
          },
          async callTool(name, args) {
            return callMcpTool(name, args);
          },
        },
        shortcuts: [
          {
            command: "health",
            tool: "health_check",
            help: "Print server health snapshot",
            buildArgs: () => ({}),
          },
          {
            command: "list",
            tool: "list",
            help: "Read tmux structure",
            buildArgs: () => ({}),
          },
          {
            command: "noop",
            tool: "noop",
            help: "noop <input> [upper]",
            buildArgs: (a) => ({ input: a[0] ?? "", upper: a[1] === "upper" }),
          },
        ],
      });
    });

  return program;
}

export async function main(argv: readonly string[] = process.argv): Promise<void> {
  await buildProgram().parseAsync(argv as string[]);
}

/**
 * Run main() only when this file is the executed entry point. argv[1] is
 * realpath'd because npm installs bins as `node_modules/.bin/<name>` SYMLINKS —
 * a plain `argv[1].endsWith("/dist/cli.js")` check fails there and the bin
 * exits silently.
 */
const isMain = (() => {
  try {
    const arg = process.argv[1];
    return arg !== undefined && import.meta.url === pathToFileURL(realpathSync(arg)).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((err) => {
    process.stderr.write(`${color.red((err as Error).message)}\n`);
    process.exit(1);
  });
}
