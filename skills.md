# Skills index

Every skill this repo authors lives in repo-root `skills/<name>/`. Installs are
relative links: `.claude/skills/<name>` (Claude Code) and `.agents/skills/<name>`
(Codex, opencode, Cursor) both point at the source, so every tool reads the same
bytes. `link-repo-skills --check` verifies the layout.

Published skill (delivered globally, not installed here):

- [`browser-tab`](skills/browser-tab/SKILL.md) — the canonical agent skill for the browser-tab tools

Repo skills (installed here through the links):

- [`mcp-tool-author`](skills/mcp-tool-author/SKILL.md) — checklist for adding new MCP tools
- [`pr-review-sop`](skills/pr-review-sop/SKILL.md) — security + quality SOP for PR review
