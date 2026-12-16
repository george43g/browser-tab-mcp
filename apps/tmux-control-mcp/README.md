# tmux-control-mcp

MCP server + CLI + TUI, cloned from `mcp-cli-starter-template`.

## Quick start

```bash
pnpm install
pnpm build           # compile TS + (optional) Rust accelerator
pnpm test            # run unit + integration tests
pnpm stress          # 18-assertion robustness harness
```

`tmux-control --json list` reads the current tmux server without changing it. Use
`tmux-control --json list --socket-name <name>` for a server started with
`tmux -L <name>`. The result separates session window slots from underlying
windows, so a window linked into two sessions appears as two slots and one
window. Names and selector fields in JSON are exact; the MCP text response
marks the whole snapshot as untrusted data. `doctor` reports when tmux is not
on PATH.

### Which terminal window shows what: `list --processes`

`list --processes` (MCP: `processes: true`) answers "which OS window shows
which tmux client, and what runs in each pane" in the same read. It is off by
default because it adds two `ps` scans and a CoreGraphics query, about 0.15 s,
and plain `list` stays fast. It adds fields to the objects `list` already
returns, and repeats no tmux fact:

- **Each client:** `terminal: { app, pid } | null` is the nearest macOS
  app-bundle ancestor of the tmux client (tmux → shell → kitty).
  `osWindow: { cgWindowId, title } | null` is that app's OS window.
  `cgWindowId` equals yabai's window `id`, so an agent joins it to yabai's
  display, space, visibility and focus itself; tmux-control never calls yabai.
  When the window can't be named exactly, `osWindow` is `null` and `ambiguous`
  says why.
- **Each pane:** `shell: { pid, command }` is `#{pane_pid}`.
  `foreground: { pid, pgid, command, args } | null` is the leader of the tty's
  foreground process group, so a TUI reports its own pid, not the shell's. It
  is `null` at an idle prompt. A background group on the same tty, such as
  gitstatusd, is never picked.

The window choice is option A of the plan (§1b). It takes the terminal app's
normal CoreGraphics windows (layer 0, both sides at least 100 pt, excluding
the menu-bar strips and 0x0 helpers kitty also owns). One window is the answer.
With several, the one whose title is exactly what tmux renders for that client
(`#{T:set-titles-string}`) is the answer. Anything else is `null` with a
reason: identical titles, `set-titles` off, titles unreadable without Screen
Recording consent, two clients claiming one window, no app ancestor (a
control-mode or ssh client), or no native module (`apps/rust-accel` not built,
or `MCP_DISABLE_NATIVE=1`). It never guesses.

Titles, commands, args and reasons come from other programs. They are
sanitized and capped in JSON, and the MCP text marks them untrusted.

## Bin

| Bin | Purpose | Default transport |
|-----|---------|-------------------|
| `tmux-control` | One Commander bin: `mcp`, `tui`, `doctor`, `health`, `list`, `noop`, `repl` | `mcp` uses stdio (`--http` for Streamable HTTP) |

The `tui` keys are vim-style, from `@george43g/tui-kit`'s `useVimKeys`: `j`/`k` move (with a count), `gg`/`G` top and bottom, `^d`/`^u` half a page, `^e`/`^y` one line, `^f`/`^b` or PageDown/PageUp a page, `d` dev stats and `q` to quit.

## Tools

Every tool the registry exposes. `tests/docs-integrity.contract.test.ts` fails
if this table and `src/tools/registry.ts` disagree.

