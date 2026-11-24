/**
 * Build mode (M4). Slice M4.1: worktree and branch naming, start points, run-end commit records,
 * worktree removal (FR-23 to FR-26, spec §6.6), and the two push blocks for the build bash tool:
 * the command guard `checkBuildCommand` and the git environment `noPushGitEnv`. Slice M4.2: the
 * global build queue (`canopy.buildQueue`) and its scheduler (FR-21).
 */
export {
  BRANCH_PREFIX,
  buildLocation,
  type BuildLocation,
  type BuildLocationResult,
  shortThreadId,
  threadSlug,
} from "./naming";
export { buildDiff, type BuildDiffResult, isAncestor } from "./history";
export { type GitResult, runGit } from "./git";
export { BLOCKED_PUSH_URL, listRemotes, type ListRemotesResult, noPushGitEnv } from "./no-push-env";
export { checkBuildCommand, type CommandCheck } from "./push-guard";
export { BuildQueue, DEFAULT_BUILD_CAP } from "./queue";
export {
  type BuildScheduler,
  createBuildScheduler,
  type EnqueueResult,
  type LaunchOutcome,
} from "./scheduler";
export {
  type BuildCommit,
  type BuildRecordResult,
  DEFAULT_MERGE_IDENTITY,
  ensureWorktree,
  type EnsureWorktreeInput,
  type EnsureWorktreeResult,
  type GitIdentity,
  recordBuildResult,
  removeWorktree,
  type RemoveWorktreeResult,
} from "./worktrees";
