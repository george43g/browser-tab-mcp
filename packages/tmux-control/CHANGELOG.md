# Changelog

## [0.4.0](https://github.com/george43g/browser-tab-mcp/compare/pkg-tmux-control-v0.3.0...pkg-tmux-control-v0.4.0) (2026-12-26)


### Features

* agents use the CLIs and skills, not a local MCP server; latest dependencies ([#239](https://github.com/george43g/browser-tab-mcp/issues/239)) [skip-readme] ([85487ea](https://github.com/george43g/browser-tab-mcp/commit/85487ea9269aa0687330db9ac7b751b7ceb62a4a))
* **mcp-kit:** use the published @george43g/mcp-kit 3.2.0 and zod 4; delete the vendored copy [skip-readme] ([#233](https://github.com/george43g/browser-tab-mcp/issues/233)) ([b60e8a8](https://github.com/george43g/browser-tab-mcp/commit/b60e8a89d7311c9f29fc9c4a9854dc8b79364692))


### Bug Fixes

* **tmux-control:** move windows between grouped sessions; re-read when tmux is mid-change ([#238](https://github.com/george43g/browser-tab-mcp/issues/238)) ([bfab5cf](https://github.com/george43g/browser-tab-mcp/commit/bfab5cfc4f2f2ed64615fe6cf22fa0788c7582b0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @george43g/control-language bumped to 0.2.0
  * devDependencies
    * @george43g/shared-types bumped to 0.3.0
    * @george43g/vitest-config bumped to 0.2.0

## [0.3.0](https://github.com/george43g/browser-tab-mcp/compare/pkg-tmux-control-v0.2.0...pkg-tmux-control-v0.3.0) (2026-12-11)


### Features

* **tmux-control:** organising verbs, and plan/apply a gather with a staleness token ([#228](https://github.com/george43g/browser-tab-mcp/issues/228)) ([8d720fe](https://github.com/george43g/browser-tab-mcp/commit/8d720fef87fd7d2a614e3ea052e1547f16885dd6))

## [0.2.0](https://github.com/george43g/browser-tab-mcp/compare/pkg-tmux-control-v0.1.0...pkg-tmux-control-v0.2.0) (2026-12-01)


### Features

* **tmux-control:** map clients to terminal OS windows and panes to foreground programs ([#222](https://github.com/george43g/browser-tab-mcp/issues/222)) ([8fa9090](https://github.com/george43g/browser-tab-mcp/commit/8fa90906e4d8087d18804962b890728270e9bcfd))

## 0.1.0 (2026-10-04)


### Features

* **tmux-control:** add read-only snapshot and selector binding ([#207](https://github.com/george43g/browser-tab-mcp/issues/207)) ([17a9d68](https://github.com/george43g/browser-tab-mcp/commit/17a9d684ecaf401c744b6bada8422ad526f164db))
* **tmux-control:** resolve linked-window identity through slots ([#209](https://github.com/george43g/browser-tab-mcp/issues/209)) ([0bf3e47](https://github.com/george43g/browser-tab-mcp/commit/0bf3e472d40bcc8aea1a82914bf5a2bf0c1029a9))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @george43g/control-language bumped to 0.1.0
  * devDependencies
    * @george43g/vitest-config bumped to 0.1.0
