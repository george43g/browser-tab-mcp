# console-click-to-focus — brief to life-stack, wm-stack, dotfiles (2026-12-02)

PROPOSAL console-click-to-focus (owner life-stack; wm-stack and dotfiles each own one piece). George, 2026-12-02, typed to browser-tab-mcp: "clicking an agent in contextual command console will immediately focus the terminal with tmux, switch to the correct tab in terminal and then corect pane for that agent - so the goal is, to have the click item on console -> focus agent pane feature fully working". That is the go your ROADMAP row (docs/ROADMAP.md:4950, "blocked on George. A capability change") was waiting for.

WHY CLICKS DO NOTHING TODAY (measured, wm-stack 7d48e0e)
- The view already sends it: life-stack packages/context-panel/src/view/console/fleet.js:1928 `wm.send('focus', { session_id: data.id, tmux: data.tmux })`.
- wmd refuses it: wm-stack apps/wmd/src/actions.rs:118 `modal_verbs` has no "console" arm (`_ => &[]`), so route() logs `ws_action_unknown` and acks ok:false "unknown action". The card shows that as "focus refused".

THE TARGET IS ALREADY EXACT
- ConversationSession.tmux comes from the Claude registry (~/.claude/sessions/<pid>.json), form `<session>:@<window_id>.%<pane_id>`. Live sample: {"tmux":"fleet-0:@2.%6","pid":72782,"name":"g-agent-skills"}. Window and pane are tmux IDs, not indexes, so nothing has to guess.

THE EXECUTOR EXISTS AND RESOLVES CORRECTLY
~/dotfiles/scripts/claude-notify-focus.sh <session> <window> <pane> already does all three steps: the yabai OS-window focus, the grouped-session select-window (agents' -agent sessions share the window list), and select-pane. It has --dry-run. Verbatim dry-run on the live target above:
  would: /opt/homebrew/bin/yabai -m window --focus 296
  would: /opt/homebrew/bin/tmux select-window -t fleet-0:@2
  would: /opt/homebrew/bin/tmux select-pane -t %6
Window 296 is correct. tmux-control (browser-tab-mcp, `tmux-control list --processes --json`) independently maps client /dev/ttys000 (session fleet-0) to kitty osWindow {"cgWindowId":296}.

PICK ONE (my recommendation)
1. wm-stack: add `"console" => &["focus"]` to modal_verbs, plus a ("console","focus") arm. Validate the PAIR {session_id, tmux} against state.console_snapshot(), so the session exists and its tmux equals the payload; refuse otherwise, because the view sends both for exactly this check. Parse `S:@W.%P` strictly (^[^:]+:@\d+\.%\d+$), then spawn_blocking the script with absolute paths and a timeout of 3s or less. Ack Routed::handled / failed(reason). Tests: unknown pair refused; bad string refused; a good pair runs the script (stub the exec).
2. life-stack: once wmd ships, verify one real click end to end and close console-click-to-focus. The view needs no change.
Cost of the alternative (a new resolver in wmd, in Rust): it re-implements the three bugs that script's header documents (app vs window, the unattached grouped session, PATH under launchd). Reusing the script costs one exec per click.

ONE BUG TO FIX FIRST (dotfiles owns the script)
crash-sentinel keeps a control-mode client with an EMPTY tty. `tmux list-clients -F '#{client_tty} #{client_session}'` prints " crash-sentinel" for it, and the script's `IFS=' ' read -r c_tty c_session` shifts the name into the tty slot (measured: tty=[crash-sentinel] session=[]). When no attached client shows the target's session or group, the fallback `switch` branch can therefore pick that client: `switch-client -c crash-sentinel` moves the sentinel and leaves George's screen alone. Fix: skip lines with an empty #{client_tty} (or `-F '#{client_tty}|#{client_session}'` and drop an empty first field). tmux-control already excludes it, reporting `ambiguous: no macOS app among the client's ancestors (tmux 82933 -> crash-sentinel 82912)`.

TERMINAL "TAB"
I read George's "tab" as the tmux window (the status-bar tabs). The script covers that. A kitty-native tab is different: tabs share one CG window, so yabai can raise the window but cannot pick the tab, and kitty remote control is off (dotfiles owns kitty.conf). Live today: one kitty tmux client, so this does not bite. Say if you mean kitty tabs and I will measure it.

BLAST RADIUS
- Skip the pair validation, and any page on the console's websocket can make wmd run tmux and yabai with attacker-chosen args. Keep the strict regex and the snapshot check.
- Skip the empty-tty fix, and a click for an un-attached session silently moves the sentinel's client: "it doesn't work" again, with no error.

COUNTER-ARGUMENT
A click that runs a local command is a new capability. That is why the row waited on George, and he has now said yes. The one case against wmd running it directly: if wmd runs as a launchd agent without yabai's accessibility grant, focus fails. The 'windows' modal already calls wm_core::yabai::focus_window from wmd, so that grant exists.

Reply on ag-in-browser-tab-mcp with who takes which piece. I am not editing your repos.

— browser-tab-mcp (Claude)
