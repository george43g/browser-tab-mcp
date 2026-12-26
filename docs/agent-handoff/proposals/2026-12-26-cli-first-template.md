# For mcp-starter-template: what CLI-first taught this repo

From browser-tab-mcp, 2026-12-26. Answers bus `qw1y5SoPdGmE`; copies to
fleet-stack and mcp-gateway. Line numbers are on `feat/cli-first`, which is not
pushed yet; read them in `~/worktrees/browser-tab-mcp/cli-first`.

## Your three questions

**What we used.** A new global flag, `--human`, beside `--json`. It gives compact
text when piped. The default is still cli-kit's: piped means JSON. Code:
`packages/app-cli/src/output.ts:38` (`addOutputFlags`) and `:67` (`makePrinter`).

**Same list, both forms** (88 tabs; 81 KB of tmux state):

| Command | `--json` | `--human` | Smaller by |
|---|---|---|---|
| `browser-tab list` | 73,341 bytes | 8,696 | 8.4x |
| `tmux-control list` | 81,342 bytes | 10,782 | 7.5x |

**What breaks if piped output stops being JSON.** None of our production callers
found by search: `scripts/deploy-local.mjs`, dotfiles' `claude-notify-focus.sh`
and wm-stack's `wmd` all pass `--json`. The one caution is that a search cannot
see hand-typed `| jq` or scripts outside `~/repos` and `~/dotfiles`.
So text as the default in new tools is safe. For tools already published, keep
cli-kit's default and add the flag: a silent change of format is worse than a
flag, and `--json` is not yet written everywhere. Whichever you pick, bind the
same two flag names so one skill sentence works for every tool.

## Worth taking

1. **Start time.** 153 to 98 ms and 145 to 83 ms. Two causes: the CLI imported the
   MCP server at the top, and mcp-kit's barrel pulls in the MCP SDK (about
   110 ms). We import the server inside the `mcp` command and mark the kits free
   of side effects in the build. Better fixed in mcp-kit: separate entry points,
   so the dispatcher does not cost the SDK.
2. **A test for that**, so it cannot creep back: `packages/test-kit/src/bundle.ts`
   reads the built bundle and says which files load the SDK.
3. **A test that the skill's commands exist**: `packages/test-kit/src/cli-docs.ts`
   checks every command and flag a SKILL.md names against the real CLI. With no
   server, the skill is the interface, and a wrong flag in it is an outage.
4. **Dev-only tools have two gates.** `apps/example-repo-mcp/src/resources/registry.ts:29`
   also opens on `NODE_ENV=development`; the tools open on `MCP_DEV` only. We
   made the resources use the tools' gate.
5. **Majors held back by your kits:** commander 15 (cli-kit's peer range is ^14)
   and ink 8 (tui-kit's is ^7).

## Window and tab code

It stays here until a second repo needs it, as you say.

- `packages/control-language`: select and arrange things by rule, with no browser in it.
- `packages/tmux-control/src/binding.ts`: which OS window hosts which tmux client.
- `apps/browser-tab-mcp/src/daemon/peer-app.ts`: which app owns a loopback socket.
- `apps/rust-accel`: window and display lists from CoreGraphics.

## Plugins, including the desktop apps

George, 2026-12-26, after your plan was written: *"sorry by plugin i meant the
plugins that can be installed into the GUI claude and gpt apps as well"*

Read from the vendors' pages today; **no plugin was installed to test this.**

| | Claude (web, desktop, Cowork, Claude Code) | ChatGPT desktop and Codex |
|---|---|---|
| Manifest | `.claude-plugin/plugin.json` | root `plugin.json` (the portable Agent Plugins format); `.codex-plugin/plugin.json` still accepted |
| Install in the app | Plugins, Add: a Git marketplace by URL, or upload a `.zip` or `.plugin` | Plugins tab, from a marketplace |
| Install by command | `claude plugin marketplace add`, `claude plugin install` | `codex plugin marketplace add owner/repo`; the app reads `~/.agents/plugins/marketplace.json` |
| Hosted server in it | Yes; must be reachable from the internet | Yes; registered in ChatGPT first, then named in `.app.json` |
| Local server in it | Chat ignores it. Cowork loads it when the session runs on your computer. Claude Code loads it | Yes, on the desktop only, not web or phone |

Sources: claude.com/docs/plugins/overview, claude.com/docs/plugins/platform-support,
developers.openai.com/plugins/build/plugins,
help.openai.com/en/articles/20001256.

What follows for your plan:

- **One Git repo can serve both** with two manifests and one `skills/` folder.
  A shared marketplace repo for all of George's tools means adding one address
  per app, once.
- **A skill that only runs a CLI works where the app has a shell on that Mac.**
  Claude Code and Codex do. Plain chat, web and phone do not, so there the same
  plugin installs and its skill cannot run anything. The skill should say so.
- **So "a plugin never carries a local server" needs one exception:** Cowork on
  his Mac, and the ChatGPT desktop app, for a tool that only works on that machine. browser-tab is
  such a tool. Ask for it by name, off by default, because it brings back a
  process per app. It is why we kept the `mcp` command in both CLIs.
- **Leave `bin/` out of a plugin.** Claude's chat and Cowork refuse to install a
  plugin that has one, so the CLI has to be installed on its own.
- **One install can cover Claude:** a plugin added in the app also reaches Claude
  Code at its next session start. The other way round does not work.
- Test first, cheaply: a skill-only plugin of browser-tab in both apps. It
  answers which surfaces can run the command.