| Tool | CLI | What it does |
|------|-----|--------------|
| `health_check` | `health` | Server health snapshot; answers without external I/O |
| `list` | `list [--socket-name <name>] [--processes]` | Read the live tmux server, sessions, window slots, windows, panes and clients; `--processes` adds each client's terminal OS window (`cgWindowId`) and each pane's foreground program |
| `tmux_session` | `session <new\|rename\|kill>` | Create (always detached), rename or kill a session; kill needs `confirmDestruction: true` (`--confirm-destruction`), else it is refused with the panes and commands that would end, and reports which windows survive because they are linked elsewhere |
| `tmux_window` | `window <new\|rename\|kill\|move\|link\|unlink\|swap\|select-layout>` | Organise windows with tmux's own verbs, `-d` by default; `select-layout` takes a preset or a layout string from `list` and restores it exactly; kill needs `confirmDestruction: true` (`--confirm-destruction`) |
| `tmux_pane` | `pane <split\|kill\|join\|break\|swap\|resize\|title>` | Organise panes with tmux's own verbs, `-d` by default; a moved pane keeps its id and pid, and a window emptied by `join` or `kill` is reported in `removed.windows`; kill needs `confirmDestruction: true` (`--confirm-destruction`) |
| `plan_tmux_change` | `plan --target <window> (--windows <w...> \| --selector <json\|@file>)` | Preview a gather (last pane of each selected window into a target) as effects with preconditions, including `windowRemoved` for emptied windows and `sessionRemoved` for sessions left with no window; returns a short-lived `planId`. Changes nothing |
| `apply_tmux_layout` | `apply --plan <id>` | Apply a plan: refuses it if tmux's structure changed since the preview, moves panes with `join-pane -d`, then re-reads tmux and verifies pids and removals |
| `noop` | `noop --input <text>` | Scaffold demo: echoes its input |
| `get_logs` | none yet | Recent log lines; dev-only (`MCP_DEV=1`), refused otherwise |

### Organising verbs: `tmux_session`, `tmux_window`, `tmux_pane`

Each verb is one tmux command, so the tmux manual is their reference. What the
tool adds:

- **`-d` by default.** Every verb that would otherwise change what an attached
  client shows passes `-d`; `select: true` (`--select`) drops it. `title` uses
  `select-pane -T`, which sets the title without selecting the pane.
