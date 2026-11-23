/**
 * Build mode (M4). Slice M4.1: worktree and branch naming, start points, run-end commit records,
 * and worktree removal (FR-23 to FR-26, spec §6.6).
 */
export {
  BRANCH_PREFIX,
  buildLocation,
  type BuildLocation,
  type BuildLocationResult,
  shortThreadId,
  threadSlug,
} from "./naming";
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
