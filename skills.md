# Skills index

`skills/` holds only the skills this repo writes and maintains: one or more per
tool it ships. Wherever the repo is cloned, these are what it publishes for
other agents. A skill owned elsewhere is never copied in here; install it from
its owner. `link-repo-skills --check` verifies the layout.

- [`browser-tab`](skills/browser-tab/SKILL.md): tab and window management for the browser-tab tool
- [`tmux-control`](skills/tmux-control/SKILL.md): tmux insight and organisation for the tmux-control tool

Repo-specific MCP rules, including the PR review checklist, live in
[docs/agents/mcp-rules.md](docs/agents/mcp-rules.md), not in a skill.
