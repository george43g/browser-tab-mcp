#!/usr/bin/env bash
# Fast Safari iteration loop for CODE changes (no manifest/file-set change):
#   prune stale registrations -> rebuild the web bundle -> xcodebuild the
#   container app -> open it so it re-registers the extension with Safari.
#
# Builds into Xcode's DEFAULT DerivedData (no -derivedDataPath) so this script
# and an Xcode ⌘R converge on ONE app bundle — otherwise you get two apps
# registered and Safari lists the extension twice. clean.sh (run first) prunes
# any stale registrations left over from earlier dual-location builds.
#
# You still do the Apple GUI-only bits by hand:
#   - first-time team/provisioning signing (set once in Xcode; persists until
#     the next convert.sh)
#   - "Develop > Allow Unsigned Extensions" (Debug builds; resets on quit)
#   - enabling / toggling the extension in Safari > Settings > Extensions
#
# Use convert.sh instead when the file SET changes (files added/removed) or the
# manifest structure changes — the project references dist/ in place, so
# code-only edits need only this script.
#
# Optional: DEVELOPMENT_TEAM=XXXXXXXXXX ...  (overrides the team baked into the
# project by Xcode).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
APP_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
REPO_ROOT="$(cd -- "$APP_DIR/../.." && pwd -P)"
PROJECT="$APP_DIR/xcode/Browser Tab Helper/Browser Tab Helper.xcodeproj"
SCHEME="Browser Tab Helper"

# Safari has ONE registered copy of this extension, so a sideload replaces the
# live one. A feature branch must not do that by accident: same rule, and same
# kind of override, as `pnpm deploy:local --allow-branch`.
BRANCH="$(git -C "$REPO_ROOT" branch --show-current 2>/dev/null || true)"
if [[ "$BRANCH" != "main" && -z "${BT_ALLOW_BRANCH:-}" ]]; then
  echo "error: on branch '${BRANCH:-detached}', not main. This would replace the live Safari extension." >&2
  echo "       Set BT_ALLOW_BRANCH=1 only if that is what you want." >&2
  exit 1
fi

command -v xcodebuild >/dev/null 2>&1 || {
  echo "error: xcodebuild not found — install full Xcode." >&2
  exit 1
}
if [[ ! -d "$PROJECT" ]]; then
  echo "error: no Xcode project at $PROJECT — run ./scripts/convert.sh first." >&2
  exit 1
fi

echo "==> [1/5] pruning stale extension registrations"
bash "$SCRIPT_DIR/clean.sh"

echo "==> [2/5] building web bundle (dist/ is referenced in place by the project)"
(cd "$REPO_ROOT" && pnpm --filter @george43g/chrome-extension build)

echo "==> [3/5] overlaying the tracked container-app UI"
# Runs here as well as in convert.sh so a CODE-only sideload picks up an
# app-ui/ edit without a re-convert — the same reason the project references
# dist/ in place.
bash "$SCRIPT_DIR/overlay-app-ui.sh"

echo "==> [4/5] xcodebuild clean build (Debug, default DerivedData)"
# Clean first: because resources are referenced in place, Xcode's cache can
# otherwise bundle a stale copy of dist/. No -derivedDataPath, so this shares
# a location with Xcode's ⌘R builds → a single registered app.
#
# The version comes from the JUST-BUILT manifest, which is the file Safari
# itself reads for the version shown in Settings > Extensions — so the container
# app and the extension can never disagree about which release this is.
# Overriding on the command line (rather than relying on the project) means a
# release bump needs only a rebuild, never a re-convert. The build number is the
# same commit count the build stamp uses (scripts/build-stamp.mjs), so the app's
# version and the extension's stamp point at one commit.
EXT_VERSION="$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version" \
  "$REPO_ROOT/apps/chrome-extension/dist/manifest.json")"
BUILD_NUMBER="$(git -C "$REPO_ROOT" rev-list --count HEAD 2>/dev/null || echo 1)"
echo "    version: $EXT_VERSION (build $BUILD_NUMBER)"
XCARGS=(
  -project "$PROJECT"
  -scheme "$SCHEME"
  -configuration Debug
  -allowProvisioningUpdates
  "MARKETING_VERSION=$EXT_VERSION"
  "CURRENT_PROJECT_VERSION=$BUILD_NUMBER"
)
[[ -n "${DEVELOPMENT_TEAM:-}" ]] && XCARGS+=("DEVELOPMENT_TEAM=$DEVELOPMENT_TEAM")
xcodebuild "${XCARGS[@]}" clean build