- **Targets are resolved before tmux sees them.** Pass an id (`$1`, `@3`, `%5`)
  or an exact name (a pane's exact title). An ambiguous name is refused with
  the matching ids. Only ids reach tmux, so a name is never parsed as a tmux
  target.
- **Text stays literal.** tmux expands formats in names, titles and start
  directories (`#{pid}`, and `#(…)` runs a shell command), and it reads a
  trailing `;` in any argument as a command separator; the tool escapes `#`
  and a trailing `;` (as `\;`) so what you send is what tmux stores.
- **kill is confirmed, like `cut_tabs`.** Killing a session, window or pane
  ends the processes in its panes and cannot be undone, so every kill is
  refused unless the arguments carry `confirmDestruction: true`
  (`--confirm-destruction`). The refusal is read from tmux and lists each pane
  that would end with its current command, so the agent can show the user
  first.
- **A session left with no window is destroyed by tmux.** `move` and `unlink`
  of a session's last slot, and `join` or `break` of a window's only pane, can
  do that. When a client is attached to that session (tmux would detach or
  switch it), the verb is refused like kill, naming the session and its
  clients, unless `confirmDestruction: true`. With nothing attached it runs and
  reports the session in `removed.sessions`, `result.sessionsRemoved` and a
  `sessionRemoved` note, and checks it is gone.
- **Grouped sessions share their windows.** Sessions made with
  `new-session -t`, such as every agent's `-agent` session, are one group;
  `list` shows each one's `group`. tmux refuses `move-window` between them,
  so a `move` to another session of the group runs inside the source session
  and lands at that index in all of them. A `link` into the group is refused,
  because the window is already there. Moving a grouped window out of the
  group takes it out of every session of the group, and an attached session
  left empty needs `confirmDestruction`.
- **A read that catches tmux mid-change is read again**, after 25, 50 and
  100 ms. A pane listed while tmux is still starting it has no pid yet, and its
  row is short; the error names the row if it persists.
- **Every call re-reads tmux and checks the effect**: the name reads back, a
  moved pane keeps its id and pid, a window emptied by `join` or `kill` is
  gone, the focus did not move. A check that fails is an error, never a quiet
  success. `notes` says when a window is linked into other sessions, so a
  change made through one session is seen in the others.
- **Out of scope:** running commands or typing into panes (`send`, `send-keys`,
  `run`, `respawn`). New sessions, windows and panes start tmux's default shell.

```sh
tmux-control pane join --pane %5 --to-window @2 --direction horizontal
tmux-control window move --window @7 --to-session presentation --index 3
tmux-control window select-layout --window @2 --layout even-vertical
```

### Plan, then apply: `plan_tmux_change`, `apply_tmux_layout`

The same shape as browser-tab's `plan_tab_change` / `apply_tab_layout`. The one
operation today is **gather**: move the last pane of each selected window into
a target window. The preview lists every effect with its preconditions,
including the one nobody asked for: a window whose only pane moves out
disappears, from every session it was linked into (`windowRemoved`). And a
session whose last window goes is destroyed by tmux (`sessionRemoved`); a
session that still shows another window, even a linked one, survives. Each
effect carries its risk class. `sessionRemoved` is destructive when a client
is attached to that session, because tmux would detach or switch it, and
`apply_tmux_layout` refuses destructive plans. Because the staleness token
ignores clients, apply also re-reads attachment before any pane moves: if a
client has attached to a session the plan will remove, the plan has become
destructive and apply refuses it; preview again.

Each plan carries a staleness token, `'<bootId>:<revision>'`: the tmux server's
pid and start time, and a hash of which panes sit in which windows in which
sessions. Compare it by equality only. If anyone changes that structure between
plan and apply (a split, a moved pane), apply refuses the plan and touches
nothing; plan again. Renames, focus changes and resizes do not make a plan
stale. With no daemon, a plan waits in an owner-only file under
`$TMPDIR/tmux-control-plans-<uid>` (`MCP_PLAN_DIR`) for ten minutes
(`MCP_PLAN_TTL_MS`), and is single-use. That directory must be a real
directory (not a symlink) owned by you with mode 700, or plan and apply refuse
to use it and name it, so another account on a shared tmpdir cannot plant or
read plans.

```sh
tmux-control --json plan --target @1 --windows @4 @7      # -> planId, effects, notes
tmux-control apply --plan <planId>
```

### What it is for

The server sends a short scope statement in its `initialize` result
(`src/server-instructions.ts`), so a connecting agent learns before its first
call that this tool shows and organises tmux, and does not drive the programs
inside it. `src/server-instructions.contract.test.ts` connects a real client
and checks the statement arrives.

## The skill comes with the server

The MCP server offers its own skill, `tmux-control`, from repo-root
`skills/tmux-control/`. Claude Code 2.1.331 or later lists it as
`<server name>:tmux-control`; `/mcp` then shows `Protocol: 2026-07-28` and `1 skill`.
Clients that cannot load served skills (Codex, Cursor, Grok on 2026-12-14) and
older clients use the tools as before.

- The build copies the folder to `dist/skills/`. Edits need a rebuild and a
  server restart.
- A `SKILL.md` whose frontmatter does not parse is skipped with only a warning.
  `tests/skills.test.ts` fails if that happens to ours.
- Point clients at `dist/cli.js mcp`. Claude Code waits about 3 s for a server,
  then falls back to the old protocol, which has no skills.
- `MCP_DISABLE_SKILLS=1` turns it off.

## Adding a tool

1. Copy `src/tools/noop.ts` to `src/tools/<your-tool>.ts`.
2. Define Zod input/output schemas (in `@george43g/shared-types` if you want to mirror in Rust, else inline in the tool file).
3. Register the new tool in `src/tools/registry.ts`.
4. Add an integration test in `tests/integration.test.ts`.
5. If the tool affects process lifecycle, add a case in `scripts/stress-mcp.ts`.

The dispatcher already wires `withTimeout`, `perf` spans, abort propagation, structured error wrapping, and structuredContent return — your handler just needs to be a pure `(input, signal) => output` async function.

Arguments are strict: the registry is built with `strictArgs: true`, so a call that names an argument the tool's input schema does not declare is refused before the handler runs, with a "did you mean" hint for a near miss (`unknown argument uper; did you mean upper?`). Declare every argument a caller may send.

## Secrets

`@george43g/secret-store` resolves a secret through one ordered chain, most explicit first: **env var → `.env` file → OS keychain → external command** (the last is opt-in via `SECRET_STORE_EXEC_BIN`/`_ARGS`). It contains no vault code and never will — pulling a secret *out of* 1Password/Vault/AWS SM is a secret manager's job, and keeping that boundary is what stops vault credentials reaching every tool's dependency tree.

HTTP mode's bearer token is the worked example (`src/commands/http.ts`). `MCP_HTTP_TOKEN` is still checked first, so exporting it behaves exactly as before; the rest of the chain only adds places to look when it is unset. Reads degrade to `null`, so a container that only ever sees env vars pays nothing for the layers beneath.

To use it for your own tool's secrets:

```ts
import { resolveSecret } from "@george43g/secret-store";

const found = await resolveSecret({ toolPrefix: "tmux-control", name: "api_key" });
// → { value, source } | null — looks for TMUX_CONTROL_API_KEY, then .env, then the keychain
```

## Logging

Logs go through `@george43g/robustness` — never `console.log`, which would
corrupt the JSON-RPC stream once the stdio transport is open.

In **stdio mode** the server calls `setStderrMirror(true)`, so info/warn/error
lines are mirrored to stderr and your MCP host (Claude Desktop, Cursor, …)
surfaces them in its own connection log. That is the difference between "the
server just stopped" and an actual error message. The mirror is deliberately
NOT enabled in HTTP or TUI mode: the TUI renders to the same terminal and stray
stderr writes would garble it.

Useful knobs, all read at call time so CLI flags still reach them:

| Variable | Effect |
|---|---|
| `MCP_LOG_TO_FILE=0` | Stop writing NDJSON to disk. Set this if your users should not accumulate `$TMPDIR` logs. |
| `MCP_LOG_REDACT=0` | Disable redaction. On by default: phone numbers and secret-shaped strings are rewritten before any sink sees them. |
| `MCP_LOG_DIR` | Where NDJSON files go (default `$TMPDIR/<tool>/`, 10MB rotation). |

### Log branding happens on import, not at startup

`src/log-brand.ts` calls `setLogFilePrefix()` as a **module-scope side effect**,
and every process entry point (`src/cli.ts`, `src/index.ts`, `src/tui/index.tsx`)
imports it **first**, above any import that can log.

This is not stylistic. The logger fixes its file path at the **first write**, not
at configuration time, and derives the directory from whatever prefix is set at
that instant. Branding from inside a function is therefore correct only by call
ordering: anything that logs earlier wins the directory for the whole process,
and the logs still work — they are just in the wrong place, silently.

**If you add an entry point, import `./log-brand.js` first.** If you rename the
package, nothing needs changing; the slug is derived from `APP_NAME`.

Two caveats worth knowing before you rely on the directory name:

- `MCP_LOG_PREFIX` moves the whole **directory**, not just the filename, because
  the directory is `join(tmpdir(), prefix)`.
- A dependency that pulls in its own copy of `@george43g/robustness` gets its own
  module-scope logger state, and this app cannot brand it. If you see records
  under `$TMPDIR/mcp/` that you expected here, that is the cause — check whether
  the kit resolves the same physical copy your app does.

The equivalent programmatic setters (`setFileLogging`, `setLogRedaction`,
`setStderrMirror`) take precedence over the environment.

### Process markers — telling a clean exit from a crash

Every run — stdio or HTTP — writes two markers, and `AGENTS.md` states the rule
that depends on them: **a log file without a `shutdown` line means the process
crashed.**

```json
{"msg":"startup","data":{"pid":75652,"entrypoint":"tmux-control-mcp"}}
{"msg":"shutdown","data":{"pid":75652,"reason":"stdin_eof","uptime_s":41}}
```

`reason` names *why*, not merely *that*: `stdin_eof` (the MCP host disconnected —
the most common exit of all), `signal:SIGTERM`, `watchdog:rss_exceeded`,
`uncaught_exception`, or `normal`. A supervisor respawn and a crash loop look
identical without it.

Two caveats worth knowing:

- **The HTTP path was the exception until recently.** `runHttpMcp` registered
  `handle.close()` as a cleanup but never called `installShutdownHandlers()`, so
  nothing trapped a signal, the cleanup could not run, and no markers were
  written: a `SIGTERM` terminated the process at status 143 with in-flight
  requests dropped and a log indistinguishable from a crash. It now installs the
  handlers and writes both markers, and a `SIGTERM` exits 0:

  ```json
  {"msg":"startup","data":{"pid":85509,"entrypoint":"@george43g/tmux-control-mcp"}}
  {"msg":"shutdown: signal_received","data":{"signal":"SIGTERM"}}
  {"msg":"shutdown","data":{"pid":85509,"reason":"signal:SIGTERM","uptime_s":4}}
  ```

  If you scaffolded before this, add `installShutdownHandlers()` to
  `runHttpMcp` — `tests/http-lifecycle.test.ts` is the check.
- The rule above was **false before this was added**: `logStartup` shipped
  without its counterpart, so every clean exit looked like a crash. If you
  scaffolded before then, check that `startStdio` registers the marker.

#### The dev proxy manufactured false crashes, and your config may still

`scripts/mcp-dev-proxy.ts` restarts the server on every source change by
sending it `SIGTERM`. It used to launch it through `node_modules/.bin/tsx` —
which is a **supervisor, not a runner**: it runs your code as a grandchild and
relays signals on a 30ms IPC-ack budget, then `SIGKILL`s it when the ack is
late. A server mid-request is exactly the child whose ack is late, and a
`SIGKILL`ed process writes no `shutdown` marker. So a routine save produced a
log file that, by the rule above, reads as a crash.

Killing the process *group* does not help: the wrapper is in the same group and
escalates anyway.

The proxy now builds the command itself — `node --import <tsx loader> <entry>`,
one process — and takes only the entry from you:

```json
"env": { "MCP_DEV": "1", "MCP_DEV_ENTRY": "apps/tmux-control-mcp/src/index.ts" }
```

**If you scaffolded before this, check your MCP host config for an explicit
`MCP_DEV_CMD`.** An override beats the safer default by construction, so a repo
that pins `"MCP_DEV_CMD": "pnpm tsx …"` in `.mcp.json`, `.codex/config.toml` or
a generated `opencode.json` stays exactly as broken while looking fixed.
Replace it with `MCP_DEV_ENTRY` and regenerate any derived config. The proxy
prints a warning on startup when it sees a `tsx`-shaped override, so you do not
have to remember to look.

`MCP_DEV_CMD` still works as a full command override — you then own the hazard.

### The watchdog: enforcing on stdio, observe-only on HTTP

stdio serves one client and can safely self-kill on event-loop lag or memory
growth. An HTTP server is shared, and the decision to restart it belongs to
whatever supervises it — so `runHttpMcp` installs the watchdog with a hook that
withholds the kill:

```ts
installWatchdog({ onBreach: () => "observe" });
```

It samples and logs exactly as it does on stdio; only the kill is withheld. The
same `MCP_MAX_RSS_MB=50` that makes the stdio server exit 1 leaves the HTTP
server serving:

```
[warn] watchdog_breach_observed: rss_exceeded {"rss_mb":101.4,"threshold_mb":50}
[warn] watchdog_breach_observed: rss_exceeded {"rss_mb":101.4,"threshold_mb":50}
```

**To enforce it, delete the `onBreach` line** in `src/commands/http.ts`. The
watchdog then behaves as it does on stdio — `watchdog_kill: <reason>`, a 5s
force-exit net, then `shutdown(1)`. Do that only if something will restart the
process; a shared server that exits and stays down is worse than a slow one.
Per-condition policy is a verdict, not a flag, so you can enforce some and
observe others:

```ts
installWatchdog({ onBreach: ({ reason }) => (reason === "rss_exceeded" ? "observe" : "kill") });
```

**Know the log volume before you deploy it.** An observed breach is *not*
latched — it logs one `warn` line per breaching sample, for as long as the
breach lasts:

| Condition | Sample interval | Lines/day while breaching |
|---|---|---|
| `event_loop_blocked`, `event_loop_sustained_lag` | `MCP_EVENT_LOOP_SAMPLE_MS`, default 5s | ~17,300 (~4MB) |
| `rss_exceeded`, `memory_leak_suspected` | `MCP_MEMORY_SAMPLE_MS`, default 60s | ~1,440 (~215KB) |
| `idle_restart` (only with `MCP_IDLE_RESTART=1`) | `MCP_IDLE_CHECK_MS`, default 10min | ~144 |

That is deliberate: the values change between lines, so a latch would throw away
the trend you need to tell "leaking" from "plateaued". If it is too much for
your deployment, widen the sample interval, raise the threshold, set
`MCP_LOG_TO_FILE=0`, or point `MCP_LOG_DIR` at a location your platform rotates
**and reaps** — the logger rotates at 10MB by opening a new file and never
deletes the old ones.

## Removing surfaces

- **Drop HTTP support**: delete the `http` subcommand from `src/cli.ts`, the `--http` branch from `src/index.ts`, and case #9 from `scripts/stress-mcp.ts`. Remove `MCP_HTTP_TOKEN` from `.env.example`. If nothing else in your tool resolves a secret, drop `@george43g/secret-store` from `package.json` too.
- **Drop TUI support**: delete `src/tui/`, the `tui` subcommand from `src/cli.ts`, the `tmux-control-tui` bin entry from `package.json`, and the TUI entry from `vite.config.ts` `lib.entry`.
- **Drop Rust acceleration**: delete `apps/rust-accel/`, the `src/native-bridge.ts` file, and the `tryLoadNative()` call in `src/tools/noop.ts`.
- **Drop `get_logs`**: delete `src/tools/get-logs.ts` and remove it from the registry.

## Dev-only tools are gated on the call path

`get_logs` is registered `devOnly`, so it is filtered out of `tools/list` unless
`MCP_DEV` is set. **That filter is cosmetic on its own** — a client that already
knows the name can still call it. The gate that actually stops the call is the
`devOnlyEnabled` predicate passed to `buildDispatcher()` in `src/dispatcher.ts`:

```ts
buildDispatcher({ registry, /* … */ devOnlyEnabled: devModeEnabled });
```

Without it, a `devOnly` tool is hidden **and callable**, and nothing fails —
no type error, no test failure; the tool simply answers. With it, calling
`get_logs` by name with `MCP_DEV` unset returns `Unknown tool name`, which is the
behaviour you want: a dev-only tool that is not enabled must be indistinguishable
from one that does not exist.

**If you add your own `devOnly` tool, you inherit this — do not remove the
predicate.**

## Shell completions

Bash/zsh/fish completions + manpage + per-subcommand markdown docs are generated from `.usage.kdl` via `usage(1)`. The scaffold ships the spec, a generated baseline using the clone's real bin name, regeneration tasks, and a byte-level freshness check.

The intended workflow is: edit `.usage.kdl`, regenerate, review the diff, and commit the spec and artifacts together. CI's `pnpm check:usage` step (and the matching `cli-artifacts-drift` workflow on the scaffolder side) fails any edit that changes `.usage.kdl` without a matching regeneration.

Update flow:

```bash
mise install                                  # one-time: installs pinned usage(1)
pnpm artifacts                                # regenerate completions/ + man/ + docs/cli/
pnpm check:usage                              # byte-check the committed baseline
git add .usage.kdl completions man docs/cli
pnpm completions:install                      # auto-detect $SHELL and install into the right path
```

`pnpm check:usage` and CI enforce freshness from the initial scaffold onward.

`completions:install` (script: `scripts/install-completions.sh`) handles the well-known locations for each shell:

| Shell | Default install path |
|-------|----------------------|
| bash  | `~/.local/share/bash-completion/completions/tmux-control` (XDG) or `~/.bash_completion.d/tmux-control` |
| zsh   | `${ZDOTDIR:-~}/.zsh/completion/_tmux-control` |
| fish  | `~/.config/fish/completions/tmux-control.fish` |

CI gate `scripts/check-usage-freshness.mjs` (`pnpm check:usage`) fails the build if `.usage.kdl` was edited without regenerating the artifacts.

## Install in Claude Desktop (.mcpb bundle)

Claude Desktop loads MCP servers from `.mcpb` bundles — zip archives with a `manifest.json` + the runtime files. Build one with:

```bash
pnpm pack:mcpb         # runs `pnpm build` then bundles into tmux-control-mcp-<version>.mcpb
```

The output `.mcpb` drops into Claude Desktop via drag-and-drop (or **Settings → Extensions → Install from file**). Claude reads `manifest.json` (MCPB spec v0.3), spawns `node ${__dirname}/dist/index.js` for stdio transport, and surfaces this server's tools + resources in the catalogue.

The shipping manifest lives at `manifest.json` and pins:

- `manifest_version: "0.3"` — MCPB spec pin
- `server.type: "node"`, `entry_point: dist/index.js`
- `compatibility.platforms: ["darwin", "linux", "win32"]`
- `compatibility.runtimes.node: ">=24.0.0"`

To customize: edit `manifest.json` (e.g. add a `icon` field, update the description) — the build script reads it verbatim and only overrides `version` from `package.json`.

See `../../docs/ARCHITECTURE.md` for the full package map.
