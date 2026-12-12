# Changelog

## [0.5.0](https://github.com/george43g/browser-tab-mcp/compare/tmux-control-v0.4.0...tmux-control-v0.5.0) (2026-12-12)


### Features

* **mcp-kit:** use the published @george43g/mcp-kit 3.2.0 and zod 4; delete the vendored copy [skip-readme] ([#233](https://github.com/george43g/browser-tab-mcp/issues/233)) ([b60e8a8](https://github.com/george43g/browser-tab-mcp/commit/b60e8a89d7311c9f29fc9c4a9854dc8b79364692))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @george43g/shared-types bumped to 0.3.0
    * @george43g/tmux-control bumped to 0.4.0
  * devDependencies
    * @george43g/test-kit bumped to 0.1.2

## [0.4.0](https://github.com/george43g/browser-tab-mcp/compare/tmux-control-v0.3.0...tmux-control-v0.4.0) (2026-12-11)


### Features

* **tmux-control:** organising verbs, and plan/apply a gather with a staleness token ([#228](https://github.com/george43g/browser-tab-mcp/issues/228)) ([8d720fe](https://github.com/george43g/browser-tab-mcp/commit/8d720fef87fd7d2a614e3ea052e1547f16885dd6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @george43g/tmux-control bumped to 0.3.0

## [0.3.0](https://github.com/george43g/browser-tab-mcp/compare/tmux-control-v0.2.0...tmux-control-v0.3.0) (2026-12-01)


### Features

* **mcp:** browser-tab and tmux-control state their scope in the initialize result ([707fd61](https://github.com/george43g/browser-tab-mcp/commit/707fd6164a0ffe2bbac784d5626b34c5a270dad7))
* **tmux-control:** map clients to terminal OS windows and panes to foreground programs ([#222](https://github.com/george43g/browser-tab-mcp/issues/222)) ([8fa9090](https://github.com/george43g/browser-tab-mcp/commit/8fa90906e4d8087d18804962b890728270e9bcfd))


### Bug Fixes

* **mcp:** closed_tabs returns an object so strict MCP clients accept tools/list ([707fd61](https://github.com/george43g/browser-tab-mcp/commit/707fd6164a0ffe2bbac784d5626b34c5a270dad7))
* **mcp:** strip the $schema dialect label from emitted tool schemas [skip-readme] ([#219](https://github.com/george43g/browser-tab-mcp/issues/219)) ([a94c8b0](https://github.com/george43g/browser-tab-mcp/commit/a94c8b0a7d0bd2416126eca733ca6e042dafebff))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @george43g/shared-types bumped to 0.2.0
    * @george43g/tmux-control bumped to 0.2.0
  * devDependencies
    * @george43g/test-kit bumped to 0.1.1

## [0.2.0](https://github.com/george43g/browser-tab-mcp/compare/tmux-control-v0.1.0...tmux-control-v0.2.0) (2026-10-08)


### Features

* **tui:** adopt tui-kit 0.6.0 with ^e/^y line and ^f/^b page keys ([#215](https://github.com/george43g/browser-tab-mcp/issues/215)) ([0202058](https://github.com/george43g/browser-tab-mcp/commit/0202058f6768453c61244dc7100ab4cf6587ecc8))

## 0.1.0 (2026-10-04)


### Features

* admit a second MCP app — tmux-control scaffolded, single-app assumptions lifted (Phase 1, Gate B) ([#199](https://github.com/george43g/browser-tab-mcp/issues/199)) ([c80a625](https://github.com/george43g/browser-tab-mcp/commit/c80a625fd8470a0e3dfda919b51b32a226d5fdd0))
* **tmux-control:** add read-only snapshot and selector binding ([#207](https://github.com/george43g/browser-tab-mcp/issues/207)) ([17a9d68](https://github.com/george43g/browser-tab-mcp/commit/17a9d684ecaf401c744b6bada8422ad526f164db))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @george43g/shared-types bumped to 0.1.0
    * @george43g/tmux-control bumped to 0.1.0
  * devDependencies
    * @george43g/build-config bumped to 0.1.0
    * @george43g/test-kit bumped to 0.1.0
    * @george43g/vitest-config bumped to 0.1.0