echo "==> [5/5] locating and launching the built app"
PRODUCTS_DIR="$(xcodebuild "${XCARGS[@]}" -showBuildSettings 2>/dev/null \
  | awk -F' = ' '/ BUILT_PRODUCTS_DIR = /{print $2; exit}')"
APP=""
[[ -n "$PRODUCTS_DIR" ]] && APP="$(find "$PRODUCTS_DIR" -maxdepth 1 -name '*.app' -print -quit 2>/dev/null || true)"
if [[ -z "$APP" ]]; then
  echo "error: build succeeded but no .app found (BUILT_PRODUCTS_DIR='$PRODUCTS_DIR')." >&2
  exit 1
fi

echo "    app: $APP"

# A container app still running from an EARLIER build must be replaced, not
# re-opened. `open` on an already-running bundle neither relaunches it nor
# makes it re-check: measured 2026-09-24, an instance launched at 07:10
# survived sideloads at 07:19, 07:48 and 07:58 (the 07:19 and 07:58 ones
# triggered no re-check at all), executing 07:10's Swift while reading 07:58's
# resources — its window kept showing a bundled stamp a build old. It is a status window
# with no state worth keeping, so ending it is safe; matched by the exact
# executable path of THIS build, so no other app can be hit.
EXE="$APP/Contents/MacOS/$(basename "$APP" .app)"
OLD_PIDS="$(ps -axo pid=,command= | awk -v exe="$EXE" '
  { pid = $1; sub(/^ *[0-9]+ /, ""); if ($0 == exe || index($0, exe " ") == 1) print pid }')"
if [[ -n "$OLD_PIDS" ]]; then
  echo "    replacing the running container app (pid ${OLD_PIDS//$'\n'/ }) — it predates this build"
  # shellcheck disable=SC2086 # word-splitting the pid list is the point
  kill -TERM $OLD_PIDS 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    alive=""
    for pid in $OLD_PIDS; do kill -0 "$pid" 2>/dev/null && alive=1; done
    [[ -z "$alive" ]] && break
    sleep 0.3
  done
fi
# Launching the app is NOT what re-registers the extension with Safari —
# xcodebuild's own `lsregister -f -R -trusted` step is. Measured 2026-09-07
# on Safari 26.x / macOS 15.7.7, three runs: with `open` SUPPRESSED entirely
# and the container app not even running, Safari adopted the rebuilt stamp in
# ~6s, the same as with plain `open` and with `open -g`. So the launch is kept
# only because a FIRST-EVER install (or a run after `clean.sh --all`) does
# need the app to run once — and because a human running `sideload` by hand
# wants to see the status window it now shows.
#
# BT_OPEN_BACKGROUND=1 is the automated sideload (e.g. `pnpm deploy:local`),
# which must not interrupt anyone. `-g` alone kept focus but still put the
# status window on George's screen, showing "daemon unreachable" because it
# checked while deploy:local was restarting the daemon (2026-10-15). `-j`
# launches it hidden: the app still runs once (all a first install needs),
# and no window appears.
if [[ -n "${BT_OPEN_BACKGROUND:-}" ]]; then
  open -g -j "$APP"
else
  open "$APP"
fi

cat <<'EOF'

Done. Safari should pick the new bundle up BY ITSELF within ~15s.

  Measured 2026-08-18 (Safari 26.x, macOS 15): across two back-to-back trials
  with NO toggle, the extension disconnected and came back on the rebuilt
  stamp — clean.sh's prune plus lsregister's re-registration is enough. Verify
  with `browser-tab daemon status` and compare `extensionInfo[].extVersion`
  against the stamp this build just produced.

  This script used to instruct a manual Settings > Extensions toggle here. It
  is not needed on this setup. If a future Safari release regresses that, the
  toggle is still the fallback — and so is quitting and reopening Safari.

  NOTE: `browser-tab reload-extension --browser safari` does NOT help. Safari
  accepts `chrome.runtime.reload()` and then does nothing observable: the
  background page never drops its socket. That command is a Chrome facility.

If the extension does NOT come back, open Develop > Web Extension Backgrounds >
Browser Tab Helper and read the [browser-tab] console for the actual error.
EOF
