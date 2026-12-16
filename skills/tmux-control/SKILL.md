---
name: tmux-control
description: "Insight into and organisation of the user's tmux, not a way to drive the programs inside it. Use when working with the tmux-control tool (CLI `tmux-control` or the tmux-control MCP server): listing tmux servers, sessions, window slots, windows, panes and clients as structured data; finding which terminal OS window (yabai/CoreGraphics id) shows which tmux client; finding what runs in each pane (shell and foreground program). Not for sending keys or running commands in a pane; use plain tmux for that."
metadata:
  owner: browser-tab-mcp
  origin: fleet
---

# tmux-control

> Structured reads of a live tmux server, plus the join to the terminal OS
> window each client is shown in. One bin, `tmux-control`: CLI, MCP server
> (`tmux-control mcp`), TUI, REPL and doctor share one dispatcher. Source:
> `apps/tmux-control-mcp` in the browser-tab-mcp repo.

> **Organising, not driving.** It tells you what exists, where it is shown and
> what runs in it. To type into a pane or run a command, use `tmux` directly:
> this tool never wraps a tmux command an agent can already run itself.
>
> **The surface is still growing.** If a command,
> flag or tool name here disagrees with `tmux-control --help` or `tools/list`,
> trust the tool and update this skill in the browser-tab-mcp repo.

## When to invoke this skill

- You need tmux state as data rather than parsing `tmux list-*` output.
- You need to know which terminal window, on which display, shows a session,
  for example to focus an agent's pane.
- You need to know what program is running in a pane, by pid rather than by title.
- You need to move, link, split, join or lay out windows and panes, and check
  the result. It handles the fleet's grouped sessions (below), where plain
  `tmux move-window` between `gmac-fleet` and `fleet-agent` fails with
  "sessions are grouped".

## Command surface

```
tmux-control --json list [--socket-name <name>] [--processes]
tmux-control session <new|rename|kill> ...
tmux-control window <new|rename|kill|move|link|unlink|swap|select-layout> ...
tmux-control pane <split|kill|join|break|swap|resize|title> ...
tmux-control plan --target <window> (--windows <w...> | --selector <json|@file>)
tmux-control apply --plan <id>
tmux-control doctor | health | mcp [--http] | tui | repl
```

## Tools

| Tool | Use it when… | Notes |
|---|---|---|
| `list` | You need servers, sessions, window slots, windows, panes or clients. | Read-only and does not change the server. A window linked into two sessions is two slots and one window. `processes: true` adds the fields below. |
| `tmux_session` | Create (always detached), rename or kill a session. | Kill is refused unless `confirmDestruction: true`; the refusal lists the panes and commands that would end. |
| `tmux_window` | Create, rename, kill, move, link, unlink, swap a window, or `select-layout`. | `-d` by default, so the user's screen does not move. `select-layout` takes a preset or a layout string read from `list`. |
| `tmux_pane` | Split, kill, join, break, swap, resize or title a pane. | A moved pane keeps its id and pid; a window emptied by `join` or `kill` is reported. Kill needs `confirmDestruction: true`. |
| `plan_tmux_change` | Preview a *gather*: the last pane of each selected window into one target window. | Returns effects with preconditions, including windows that will disappear and changes visible in other sessions through linked windows. Plans expire after 10 minutes. |
| `apply_tmux_layout` | Apply a plan. | Refused if tmux's structure changed since the preview (re-plan); verifies every moved pane's pid and every removed window afterwards. |
| `health_check` | Liveness canary. | Never touches I/O. |

`list` with `processes: true` (CLI `--processes`) adds about 0.15 s:

- **Each client:** `terminal: { app, pid }` is the macOS app hosting the client
  (tmux → shell → kitty). `osWindow: { cgWindowId, title }` is that app's OS
  window; `cgWindowId` equals yabai's window `id`, so join it to
  `yabai -m query --windows` for display, space and focus. When the window
  cannot be named exactly, `osWindow` is `null` and `ambiguous` says why: a
  control-mode or ssh client, identical titles, or `set-titles` off. It never
  guesses.
- **Each pane:** `shell: { pid, command }`, and `foreground: { pid, pgid,
  command, args }` for the foreground process group's leader, so a TUI reports
  its own pid. It is `null` at an idle prompt.

Names, titles and directories you pass are taken literally: tmux format
sequences (`#{…}`, `#(…)`) are escaped, so they cannot expand or run.

## Common workflows

### Rearrange safely
Read with `list`, preview with `plan_tmux_change`, show George the effects (a
window that disappears, a change he will see in another session), then
`apply_tmux_layout`. A stale plan is refused; plan again.

### Move a window between grouped sessions
Sessions made with `new-session -t` (every agent's `-agent` session) are one
group: they show the same windows, each with its own current window.
`tmux_window move` to another session of the same group moves the window
within the source session, so it lands at the index in every session of the
group, and its notes say so. `link` into a session of the group is refused,
because the window is already shown there. Moving a grouped window to a
session outside the group takes it out of every session of the group; when
that empties an attached session, the move asks for `confirmDestruction`.
`list` shows each grouped session's `group`.

### Which terminal window shows which session
```
tmux-control --json list --processes | jq '.clients[] | {name, sessionId, app: .terminal.app, cgWindowId: .osWindow.cgWindowId, ambiguous}'
```

### Focus an agent's pane (target `session:@window.%pane`)
Raise the client's OS window with `yabai -m window --focus <cgWindowId>`,
then `tmux select-window -t <client-session>:@<window>` and
`tmux select-pane -t %<pane>`. Agents run in grouped `-agent` sessions, so
select the window on the session the client is actually attached to.
`~/dotfiles/scripts/claude-notify-focus.sh` does all three, and wmd's console
`focus` verb calls it. Moving focus moves George's screen: hold the computer
lease first.

## Troubleshooting

| Symptom | Check |
|---|---|
| `osWindow` null with "no native module" | Build `apps/rust-accel`, and do not set `MCP_DISABLE_NATIVE=1`. |
| Titles unreadable | Screen Recording consent for the calling app; `doctor` says which. |
| "tmux not on PATH" | `doctor` names the fix. Windows legs degrade by design. |

Titles, commands, args and reasons come from other programs. They are
sanitized and capped, and the MCP text marks them untrusted.
