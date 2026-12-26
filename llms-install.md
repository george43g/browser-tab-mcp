# Installing browser-tab

For an agent (or person) installing `browser-tab` from this repo. It is not on npm.

Needs Node.js 24 or newer and pnpm 10. macOS and Windows are supported; the
native module is optional.

```bash
git clone https://github.com/george43g/browser-tab-mcp.git
cd browser-tab-mcp
pnpm install && pnpm build
cd apps/browser-tab-mcp && pnpm add -g .    # puts `browser-tab` on PATH
browser-tab doctor                          # checks permissions and the daemon
browser-tab daemon install                  # background service, starts at login
browser-tab list --human                    # every window and tab, compact
```

**If you can run shell commands, stop here.** Use the CLI, and read
`skills/browser-tab/SKILL.md` for the efficient way to use it. Every tool is a
subcommand, and no server process is needed.

**Only for a client with no shell** (Claude Desktop, for example), register the
MCP server:

```json
{
  "mcpServers": {
    "browser-tab": { "command": "browser-tab", "args": ["mcp"] }
  }
}
```

The browser extension (live updates, true tab moves, page text) is loaded by the
user: see `apps/chrome-extension/README.md`. Every environment variable is listed
in `apps/browser-tab-mcp/.env.example`; none is required.
