export { type Selector, SelectorSchema } from "@george43g/control-language";
export {
  type CommandRunner,
  readTmuxTerminalMap,
  runPs,
  type TerminalMapOptions,
} from "./adapter/processes.js";
export {
  probeTmuxBinary,
  readTmuxSnapshot,
  type TmuxConnection,
  TmuxUnavailableError,
} from "./adapter/read.js";
export { makeTmuxDomain } from "./binding.js";
export {
  applyGather,
  type GatherApplyResult,
  type GatherEffect,
  type GatherEffectOutcome,
  type GatherPlan,
  type GatherPrecondition,
  type GatherRequest,
  planGather,
  TMUX_EFFECT_RISK,
  TmuxPlanBecameDestructiveError,
  TmuxPlanStaleError,
  type TmuxRiskClass,
} from "./gather.js";
export type {
  TmuxClient,
  TmuxClientPlacement,
  TmuxForegroundProcess,
  TmuxOsWindow,
  TmuxPane,
  TmuxPaneProcesses,
  TmuxProcess,
  TmuxRef,
  TmuxServer,
  TmuxSession,
  TmuxSlot,
  TmuxSnapshot,
  TmuxTerminalApp,
  TmuxTerminalMap,
  TmuxWindow,
} from "./model.js";
export {
  linkedWindowNote,
  previewSplitImpact,
  type SharedSlotImpact,
  sharedSlotsOf,
} from "./preview.js";
export {
  resolvePane,
  resolveSession,
  resolveSlot,
  resolveWindow,
  TmuxTargetError,
} from "./targets.js";
export {
  MIN_WINDOW_SIDE,
  type OsWindowCandidate,
} from "./terminal-map.js";
export { snapshotToken } from "./token.js";
export {
  LAYOUT_PRESETS,
  literal,
  PANE_VERBS,
  type PaneVerb,
  type PaneVerbInput,
  readSnapshotOrNull,
  runPaneVerb,
  runSessionVerb,
  runWindowVerb,
  SESSION_VERBS,
  type SessionVerb,
  type SessionVerbInput,
  TmuxConfirmationRequiredError,
  TmuxSessionRemovalConfirmationError,
  type VerbCheck,
  type VerbResult,
  WINDOW_VERBS,
  type WindowVerb,
  type WindowVerbInput,
} from "./verbs.js";
