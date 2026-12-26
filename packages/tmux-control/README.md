# tmux-control application library

Phase 3 / M2 and Phase 4 / M3 are read-only slices. `adapter/read.ts` is the sole tmux process boundary. It passes argv arrays to `tmux`, asks for `-F` rows, and parses them into a snapshot. The model distinguishes a session's window **slot** (`$session:@window`) from the underlying window (`@window`), because one window can be linked into several sessions. Panes belong to the underlying window and appear once in the snapshot.

`makeTmuxDomain(snapshot)` binds this model to `@george43g/control-language`. M3 chose the slot-as-entity candidate: each slot has one session parent and one sibling run, while a shared window remains a separate global object with no session parent. Global window objects are ordered by numeric `@id`, independent of which linked session tmux lists first; their panes follow that object order. Session window order is available through slots only. All 17 selector kinds pass M1's conformance suite on captured real `-F` output; linked-window and session-group tests cover the four sibling-dependent kinds. The resolver algorithm remains unchanged. The core's unused `occurrenceId` and constant `projectionId` metadata were removed because stable slot keys now identify each ordered appearance.

`previewSplitImpact(snapshot, slotKey)` names every other slot that shares the window. For example, splitting through `presentation` also changes window `@N` as seen in `claude`, because both slots contain the same window and panes. This is a read-only impact description for M3's acceptance case; the effectful split verb and planner belong to later phases.

The adapter compares server identity, session rows, client rows and structural window/pane rows across two reads. It rejects a concurrent structural change and validates every session, slot, window, pane and client reference before returning. This is a best-effort read boundary; M5 will add the snapshot token used to refuse a stale *apply*. A read that catches tmux mid-change is read again after 25, 50 and 100 ms: either the structure moved between the two passes, or a row has the wrong field count (`TmuxRowError`, which names the row). The second is real: a pane listed while tmux is still starting it has no pid or size yet (`@2|%2|0|host|sleep|/path|`). After the last pause the read fails as `snapshot-changed`.

Each session records its `group` when it has one (`#{session_group}`). Captured rows from before that field still parse.

The `project` predicate field is the nearest Git checkout's repository name. For a linked worktree, the adapter follows the `.git` pointer to the common repository directory, so a pane in `tmux-m2` still reports `browser-tab-mcp`. If no Git checkout exists, the field is absent.

Existing tmux libraries and MCP servers were evaluated in the approved plan's §13. `libtmux` is the closest TypeScript library; this slice uses direct `-F` reads because its purpose is to prove this repo's existing selection core over a small, inspectable tmux model, without adopting another tool's object identity or 45-tool surface. M3 added no dependency: tmux itself supplies linked-window and session-group identities, and the existing control-language resolver already handles distinct slot keys.

## Terminal map (plan §1b, BACKLOG B38)

`readTmuxTerminalMap(snapshot, options)` maps each client to its terminal app and OS window, and each pane to its shell and foreground process. It is read-only. `adapter/processes.ts` is the `ps` boundary. Its `ps` and `tmux` runners are injectable, so `processes.test.ts` runs on fakes. The rules in `terminal-map.ts` are pure:

- **Terminal app:** walk the client's `ps` parent chain to the nearest top-level `X.app/Contents/MacOS/*` executable. A helper bundle nested inside another app is skipped.
- **Foreground:** the shell row's `tpgid` names the tty's foreground group. Its leader (or its oldest member, if the leader exited) is the program. The answer is null when that group is the shell's own.
- **OS window (option A):** the terminal pid's CoreGraphics windows, normal-sized (`MIN_WINDOW_SIDE`) and at layer 0. One window is the answer. With several, a unique exact match against the title tmux renders for that client decides. Otherwise the result is null with a reason.

The window list is injected (`osWindows`), so the package has no native dependency. tmux-control-mcp passes rust-accel's `listCgWindowsOfPid`.

## Organising verbs (plan §5, Phase 5)

`verbs.ts` holds the effectful half: session (`new`, `rename`, `kill`), window (`new`, `rename`, `kill`, `move`, `link`, `unlink`, `swap`, `select-layout`) and pane (`split`, `kill`, `join`, `break`, `swap`, `resize`, `title`) verbs, one-to-one with tmux. `targets.ts` resolves a caller's id or exact name against a fresh snapshot before anything runs, and each verb re-reads tmux afterwards and reports a disagreement as an error instead of claiming success.

- **`-d` by default** on every verb that would otherwise move a client's view, so an agent never yanks George's screen.
- **Literal text.** tmux expands formats in names, titles and start directories (`#{…}`, and `#(…)` runs a command), so caller text is escaped before it reaches tmux. `break-pane -n` does not expand and is passed as given. A trailing `;` in any argument is a tmux command separator (tmux(1), PARSING SYNTAX), so it is sent as `\;`, which tmux stores as `;`.
- **Sessions in one group share every window.** tmux refuses `move-window` between them. A `move` to another session of the source's group runs inside the source session, so the window lands at that index in all of them, and the notes say so. A `link` into the group is refused, because the window is already shown there. Moving a grouped window to an outside session takes it out of every session of the group, and the removal guard counts all of them.
- **Kill needs `confirmDestruction: true`.** Without it the verb refuses and lists the panes it would end with their current commands; panes in a window still linked into another session are not counted, since they keep running.
- **Sessions a verb would destroy.** tmux destroys a session left with no slot. `move` and `unlink` of its last slot, and `join` or `break` of a window's only pane, can do that; with a client attached to the session the verb is refused (`TmuxSessionRemovalConfirmationError`, naming the session and its clients) unless `confirmDestruction: true`. Without a client it runs, notes `sessionRemoved` and checks the session is gone.
- **No command execution.** There is no `send`, `send-keys`, `run` or `respawn` (scope ruling in the plan's STATUS block).

## Gather plan and apply (M4, M5)

`planGather(snapshot, request)` previews moving the last pane of each selected window into a target window. The plan lists each effect with its preconditions, including a `windowRemoved` effect for every window the move empties, a `sessionRemoved` effect for every session left with no slot (tmux destroys it; a session with another slot, linked or not, survives), and the other sessions that see a linked window change. Each effect carries its risk class from `TMUX_EFFECT_RISK`: `sessionRemoved` is destructive when a client is attached, since tmux would detach or switch it. `applyGather` refuses with `TmuxPlanStaleError` when the plan's token no longer matches, runs `join-pane -d`, then re-reads tmux and checks every moved pane's id and pid and every declared removal, window and session. The token ignores clients, so before any join `applyGather` also re-reads attachment for every session the plan removes, and refuses with `TmuxPlanBecameDestructiveError` if a client has attached since the preview.

`snapshotToken(snapshot)` is `'<server pid+start time>:<structure hash>'`. It changes when panes, windows, slots or sessions are added, removed or moved, and ignores names, focus and sizes, so ordinary work does not invalidate every plan. Equality is the only comparison.

## Test servers

`startTestServer(prefix)` starts a private server on a unique `-L` socket, and `killPrivateServer(socket)` stops it and removes the socket file tmux leaves behind. It refuses the `default` socket and any name containing `/`. Tests never touch the user's own tmux server: the first test server clears the process's `TMUX` and `TMUX_PANE` and points `TMUX_TMPDIR` at a private directory, so a call that forgets `-L` finds no server at all. The directory goes with the last server. Panes run `/bin/sh`, not the user's shell.
