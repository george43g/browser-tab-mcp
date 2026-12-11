# Release flow

**Tool: [release-please](https://github.com/googleapis/release-please) (manifest mode, deliberately minimal config).**
**Output: git tags + GitHub Releases + `CHANGELOG.md`. Nothing is published to npm.**

That last sentence is the design, not an omission. Versioning and distribution
are separate concerns here: this repo wants a durable answer to *"which release
is this"* without committing to a registry. release-please was chosen over
semantic-release and changesets precisely because publishing is a **job you
simply never add** rather than a plugin you have to keep disabled — the shipped
`.releaserc.json` had `@semantic-release/npm` wired in and only stayed harmless
because the whole workflow was switched off.

## How it works

Two files drive it:

| File | Role |
|---|---|
| `release-please-config.json` | What gets released, how versions are computed |
| `.release-please-manifest.json` | The last released version per path — **generated; release-please owns it** |

And one workflow, `.github/workflows/release.yml`:

1. **Every push to `main`** → release-please reads the Conventional Commits
   since the last release and opens (or updates) browser-tab's rolling **release
   PR** titled `chore(main): release X.Y.Z` (tmux-control and its shared packages
   get a second, combined one: see *Per-package release lines*), on the head branch
   `release-please--branches--main--components--browser-tab`. That **branch
   name is load-bearing**: at cut time (v17) release-please compares the head
   branch's `--components--` suffix against the node package name and
   silently skips the release on mismatch. A single-package config gets this
   branch shape **by default** — see *Why the config stays minimal* below for
   the two options that broke it once.
   Its diff is only:
   - `package.json` → new version
   - the `extra-files` → the same new version: `apps/browser-tab-mcp/package.json`
     (what `--version` prints; see *Why the root path* below) and the connector
     extension's `package.json` + `public/manifest.json` (what the browser shows
     in its extensions list; see *One repo, one version* below)
   - `CHANGELOG.md` → generated release notes
   - `.release-please-manifest.json` → new baseline
2. **Merging that PR** → the same workflow tags `vX.Y.Z` and creates the GitHub
   Release with those notes.

If no commit since the last release warrants a bump (`chore:`, `test:`,
`refactor:`, `ci:`, `style:`, `build:`), no release PR appears. That is the
intended quiet state — not a failure.

Nothing releases without a human merging the release PR.

## Conventional-commits cheat sheet

| Prefix | Version bump | In the changelog? |
|--------|--------------|---|
| `fix:` | patch (0.0.x) | yes — *Bug Fixes* |
| `feat:` | minor (0.x.0) | yes — *Features* |
| `perf:` | patch | yes — *Performance Improvements* |
| `docs:` | none | yes — *Documentation* |
| `feat!:` / `BREAKING CHANGE:` footer | **minor** while < 1.0.0, major after | yes |
| `chore:` `test:` `refactor:` `ci:` `style:` `build:` | none | hidden |

`bump-minor-pre-major: true` is set, so a breaking change before 1.0.0 bumps the
minor rather than jumping to 1.0.0. Remove that option the day this repo is
ready to promise a stable API.

This repo squash-merges with the PR title as the commit subject, so **the PR
title is the release input**. A mislabelled PR title is a mislabelled release.

## Why the root path (`"."`) and not `apps/browser-tab-mcp`

release-please filters commits by the configured package path — a package at
`apps/browser-tab-mcp` only ever sees commits that touched
`apps/browser-tab-mcp/**` (`CommitSplit` in release-please; the root path `"."`
is the documented special case that receives *all* commits).

