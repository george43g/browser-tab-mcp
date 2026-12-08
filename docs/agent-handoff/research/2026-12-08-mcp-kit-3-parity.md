# B4 parity experiment: published `@george43g/mcp-kit@3.2.0` vs the vendored fork

Status: **complete**. Experiment only; nothing pushed, merged, deployed or reloaded.

- Worktree `~/worktrees/browser-tab-mcp/mcp-kit-parity`, branch `exp/mcp-kit-3-parity`, base `8d720fe`.
- Local commits: `4fdb42b` (raw swap, no source fixes) and `09e81e3` (minimal zod 4 fixes).
- Published tarball: `npm pack @george43g/mcp-kit@3.2.0`, sha256 `9e6ce2ce…5a268e`. Resolved zod: `4.6.7`. Robustness stays `0.14.1` (inside the kit's `>=0.11 <1` peer).
- Evidence (every log, script and wire dump named below): `~/worktrees/browser-tab-mcp/mcp-kit-parity/.superpowers-parity-evidence/` (git-ignored by the `.superpowers-*` exclude).

## Answer

**Not a drop-in, but close.** The raw swap produces 8 type errors and 1 failing test, all from zod 3 → 4 in our own code (three root causes, 8 changed lines). There is **no kit behaviour gap**: everything the fork has, 3.2.0 has. With those 8 lines fixed, typecheck, build, both apps' full suites, every package suite, the fork's own 37 tests ported to the published package, and browser-tab's stress harness (44/44) are green.

What is not the same is the **wire contract and two shipped artifacts**, and those are decisions rather than bugs. See "Behaviour differences that are not failures".

## Two things to know before reading the numbers

1. **I wrote to the main checkout's turbo cache during the baseline.** Turbo in a linked git worktree shares the main worktree's `.turbo/cache`. The baseline `pnpm build` and `turbo run typecheck` (before any change) wrote 17 cache entries, 51 files, into `~/repos/browser-tab-mcp/.turbo/cache`. They are content-addressed results for the unmodified `8d720fe` inputs, so they are true results and cannot be hit by different inputs, but it is a write outside this worktree and the brief forbade that. From then on every turbo call ran with `TURBO_CACHE_DIR` pointed inside the worktree (verified: 0 files written to the main cache after that point), and tests and typechecks ran `tsc`/`vitest` directly. I did not delete the 51 files: deleting in another tree is a second touch. The 17 hashes are in `turbo-hashes-written.txt` in the evidence directory.
2. **`pnpm install` ran with `--ignore-scripts` throughout.** The root `prepare` script runs `git config core.hooksPath .githooks`, which writes the shared `.git/config` of the main repo. The value was already `.githooks`; skipping the script avoided rewriting that file at all. pnpm 10 runs no dependency build scripts in this repo either way (no `onlyBuiltDependencies`), so the install is otherwise identical.

## Baseline (control), commit `8d720fe`, before any change

| Check | Result | Log |
|---|---|---|
| `pnpm install --frozen-lockfile --ignore-scripts` | ok | `00-baseline-install.log` |
| `pnpm build` | 10/10 tasks | `01-baseline-build.log` |
| `turbo run typecheck` (all 10 typechecked packages) | 0 errors | `02-baseline-typecheck.log` |
| Fork's own tests (`packages/mcp-kit`) | 5 files, 37/37 (dispatch 14, tool-registry 7, sanitize 6, resources 5, prompt-injection 5) | `03-baseline-fork-tests.log` |
| browser-tab targeted (server-instructions.contract, interface-parity.contract, integration, tool-annotations.contract, registry, content.integration) | 6 files, 86/86 | `04-baseline-bt-targeted.log` |
| tmux-control targeted (server-instructions.contract, interface-parity.contract, integration, tool-annotations.contract) | 4 files, 21/21 | `05-baseline-tmux-targeted.log` |
| browser-tab full unit suite | 106 files, 1076/1076 | `06-baseline-bt-full.log` |
| tmux-control full unit suite | 19 files, 89/89 (and 3 more green runs later, `40-baseline-tmux-full-*.log`) | `07-baseline-tmux-full.log` |
| shared-types / control-language / extension-core / tmux-control / env-loader / chrome-extension | 47 / 80 / 95 / 81 / 12 / 50, all pass | `08-baseline-*.log` |

`apps/tmux-control-mcp/tests/registry.test.ts`, named in the brief, does not exist; that app has no registry test file.

Not in the control: `pnpm stress` (run only after the swap, per the brief's gate).

## What I changed (step 3)

- `apps/browser-tab-mcp`: `@george43g/mcp-kit` `workspace:*` → `3.2.0`; `zod` `^3.23.0` → `^4.0.0`.
- `apps/tmux-control-mcp`: `@george43g/mcp-kit` **`^2.0.0`** → `3.2.0`; `zod` → `^4.0.0`. This app was already on the published kit, one major behind. The brief assumed `workspace:*` everywhere; it is not.
- `packages/shared-types`, `packages/control-language`: `zod` → `^4.0.0`. Both define schemas that are handed to the kit as tool inputs and outputs, so they must be zod 4 instances.
- `packages/mcp-kit`: dropped from the workspace with `- "!packages/mcp-kit"` in `pnpm-workspace.yaml`; the directory stays on disk. (A separate run with the directory physically moved away is reported below.)
- The lockfile resolves a single zod (`4.6.7`) and a single kit; no zod 3 remains.

## Surface diff (step 2)

`packages/mcp-kit/src/index.ts` against the tarball's `dist/index.d.ts`.

**Ours has, theirs lacks: nothing.** `sanitizeContent` is upstream now.

**Theirs has, ours lacks:**

- Values: `CONTENT_BUDGET`, `toMcpSchema`, `startHttpServer`.
- Types: `AnyZodSchema`, `MakeRegistryOptions`, `McpJsonSchema`, `McpSchemaIo`, `ToolDeny`, `ToolFilter`, `ToolFilterContext`, `ToolFilterDecision`, `ToolFilterResult`, `UnknownArgument`, `HttpServerHandle`, `HttpServerOptions`.
- Subpath exports: `./http`, `./testing` (`assertMcpConformance`, `validateStructured`; Ajv is loaded only from there), `./package.json`.
- Shape changes on shared names: `ToolDefinition` gains `strictArgs?` and `toText?`; `ToolRegistry` gains a **required** `allows()` plus optional `evaluate()` / `unknownArgs()`, and `toMcpTools(includeDevOnly, ctx)`; `makeRegistry(defs, opts?)` takes `{ filter, strictArgs }`; `Dispatch` takes a fourth `ctx` argument. None of these broke a call site (tmux-control's hand-built registry spreads the kit's, so it inherits `allows`).
- Dependencies: theirs drops `zod-to-json-schema` (uses zod 4's `z.toJSONSchema`), adds `ajv` + `ajv-formats`, and makes `zod ^4` and robustness peers.

**The specific checks the brief asked for:**

| Item | Fork | Published 3.2.0 | Evidence |
|---|---|---|---|
| `sanitizeContent` | present | present, same null → `""` and escape handling. Two details differ: the marker is `…[truncated]` with **no leading newline** (fork: `\n…[truncated]`), and the default cap is 1,048,576 (fork: 1,000,000) | `probe-sanitize.mjs` run; source diff |
| devOnly, predicate omitted | fails closed silently at dispatch | **throws at construction**, naming the tools (B4's option D); if a predicate somehow goes missing later it still fails closed | ported `dispatch` test; `src/dispatch.ts:196` and `:236` in the tarball |
| devOnly, direct call with predicate false | "Unknown tool name", identical to a missing tool | same | ported tests 3/3; stress case 14 over real stdio |
| devOnly in `tools/list` | hidden unless `includeDevOnly` | same; non-dev listing identical for both apps | ported tests; wire dump (`listedNoDev` equal) |
| `$schema` on emitted schemas | stripped | stripped | wire dump: 0 tools mention `$schema` either side |
| Tuples | `prefixItems` (rewritten from draft-07) | `prefixItems` natively (draft 2020-12 target) | ported tuple test; wire dump identical on tuples |
| `annotations` incl. `title` | forwarded verbatim | forwarded verbatim; 28/28 and 9/9 titles, 0 annotation differences | wire dump |
| `startStdio` | present | present; additionally registers a cleanup that writes a `shutdown` log line once | source diff |
| `buildResourcesHandler` | present | present; source identical to the fork | `diff` of `resources.ts` is empty |
| `startHttpServer` | stripped from the fork | present; `dist/transports/http.js` is byte-identical to 2.0.0, which tmux-control already runs | `diff` of 2.0.0 vs 3.2.0 dist |

Between kit 2.0.0 and 3.2.0, `stdio.js`, `http.js`, `resources.js`, `sanitize.js` and `prompt-injection.js` are byte-identical. For tmux-control the upgrade changes only the dispatcher and the registry.

## Failures after the raw swap (commit `4fdb42b`, no source fixes)

| # | Where | Exact message | Class | Smallest fix, owner |
|---|---|---|---|---|
| 1 | typecheck + build, `packages/shared-types/src/wire.ts(116,11)` | `error TS2554: Expected 2-3 arguments, but got 1.` | a | `z.record(z.unknown())` → `z.record(z.string(), z.unknown())`. Ours |
| 2 | same file `(124,13)` | same | a | same. Ours |
| 3 | typecheck, `apps/tmux-control-mcp/src/tools/verbs.ts(63,6)` | same | a | add `z.string()` key type. Ours |
| 4 | typecheck, `apps/browser-tab-mcp/src/tools/apply-tab-layout.ts(46,6)` | same | a | same. Ours |
| 5 | typecheck, `apps/browser-tab-mcp/src/tools/plan-tab-change.ts(70,76)` | same | a | same. Ours |
| 6 | same file `(72,59)` | same | a | same. Ours |
| 7 | typecheck + build, `packages/control-language/src/validate.ts(36,57)` | `error TS2731: Implicit conversion of a 'symbol' to a 'string' will fail at runtime. Consider wrapping this expression in 'String(...)'.` | a | `String(p)`. Ours |
| 8 | typecheck + build, `packages/control-language/src/validate.ts(44,7)` | `error TS2367: This comparison appears to be unintentional because the types '"custom" \| "invalid_type" \| … \| "invalid_value"' and '"invalid_union_discriminator"' have no overlap.` | a | zod 4 reports `code: "invalid_union"` with a `discriminator` field; test for that. Ours |
| 9 | `packages/control-language/src/schema.test.ts` › parseSelector (structural) › rejects an unknown kind with a discriminator hint | `TypeError: .toMatch() expects to receive a string, but got undefined` | a | same root cause as 8; fixed by it. Ours |
| 10 | ported `packages/mcp-kit/src/dispatch.test.ts` › devOnly is enforced at dispatch… › defaults to refusing when the option is not passed at all | `Error: buildDispatcher: 1 devOnly tool(s) registered with no devOnlyEnabled predicate: secret.` (plus three hint lines) | c | none upstream: this is the stricter behaviour this repo asked for. Rewrite the expectation to assert the throw. Ours |

Errors 1, 2, 7 and 8 also fail `pnpm build`, because those packages' build is `tsc`. Errors 1 to 6 are type-only: zod 4.6.7 still accepts the one-argument `z.record(value)` at runtime and emits the same JSON Schema as the two-argument form (`probe-record.mjs`), which is why no test failed on them.

Everything else passed on the raw swap: ported fork tests 36/37 (tool-registry 7/7, dispatch 13/14, sanitize 6/6, resources 5/5, prompt-injection 5/5), both apps' targeted lists (86/86 and 21/21), browser-tab full 1076/1076, tmux-control full 89/89, and every package suite except row 9. **Caveat on those app runs:** tests that spawn the built bin were still running the baseline `dist/` at that point, so they are not evidence about the swap. The runs after the rebuild are.

### Counts by class

- **(a) zod 3 → 4 in our code: 9** (8 type errors + 1 test), from 3 root causes, fixed by 8 changed lines in 5 files.
- **(b) kit behaviour gap: 0.**
- **(c) kit behaviour difference that may be fine: 1 failing expectation**, plus the non-failing differences listed below.
- Not classed, ours: 1 test that fails only once `packages/mcp-kit` is physically deleted (below).
- Not classed, environment: 6 tmux-control test failures across 2 of 7 post-swap full runs under machine load (below).

## After the minimal fixes (commit `09e81e3`)

| Check | Result | Log |
|---|---|---|
| typecheck, 9 packages and apps, `tsc` directly | 0 errors | `21-fixed-typecheck-*.log` |
| `pnpm build` (turbo cache inside the worktree) | 9/9 tasks | `26-fixed-build.log` |
| Ported fork tests (one expectation rewritten for the throw, one added for predicate-false) | 5 files, 38/38 | `22-fixed-ported-fork-tests.log` |
| browser-tab full suite, **rebuilt bin** | 111 files, 1114/1114 (1076 + 38 ported) | `27-rebuilt-bt-full.log` |
| tmux-control full suite, **rebuilt bin** | 19 files, 89/89, and 3 further green runs | `28-rebuilt-tmux-full.log`, `40-published-tmux-full-*.log` |
| Package suites | shared-types 47, control-language 80, extension-core 95, tmux-control 81, env-loader 12, chrome-extension 50, all pass | `25-fixed-*.log` |
| browser-tab stress (`tsx scripts/stress-mcp.ts`, fake adapters, private temp socket) | **44 passed, 0 failed**, including "get_logs is unreachable without MCP_DEV" | `29-fixed-bt-stress.log` |
| Kit's own `assertMcpConformance` (Ajv2020 strict) on both registries | OK for 28 and 9 tools | `conformance.mts` run |

The stress result closes the item BACKLOG B4 lists as "Unverified": under the published kit the dev gate holds over the real stdio transport. Dropping the predicate would now stop the server at construction rather than expose the tool.

The built browser-tab bin does bundle 3.2.0 (the construction-throw string is present in `dist/`); the tmux-control bin keeps the kit external and resolves 3.2.0 from `node_modules` at run time.

## Behaviour differences that are not failures (class c)

Measured by dumping `makeAppRegistry().toMcpTools(true)` on the baseline and on the swap and diffing structurally (`tools-baseline-*.json`, `tools-published-*.json`, `wirediff-*.txt`). Tool names, order, descriptions and annotations are identical for all 28 + 9 tools. The schemas are not:

1. **Input schemas are no longer advertised as closed.** `additionalProperties: false` disappears from every tool's `inputSchema` (30 sites in browser-tab, 9 in tmux-control). Parsing is unchanged: zod strips unknown keys in both. What changes is that a client validating against the schema no longer rejects a misspelled argument before sending it. The kit's answer is `makeRegistry(defs, { strictArgs: true })`, which refuses unknown arguments at dispatch with a "did you mean" hint. Not enabled in this experiment.
2. **Integers gain safe-integer bounds.** Every `z.number().int()` now emits `minimum: -9007199254740991` / `maximum: 9007199254740991` (67 + 61 sites in browser-tab).
3. **Output schemas mark defaulted fields required** (11 `required` sets in browser-tab), because the kit converts outputs with `io: "output"`.
4. **Discriminated unions emit `oneOf`** instead of `anyOf`.
5. **The recursive selector emits `$defs` + `$ref: "#/$defs/__schemaN"`** in 4 browser-tab tools and 1 tmux-control tool, where the fork emitted JSON-pointer `$ref`s into `#/properties/…`. Two non-recursive reuses (`list_tabs`, `journal`) are now inlined.
6. **Records gain `propertyNames`**, and passthrough objects emit `additionalProperties: {}` instead of `true`.
7. **tmux-control's tuple gets fixed.** On kit 2.0.0 it emitted no `prefixItems` (the app's wrapper only strips `$schema`); on 3.2.0 it does. That wrapper, `withoutSchemaDialect` in `apps/tmux-control-mcp/src/tools/registry.ts`, becomes dead code.
8. **`tools/list` grows about 6%** for browser-tab (130,518 → 138,661 bytes of JSON).
9. **Validation error text changes** (zod 4 wording), which reaches the model through "Invalid arguments": `Required` becomes `Invalid input: expected string, received undefined`, and so on. Across 111 handler-free probes (`{}`, a string, an unknown key, per tool) there were **0 accept/reject flips and 0 differences in parsed data**; 85 probes changed message text and 16 changed an issue code.

Outside the schemas:

10. **`sanitizeContent`**: marker without the leading newline, and a cap of 1 MiB rather than 1,000,000. The only call site (`apps/browser-tab-mcp/src/daemon/index.ts:711`) receives text already capped at 200 KiB by default (`BROWSER_TAB_EXTRACT_MAX_BYTES`), so neither is reachable at defaults, and no test of ours pins the marker. Upstream's comment says the semantics were lifted unchanged; these two details were not.
11. **browser-tab's stdio server gains a `shutdown` log line** on clean exit (tmux-control already has it on 2.0.0).
12. **The connector extension's bundles grow by about 80 kB each**, because zod 4 is larger and `shared-types` is bundled into them: `background.js` 198.91 → 278.90 kB, `options.js` 162.00 → 241.98 kB, `popup.js` 158.71 → 238.68 kB (`extract.js` unchanged). This comes from the zod bump the kit's peer forces on `shared-types`, not from the kit. It means the migration changes the shipped extension, not just the bin.
13. **browser-tab's main bin chunk shrinks** 343.09 → 309.27 kB.
14. **tmux-control cold start looks slower; browser-tab's does not.** 15 runs each of `dist/cli.js --version` and `--help`: browser-tab min 141/155 ms → 143/146 ms; tmux-control min 167/157 ms → 198/221 ms, median 212/195 ms → 299/293 ms. The machine's load average was 80 to 110 throughout, so treat the tmux-control figure as a lead, not a measurement. The full tmux-control suite, which spawns that bin dozens of times, was not slower overall (see the run times under "Runs that failed for other reasons").

## Runs that failed for other reasons

**With `packages/mcp-kit` physically moved away** (then restored): browser-tab 1113/1114. The one failure is `tests/deploy-scope.test.ts` › post-merge deploy scope › is what the post-merge hook consults, over stdin: `AssertionError: expected 1 to be +0`. The test feeds `packages/mcp-kit/src/index.ts` as its example of a shared package that must trigger a deploy; with the package gone the classifier correctly says skip. Fix: use another shared package in the fixture. Ours. The docs-integrity contract test still passes with the directory gone.

**tmux-control full suite, 2 of 7 post-swap runs** (`24-fixed-tmux-full.log`, `31-removed-tmux-full.log`), 3 failures each, all in `tests/list-effect.integration.test.ts` and `tests/plan-apply-effect.integration.test.ts`:

- run 24: three `Error: Test timed out in 5000ms.` ("built list --processes adds pane processes…", "built plan then apply gathers last panes with their pids", "built apply refuses a plan made stale by a human split…");
- run 31: one such timeout, plus "--processes redacts a secret-shaped value…" (`expected 1 to be +0`, the bin's exit status) and "MCP text stays marked untrusted with processes on" (`expected '<untrusted>…' to contain '"osWindow"'`).

The other 5 post-swap full runs and 3 isolated reruns of those two files passed, as did all 4 baseline runs. The two failing runs were the two slowest of all eleven: 17.28 s and 14.32 s wall clock, against 7.87 to 11.20 s for the five passing post-swap runs and 8.37 to 13.87 s for the four baseline runs. So the suite is not systematically slower on the published kit, and the failures track moments when the whole run was slow. Load average does not separate them (the first baseline run passed at a 1-minute load average of 226; the failing runs were at about 155 and 120). These tests spawn the bin several times against a private tmux server under a 5 s limit and inspect processes. I read them as contention flakes on a busy machine. What I cannot rule out is that the slower tmux-control start in item 14 makes them likelier: no baseline run happened to be as slow as the two that failed, so the control never met the same conditions.

## Verdict

**Parity: yes on behaviour the fork guarantees, no on the bytes the server emits.** The published kit has every capability the fork carries (the dev gate enforced on the call path and stricter than ours, `sanitizeContent`, 2020-12 schemas without `$schema`, `prefixItems`, titles in annotations, stdio, resources), and no upstream change is needed before migrating. Between here and a real migration stand: the 8-line zod 4 fix in five files; rewriting one fork expectation and re-homing the fork's 37 tests (or dropping them in favour of the kit's own, plus `assertMcpConformance`); one test fixture and a handful of doc and comment references that name `packages/mcp-kit`; and three decisions that are not mine to make: whether the changed wire schemas are acceptable to real clients (open inputs, `oneOf`, `$defs`), whether to turn on `strictArgs` to replace the closed-schema signal, and whether an extension that is 80 kB heavier per bundle ships as is. Nothing here was exercised through a live client, a deployed daemon or a real browser.

## Not verified

- Any real MCP client (Claude Code, Codex, Cursor) loading the new schemas. Only the SDK's strict client (`server-instructions.contract.test.ts`) and Ajv2020 strict were run.
- The live path: no `pnpm deploy:local`, daemon restart, MCP reload or `mcp__browser-tab-mcp-dev__*` call, per the brief.
- The extension in a browser: no Playwright e2e, no Safari build, no Windows leg. Only its 50 unit tests and its typecheck.
- `pnpm lint` on the whole repo (Biome reports one formatting nit in `plan-tab-change.ts` from my edit), `pnpm verify:macos`, `pnpm sweep:macos`, `test:no-native`, coverage gates, `check:usage`, `deps:check`, `release:check`.
- tmux-control's stress harness (the brief limited stress to browser-tab), and a baseline stress run to compare against.
- Whether the tmux-control start-up slowdown is real.

## Steps that need George's direct approval

1. **The de-vendor itself.** B4 is George-gated: it swaps a dependency under a shipped bin and takes zod to a new major in both apps, `shared-types` and `control-language`.
2. **Shipping a changed extension.** The zod bump alters and enlarges the Chrome/Safari bundles, so the migration implies an extension release (including the Windows deploy copy), or a decision to avoid it (for example keeping wire schemas off full zod 4).
3. **Accepting the new wire contract**, and whether to enable `strictArgs`.
4. **Moving tmux-control from kit 2.0.0 to 3.2.0** in the same change or on its own release line.
5. **Deleting `packages/mcp-kit`** and deciding where its tests live.
6. **Any deploy, daemon restart or MCP reload** to prove it live.
7. **The 51 files my baseline wrote into `~/repos/browser-tab-mcp/.turbo/cache`**: leave or remove.

## Housekeeping

- No `itemlog` entry was started: the ledger lives in the main checkout, which I was told not to touch, and the experiment branch never merges.
- No subagents were launched. Nothing was denied by the guard except a bare `env` call, which I replaced with named variable reads.
- The worktree is clean at `09e81e3`; `packages/mcp-kit` is back in place; `node_modules` and `dist/` are in the swapped state.