That filtering would be wrong here. The shipped bin **bundles the workspace
packages inline** (PR #14, self-contained global bin), so a fix in
`packages/shared-types` (or a bundled npm kit) genuinely ships inside the
released binary. Scoping the release line to the app directory would silently
swallow those changes: no bump, no changelog line, for code that is in the
artifact.

So the release line is the repo root, and `extra-files` mirrors the version
into `apps/browser-tab-mcp/package.json` — which is what `src/meta.ts` reads at
runtime for `--version` and the TUI header. Its tags stay plain `vX.Y.Z`
(`include-component-in-tag: false`).

## Two release lines (D4, 2026-09-24)

`apps/tmux-control-mcp` has its own line: component `tmux-control`, tags
`tmux-control-vX.Y.Z`, `initial-version: 0.1.0`, and its own release PR
(`chore(main): release tmux-control X.Y.Z` on
`release-please--branches--main--components--tmux-control`). The `"."` line
carries `exclude-paths: ["apps/tmux-control-mcp"]`, and
`"separate-pull-requests": true` is now set explicitly. With two packages
release-please's default flips to `false`, which merges both lines into one PR
titled `chore: release main` on the componentless branch
`release-please--branches--main` (measured). The cut itself still tags both
lines in that case (measured, offline, 17.11.2), but the title carries no
version or component, so `scripts/verify-release.mjs` could not map a merged
PR to its line, and the two lines could no longer be released independently.

Measured 2026-09-24 by running release-please 17.11.2's own
`Manifest.buildPullRequests()` offline against this config (fake SCM: files
from the worktree, `v1.14.0` as the last release, one synthetic commit per
case):

| A commit touching | browser-tab line | tmux-control line |
|---|---|---|
| `apps/browser-tab-mcp/**` | bumps | — |
| `apps/tmux-control-mcp/**` only | — (excluded) | bumps (first release: 0.1.0) |
| `packages/control-language/**` | bumps | **does not bump** |
| a tmux file AND a shared package | bumps | bumps |
| `packages/build-config/**` (only tmux-control uses it) | bumps | — |
| a path excluded from `"."` that no line owns | — | — (**no release PR at all**) |

The cut was measured the same way (`Manifest.buildReleases()` over the two
candidate PRs marked merged): it tags `v1.14.1` and `tmux-control-v0.1.0`.

Two consequences, both open: a fix in a shared package that tmux-control
bundles does not release tmux-control unless the same commit touches its
directory, and `packages/tmux-control` (Phase 3) must NOT simply be added to
`"."`'s `exclude-paths` — that measured as "released by nobody". It needs a
line of its own or a decided home. The `node-workspace` plugin does not change
either row (measured).

**Decided 2026-09-24 (George): measure a linked fix, then apply it.** Each
shared package gets its own release-please entry (versioned, never published),
so the `node-workspace` plugin can bump every app that depends on it. It is
applied only if the same offline planner shows a `control-language` commit
bumping BOTH lines. Until then this gap is known and recorded, not accepted.
It must close before tmux-control's first release.

**Re-measured and re-decided 2026-09-27 (George: wait for upstream).** The
workflow's `release-please-action@v4` bundles release-please **17.3.0**, not
17.11.2; both versions give identical tables. The `control-language` row above
is correct behaviour: tmux-control does not depend on it until Phase 3's
`packages/tmux-control` does. The live gap is the packages it does use
(`shared-types`, `build-config`, `test-kit`, `tsconfig`, `vitest-config`): a
commit to them bumps `"."` only. Measured candidates: own release lines plus
`node-workspace` works but opens 3–4 release PRs per shared fix, releases
tmux-control first as 0.0.1 (skipping `initial-version`), and loses the
dependent bump if only the shared package's PR merges; `additional-paths` is
not in 17.3.0 or 17.11.2 (silently ignored; upstream PR #2534 open);
`linked-versions` breaks the cut (no tags). Decision: no config change now;
tmux-control does not release until it has features, and the gap is re-decided
then, with `additional-paths` preferred if it has shipped.
`scripts/verify-release.mjs` and the Summarize step in `release.yml` handle
every line; `tests/release-versions.contract.test.ts` checks each line's
files against its own manifest version.

## Per-package release lines (re-decided 2026-10-04)

**Re-decided 2026-10-04 (George): per-package release lines.** The
2026-09-27 "wait for upstream" decision above is superseded: `additional-paths`
([release-please#2534](https://github.com/googleapis/release-please/pull/2534))
is still unmerged, and the gap had to close before tmux-control's first
release. Every workspace package that `apps/tmux-control-mcp` depends on,
directly or transitively (`shared-types`, `test-kit`, `tsconfig`,
`vitest-config`, `build-config`, `tmux-control`, and `control-language`
through `tmux-control`), now has a release line of its own, and the
`node-workspace` plugin cascades a dependency bump from a shared package to
tmux-control. The graph only spans configured lines, which is why the
intermediate packages need lines too.

The config, and why each piece is there:

- **Shared lines**: `release-type: node`, `component: pkg-<dir>`, tags
  `pkg-<dir>-vX.Y.Z`, `initial-version: 0.1.0`. The `pkg-` prefix is needed
  because `packages/tmux-control`'s default component would be `tmux-control`,
  the app's component. They are private and never published, but each still
  gets a tag and a GitHub Release. release-please finds a line's last release
  by its tag, so `skip-github-release` would make it re-propose the same
  commits on every run.
- **One combined PR for tmux-control and its packages**: those lines set
  `separate-pull-requests: false`, and the plugin runs with `merge: true`.
  The plugin's internal Merge only folds in candidates whose own
  `separate-pull-requests` is false. Shared and dependent bumps therefore
  arrive in one PR, `chore: release main` on `release-please--branches--main`.
  Merging it releases them together, so a partial merge cannot split them.
- **browser-tab stays separate and keeps everything it had**: the root line is
  now `release-type: simple` with `component: browser-tab`, and root
  `package.json` is its first extra-file. It must be outside the plugin's
  scope (the plugin takes every `node` line): with `"."` as `node` the planner
  emitted an extra, empty `chore: release main` candidate next to every
  browser-tab-only release (measured). Its title, branch
  (`--components--browser-tab`), tag (`vX.Y.Z`), file set and changelog are
  byte-for-byte the same as before (measured: same five files plus the manifest, same
  CHANGELOG entry). `version.txt` is `createIfMissing: false` and absent, so
  it is skipped.
- **`"."` still covers the shared packages browser-tab bundles**, so a shared
  fix bumps browser-tab directly, as before. Root `package.json` does not list
  those packages, so the plugin cannot cascade to it. `"."` now also excludes
  `packages/build-config` and `packages/tmux-control`, which only tmux-control
  uses. They have their own lines, so they are no longer "released by nobody".
- **Tags**: browser-tab's stay `vX.Y.Z` (`include-component-in-tag: false` at
  the top level). Every other line sets `include-component-in-tag: true`; a
  shared line without it would tag `v0.1.0` into browser-tab's namespace.
- **No `linked-versions`** (measured earlier to break the cut) and no
  publish step. `release.yml` needed no change: it has no job keyed on a
  release output, and its Summarize step already lists every line's outputs.

Measured 2026-10-04 with release-please **17.3.0** (what
`release-please-action@v4` bundles), `Manifest.buildPullRequests()` and
`buildReleases()` driven offline against a fake SCM. The fake was seeded with
this repo's real first-parent history and tags, so S4 is the live state. For
S1–S3 and S5–S7 every line was first released by merging and cutting S4's PR:

| Scenario | Release PRs opened | Versions |
|---|---|---|
| S4: current state (tmux-control never released) | 1 combined | tmux-control **0.1.0**; build-config, control-language, shared-types, test-kit, tmux-control pkg, vitest-config 0.1.0; tsconfig none (only `chore:` history). Cut tags all seven; next run opens nothing |
| S1 (unreleased): `fix:` in `packages/shared-types` | browser-tab + 1 combined | browser-tab 1.15.1; the S4 PR (tmux-control still **0.1.0**) |
| S1: `fix:` in `packages/shared-types` | browser-tab + 1 combined | browser-tab 1.15.1; shared-types 0.1.1, test-kit 0.1.1 (dependent), tmux-control 0.1.1 (dependent) |
| S2: `feat:` in `apps/tmux-control-mcp` only | 1 combined | tmux-control 0.2.0; browser-tab untouched. Cut tags `tmux-control-v0.2.0` |
| S3: `fix:` in `apps/browser-tab-mcp` only | browser-tab only | 1.15.1 |
| S5: `docs:` + `chore:` in shared packages | none | — (hidden types never bump, as before) |
| S6: `fix:` in `packages/control-language` | browser-tab + 1 combined | browser-tab 1.15.1; control-language, tmux-control pkg and tmux-control 0.1.1 (transitive) |
| S7: `fix:` in `packages/build-config` | 1 combined | build-config 0.1.1, tmux-control 0.1.1; browser-tab untouched (excluded) |

**Partial merge (S1, merging one of the two PRs, then a cut and a re-plan).**
Merge browser-tab's PR only: it tags `v1.15.1`, and the next run re-proposes
the combined PR unchanged (shared-types, test-kit and tmux-control 0.1.1).
Merge the combined PR only: it tags all three, writes all three into the
manifest, and the next run re-proposes browser-tab 1.15.1 unchanged. Nothing is
lost either way. The plugin writes the manifest entries for dependent bumps
only into the first candidate, so the partial-merge loss in the earlier
measurement came from splitting one cascade across several PRs; the combined
PR keeps the whole cascade in one PR.

**Still true, and why they do not bite:**

- A bump that comes only from a dependency is a patch from the line's
  `package.json` version, and it ignores `initial-version`. That only matters
  for a line that has never been released and has no releasable commits of its
  own. tmux-control's own `feat:` commits make it a real candidate until its
  first release, so it is 0.1.0 (S4, S1 unreleased). After the first combined
  release every line with dependents has a tag. `tsconfig` stays at 0.0.0
  until a `fix:`/`feat:` touches it, and its first release is then 0.1.0. It
  has no workspace dependencies, so a dependency bump can never reach it.
- The combined PR's title names no component and no version.
  `scripts/verify-release.mjs` recognises it: it counts a merged one as
  tagged when every grouped line past 0.0.0 has its tag, and it never
  attributes it to the root line's extra-files check.
- The first run after this lands opens the S4 PR, and every shared line's
  first CHANGELOG lists its whole history. That happens once.
- **Release PR #200** (`chore(main): release tmux-control 0.1.0`, branch
  `--components--tmux-control`) is superseded by the combined PR. release-please
  17.3.0 does not close stale release PRs, so close #200 by hand. Merging it
  would release tmux-control alone and leave its shared packages behind.

Not measured: a live run against GitHub. The offline planner is
release-please's own code, but PR creation, labels and the action's outputs
were not exercised. Check the first live run's PRs against the S4 row.

## What is deliberately NOT released

| Package | Why not |
|---|---|
| `@george43g/cli-kit`, `@george43g/tui-kit`, `@george43g/robustness` | Not workspace code any more — consumed from npm (published from `mcp-cli-starter-template`; the frozen workspace copies were deleted 2026-08-09). Their versions move upstream. |
| `@george43g/mcp-kit`, `extension-core`, `env-loader`, `biome-config` | Internal, unpublished, no external consumer to version for. They ship *inside* the bin, and the root release line already covers changes to them. |
| `shared-types`, `test-kit`, `tsconfig`, `vitest-config`, `build-config`, `control-language`, `tmux-control` (packages) | **Versioned since 2026-10-04, still never published.** Each has a release line (tags `pkg-<dir>-vX.Y.Z`) only so the `node-workspace` plugin can carry a fix in them into tmux-control's version. See *Per-package release lines*. |
| `@george43g/rust-accel` | Build input, not a distributed artifact. |
| `@george43g/safari-extension` | Packaging only. Its Xcode project is gitignored and regenerated, so there is no tracked file to version; `MARKETING_VERSION` is stamped from the connector manifest at build time (`scripts/convert.sh`, `scripts/rebuild.sh`). |

## One repo, one version (2026-08-18)

Every version-carrying file moves together, in the release commit:

| File | Who reads it |
|---|---|
| `package.json` | the release line itself |
| `apps/browser-tab-mcp/package.json` | `--version`, the TUI header (`src/meta.ts`) |
| `apps/chrome-extension/package.json` | tooling; mirror of the manifest |
| `apps/chrome-extension/public/manifest.json` | **Chrome and Safari**, in the extensions list |

The bottom two are new. They used to be bumped by hand
(`chrome-extension run bump`), on the reasoning that the manifest version is
user-facing and release-please bumping `package.json` alone would break the
lockstep between them. That reasoning was sound and the outcome was still
wrong: listing **both** files as `extra-files` preserves the lockstep *and*
puts them on the release line, and the manual command — being a thing someone
had to remember — was simply not run. The connector sat at `0.2.0` from
2026-08-07 through v1.1.1 while the tool released seven times, and Safari
displayed `0.2.0` in Settings › Extensions that entire time. The bump command
is deleted; there is nothing left to forget.

Two consequences worth knowing:

- **The extension's version jumped 0.2.0 → 1.1.1.** Browsers require a
  monotonically increasing version to accept an update, and this increases, so
  it is accepted. It is a one-way step and it was taken deliberately.
- **A prerelease would break the extension, not just look odd.** Chrome's
  manifest grammar is 1–4 integer parts (each ≤ 65535), *not* semver — it
  rejects `1.2.0-rc.1` outright and refuses to load the extension. Nothing here
  produces prereleases today, so the guard is a test rather than a config
  option: `apps/browser-tab-mcp/tests/release-versions.contract.test.ts` fails
  if the released version is not loadable, and would need answering before any
  prerelease flow is added.

That contract test is also what stops this from recurring in general: it
asserts that every file in the workspace carrying a version other than `0.0.0`
is one release-please rewrites, and that they all already hold the released
version. Adding a versioned file without declaring it turns CI red naming the
file.

## When the release itself fails

Three distinct failure modes, three distinct answers — all in
`.github/workflows/release.yml`, all reachable locally via `pnpm release:check`.

| Failure | Looks like | Answer |
|---|---|---|
| **Transient blip** | one red run, next one green | the run retries itself once after 45s. release-please recomputes its state from the API every run, so a re-attempt is always safe |
| **Sustained outage** | every run red for hours | a six-hourly `schedule` trigger re-drives it. A push-only workflow gets exactly one chance per commit — after the 2026-08-17 incident the recovery only happened because someone was watching |
| **Silent abort** | workflow **green**, nothing released | the `verify` job |

The third is the dangerous one, and the reason the verify job exists at all:
success of the release-please step is not evidence that a release *happened*.
At v1.0.0 the release PR merged, the bump and CHANGELOG landed on `main`, and
the cut aborted with "There are untagged, merged release PRs outstanding" — no
tag, no Release, no red build, cut by hand days later.

So `scripts/verify-release.mjs` checks a standing invariant rather than a
run outcome:

> the version in `.release-please-manifest.json` has a git tag **and** a
> published GitHub Release, and no merged release PR has a version without a
> tag.

That last clause is deliberately about the **tag**, not the
`autorelease: pending` label. release-please creates the tag and the Release
first and swaps the label a moment later, so for a second or two a perfectly
healthy release is indistinguishable from the v1.0.0 silent abort — and the
verify job runs in exactly that window. Keying the check on the label made it
report a problem on the v1.2.1 cut that resolved itself seconds later. The label
is a hint about which PRs to look at; the tag is the verdict.

That is true in the quiet state, true immediately after a cut, and true
everywhere in between — so it runs on every trigger, takes no arguments, and
needs no knowledge of which event fired. It reads tags from `git ls-remote`
(the remote, so a stale local tag cache cannot make a missing release look
present), and its decision table is unit-tested in
`apps/browser-tab-mcp/tests/release-verify.test.ts`. Missing `gh` degrades to
"unknown" with a note, never to a false failure.

### release-please RE-SERIALISES the files it rewrites

It does not edit one line. Every JSON file on the release line — the root
`package.json` and every `extra-file` — is parsed, the version is set, and the
whole document is written back with a two-space indent. Formatting that differs
from that output is silently normalised.

Cutting v1.2.0 expanded the extension manifest's
`"host_permissions": ["<all_urls>"]` across three lines. Biome wanted it
collapsed, so **`pnpm lint` went red on `main` at the release commit itself** —
after the release had shipped, with a release-PR diff that looked like nothing
but a version bump.

The repo already has a name for this shape: a tool owns the file's format, so
Biome does not (`.mcp.json`, the napi-generated `apps/rust-accel/index.js`).
Every file release-please writes now lives in that set — `biome.json`
`files.includes` carries a `!` entry for each, and
`release-versions.contract.test.ts` fails if one is missing.

The root `package.json` is in that set too, even though its current content
round-trips unchanged. That is luck, not a property: it would break the same way
the first time someone writes a single-line array in it. Their *content* is
still checked — the manifest by `build-output.test.ts`, the versions by the
contract test — only their whitespace is release-please's business.

### Changing `extra-files` while a release PR is open

release-please decides whether to refresh an open release PR by comparing the
**version and release notes** — *not* the set of files it would write. When they
match it logs `PR #N remained the same` and leaves the branch untouched. So a
new `extra-files` entry never reaches a release PR that is already open, and the
release ships with that file's version unmoved.

Hit for real on 2026-08-18: three PRs merged 16 seconds apart, so the release PR
was built from the commit *before* the config change, the run carrying the change
was cancelled as superseded in the concurrency queue, and the next run declared
the PR unchanged. The release PR touched `package.json` and
`apps/browser-tab-mcp/package.json` and silently omitted both extension files.

**Recovery:** delete the branch
`release-please--branches--main--components--browser-tab` (this closes the
release PR), then re-run the Release workflow. release-please finds no open
release PR and rebuilds one from current config.

`pnpm release:check` now fails on exactly this — an open release PR whose diff
does not touch every configured extra-file — so it is caught *before* the
release PR is merged rather than by the version-coherence test one merge later.

**Do not respond to a red Release run by changing `permissions:`.** The block
in `release.yml` already grants `contents: write` + `pull-requests: write`, and
the repo-level `default_workflow_permissions` setting does not apply to a
workflow that declares its own. Flipping it during the 2026-08-17 incident
changed nothing and was reverted. Check
[githubstatus.com](https://www.githubstatus.com) first.

## Why the config stays minimal (the v1.0.0 lesson)

Two config options that *look* harmless each silently break release cutting
for a single-package repo, and both were present at v1.0.0:

- **`"separate-pull-requests": false`** — the default for a single package is
  already effectively "one PR", but release-please computes it as
  `separatePullRequests ?? (packages.length === 1)`, i.e. **`true`** for one
  package. Setting it to `false` explicitly forces the group **Merge plugin**,
  which rebuilds the release PR on the componentless branch
  `release-please--branches--main` — and the cut-time component check then
  fails (`PR component: undefined does not match configured component`).
- **the `node-workspace` plugin** — previously configured as a guard for a
  hypothetical second release line, it was *believed* inert with one package.
  It is not: it also merges its candidates onto the group branch, breaking the
  cut the same way even with `separate-pull-requests` unset (verified by
  dry-run).

Both are therefore **removed, verified by `release-please release-pr
--dry-run`**: the proposed head branch carries `--components--browser-tab`
only with neither present. The day a second `release-type: node` line is
added, re-adding `node-workspace` (for intra-workspace dependency bumps) is
part of that work — and whoever does it must re-verify that a merged release
PR actually produces a tag.

**2026-10-04: `node-workspace` is back, scoped so neither failure can recur.**
The root line is `release-type: simple`, so the plugin never touches it, and it
keeps its own branch through `component: browser-tab`. Only tmux-control and its
shared packages opt into the combined PR (`separate-pull-requests: false` per
line, never at the top level). Re-verified offline with 17.3.0: a merged combined
PR produces every tag it lists, and a merged browser-tab PR produces `vX.Y.Z`
(see *Per-package release lines*).

## Release identity vs build identity

Two different questions, two different strings — don't merge them:

- **semver** (`0.3.1`) — *which release*. Moves only when a release PR merges.
- **build stamp** (`0.3.1+412.9721c9b.dirty.0809T1420`, `scripts/build-stamp.mjs`)
  — *which build*. Moves every commit, frozen into the bundle at build time via
  Vite `define`. This is what catches a stale extension bundle sitting in a
  browser reporting a plausible version.

The stamp is built *from* the semver, so release-please moving the semver flows
into the stamp automatically. Neither replaces the other.

"Moves every commit" only holds because the git identity is part of turbo's
cache key: `pnpm build` exports `BUILD_STAMP=$(node scripts/build-stamp.mjs
--print)` and `turbo.json` lists it in `tasks.build.env`. Without that, a
docs-only commit changes no build input, turbo replays `dist/`, and the stamp
confidently reports the *previous* commit — which is exactly the stale-bundle
failure it exists to catch. Build with `pnpm build`, not bare `turbo run build`.

## First release (historical — shipped 2026-08-09 as v1.0.0)

An earlier revision of this doc predicted `0.1.0`; that was wrong. The
*initial* release defaults to **`1.0.0`** regardless of
`bump-minor-pre-major` (that option only shapes later bumps), and 1.0.0 was
accepted. The changelog spans the full history back to the first commit —
`bootstrap-sha` was not set, deliberately.

The cut itself failed: on merge the workflow logged `PR component: undefined
does not match configured component` + `There are untagged, merged release PRs
outstanding - aborting` and cut nothing — while the version bump and changelog
*did* land on `main`. The release was completed manually (see the recovery
note below).

Two fixes were shipped for this and **the first was wrong**: pinning
`group-pull-request-title-pattern` (PR #33, following
[release-please#2712](https://github.com/googleapis/release-please/issues/2712))
changed only the PR *title*, but v17's cut-time check reads the **head branch
name**, which the group Merge plugin had made componentless. The real fix
removed what forced that plugin — the explicit `separate-pull-requests: false`
and the `node-workspace` plugin (see *Why the config stays minimal* above) —
after differential `--dry-run` verification of the proposed branch name.

## Operational notes

- **Release PRs run CI through `RELEASE_PLEASE_TOKEN`.** With the default
  `GITHUB_TOKEN`, release PRs did not run CI on their own: measured 2026-10-03,
  their CI and README-check runs sat at `action_required` until someone
  approved them by hand (#198, #200, #212). George approved the durable fix
  2026-10-04: both release-please steps use
  `secrets.RELEASE_PLEASE_TOKEN || secrets.GITHUB_TOKEN`. The secret is a
  fine-grained PAT on this repo only, with Contents, Pull requests and Issues
  set to read and write (labels need Issues). It's stored as
  `op://key-vault/GH_PAT_BROWSER_TAB_RELEASE_PLEASE/credential`.
  Without the secret, the workflow falls back to `GITHUB_TOKEN` and the manual
  approval is needed again: approve only the runs for the PR's current head
  commit (`gh api -X POST repos/{owner}/{repo}/actions/runs/<id>/approve`). If
  you also approve a run from an older head, the CI concurrency group cancels
  the current one.
- **browser-tab keeps GitHub's "Latest" badge.** GitHub badges the most
  recently created release, so a combined tmux-control/`pkg-*` cut would take it
  (measured 2026-10-04). The release job's "Keep browser-tab as the Latest
  release" step re-points it at the highest `vX.Y.Z` on every run. It's
  idempotent, and a failure there only warns.
- **Forks are excluded** via `if: github.repository == 'george43g/browser-tab-mcp'`.
- **Manual run**: the workflow also accepts `workflow_dispatch` if you need to
  re-drive it without a new push.
- **Never hand-edit `.release-please-manifest.json`** except to correct a
  genuinely wrong baseline — release-please rewrites it on every release.
- **If a merged release PR doesn't tag** (workflow green but
  `release cut: false` / "untagged, merged release PRs outstanding"), recover
  manually: `gh release create vX.Y.Z --target <merge-commit-sha>` with the
  changelog section as notes, then swap the PR's label
  `autorelease: pending` → `autorelease: tagged`. Re-run the workflow to
  confirm the abort is gone. (This is exactly how v1.0.0 was cut.)

## If npm publishing is ever wanted

Deliberately not wired. If the decision changes, it is an *additive* job in
`release.yml`, not a change to any of the above:

```yaml
  publish:
    needs: release-please
    if: needs.release-please.outputs.release_created == 'true'
    # ... checkout, pnpm install, pnpm build, npm publish with NPM_TOKEN
```

That would also require `apps/browser-tab-mcp/package.json` to carry
`"publishConfig": { "access": "public" }`, an `NPM_TOKEN` secret, and the
`id-token: write` permission if provenance is wanted. CI already proves the
tarball is well-formed (`npm pack --dry-run`). See `docs/FOLLOWUPS.md` § 2.
