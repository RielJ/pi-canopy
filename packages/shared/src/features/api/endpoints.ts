import { z } from "zod";
import { ThreadModeSchema } from "../threads/thread-fields";
import { EngineStatusSchema, SetDenyListRequestSchema } from "../engine/engine-status";
import { NewTreeEngineSchema } from "../engine/tree-engine";
import { ArchivedRootsResponseSchema } from "../archive/archive-api";
import { CloseOutcomeSchema, MAX_CLOSE_REASON_LENGTH } from "../threads/thread-doc";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "./image-attachment";
import { RequestIdSchema } from "./request-id";
import {
  BackgroundMemberFileResponseSchema,
  BackgroundMemberParamsSchema,
  ListBackgroundRunsResponseSchema,
} from "../background-runs/background-run";
import { MESSAGE_TEXT_MAX } from "../journal/messaging";
import {
  BuildExecutionSchema,
  ModelRefSchema,
  NeedsYouModeSchema,
  ThinkingLevelSchema,
} from "../threads/run-settings";
import { PlanBranchesInputSchema } from "../threads/plan";
import { FsEntrySchema } from "../projects/fs-entry";
import {
  AbsolutePathSchema,
  BranchNameSchema,
  LiveThreadRefSchema,
  ProjectIdSchema,
  ProjectNameSchema,
  ProjectViewSchema,
} from "../projects/project";
import { GlobalSettingsSchema, ProjectSettingsSchema } from "../projects/settings";
import { StatusViewSchema } from "../projects/status-view";
import { DuplicateSkillSchema, SkillScopeSchema, SkillViewSchema } from "../skills/skill-view";
import { SkillNameSchema } from "../threads/picks";
import { ApprovalGrantSchema } from "../threads/approval";
import { ExtensionViewSchema } from "../extensions/extension-view";
import {
  ApplyUpdateRequestSchema,
  CheckUpdatesRequestSchema,
  CheckUpdatesResponseSchema,
  INSTALL_OUTPUT_TAIL_MAX,
  InstallPreviewSchema,
  InstallRequestSchema,
  InstallResponseSchema,
  PreviewInstallRequestSchema,
  PreviewUpdateRequestSchema,
  RestartRequestSchema,
  RestartStatusResponseSchema,
  SearchPackagesQuerySchema,
  SearchPackagesResponseSchema,
  SearchSkillsQuerySchema,
  SearchSkillsResponseSchema,
  UninstallRequestSchema,
  UninstallResponseSchema,
  UpdatePreviewSchema,
} from "../installs/install";
import { UpdateRequestSchema, UpdateStatusSchema } from "../update/update";
import { CreatePairLinkRequestSchema, CreatePairLinkResponseSchema } from "../auth/pair-link";
import { ThreadStatsSchema } from "../tree-metrics/thread-stats";
import {
  PreviewLogResponseSchema,
  PreviewNameSchema,
  PreviewParamsSchema,
  PreviewViewSchema,
  ThreadPreviewsResponseSchema,
} from "../previews/preview";
import { TreeMetricsSchema } from "../tree-metrics/tree-metrics";
import { GateLogResponseSchema, GateViewSchema } from "../gate/gate";
import {
  CleanupFeatureResultSchema,
  MergeFeatureResultSchema,
} from "../feature-roots/feature-root";
import { TagInputSchema, TagListInputSchema } from "../threads/tags";
import {
  MAX_TASK_BODY_LENGTH,
  TaskClosedSchema,
  TaskEditSchema,
  TaskIdSchema,
  TaskKindSchema,
  TaskPrioritySchema,
  TaskRowSchema,
} from "../tasks/task";
import {
  ChatListItemSchema,
  ClosedTreeViewSchema,
  GraphEdgeSchema,
  GraphNodeSchema,
  ModelInfoSchema,
  NextRowSchema,
  PlanViewSchema,
  RootSummarySchema,
  TrackerRowSchema,
} from "./views";
import {
  CreateTerminalTabRequestSchema,
  TerminalHistoryResponseSchema,
  ListTerminalTabsResponseSchema,
  SetTerminalModelRequestSchema,
  SetTerminalThinkingRequestSchema,
  TerminalActionRequestSchema,
  TerminalCommandsResponseSchema,
  TerminalModelsResponseSchema,
  TerminalSendRequestSchema,
  TerminalTabParamsSchema,
  TerminalTabSchema,
} from "../terminal/terminal-api";
import {
  AnswerCardRequestSchema,
  AnswerCardResponseSchema,
  CardParamsSchema,
  ListCardsResponseSchema,
} from "../engine/cards";

/**
 * HTTP API contracts (spec §5.4). Every path is under `/api` and needs `Authorization: Bearer`.
 * Every mutating body carries `requestId`. Schemas exist for every endpoint so later milestones
 * only implement them. M1 implements: GET/POST /roots, GET /threads, POST /threads/:id/messages,
 * POST /threads/:id/abort, PATCH /threads/:id, GET /models. W10 adds pull, split, reopen and the
 * fork-group pull.
 */

// ---- shared pieces ----

const Text = z.string().trim().min(1);
const Title = z.string().trim().min(1).max(200);
/** Free text the agent reads (extra instructions, a split hint); bounded so it cannot flood the context. */
const Instructions = z.string().trim().min(1).max(8000);

/** FR-22a: how a message sent during an active run is delivered. */
export const WhenBusySchema = z.enum(["steer", "followUp", "interrupt"]);
export type WhenBusy = z.infer<typeof WhenBusySchema>;

/** `:id` path parameter. */
export const ThreadParamsSchema = z.object({ id: z.string().min(1) });
export type ThreadParams = z.infer<typeof ThreadParamsSchema>;

/** `:id` path parameter of `/plans/:id` (a `canopy.plans` document id). */
export const PlanParamsSchema = z.object({ id: z.string().min(1) });
export type PlanParams = z.infer<typeof PlanParamsSchema>;

/** `:groupId` path parameter. */
export const ForkGroupParamsSchema = z.object({ groupId: z.string().min(1) });
export type ForkGroupParams = z.infer<typeof ForkGroupParamsSchema>;

/** Response for a mutation that only needs acknowledging. */
export const AckResponseSchema = z.object({ ok: z.literal(true) });
export type AckResponse = z.infer<typeof AckResponseSchema>;

/** Response for a mutation that creates a thread. */
export const CreatedThreadResponseSchema = z.object({ threadId: z.string() });
export type CreatedThreadResponse = z.infer<typeof CreatedThreadResponseSchema>;

/** The most candidates an `ambiguous` file error lists (W10.7). */
export const FILE_AMBIGUOUS_CANDIDATES_MAX = 20;

/** Body of every non-2xx response. */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum([
      "bad_request",
      "unauthorized",
      "not_found",
      "conflict",
      "cycle",
      "repo_invalid",
      /** 409: a send would start a branch whose dependencies are not Done (W5.2). */
      "waiting_on_sibling",
      /** 400: a file path escapes the thread's directory or names a protected path (W10.7). */
      "invalid",
      /** 409: a file path's suffix matches more than one file; see `candidates` (W10.7). */
      "ambiguous",
      /**
       * 403: the file viewer hides a secret file (§8): `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`,
       * `*.pfx`, `id_*` (not `id_*.pub`), at any depth, unless `config.json` `files.allowSecrets`.
       */
      "secret",
      /**
       * 409: the plan was launched already (W12.3), by another `requestId` (another tab), or an
       * edit, discard or restore came after Launch. The card refetches and shows the launched state.
       */
      "plan_launched",
      /**
       * 409: `DELETE /projects/:id` while the project has live work (loop factory FR-P6); see
       * `liveThreads`. Also deleting a driver whose feature root has live work (FR-I13).
       */
      "project_busy",
      /**
       * 502: an install, update or uninstall step failed (install spec FR-30, FR-31); see
       * `outputTail`. Partial state is rolled back before this is sent.
       */
      "install_failed",
      /** 502: skills.sh or the npm registry failed or sent a response that does not parse (FR-2). */
      "catalog_unavailable",
      /**
       * 409: `POST /threads/:id/close-tree` while a thread of the tree, or a feature's driver, runs or
       * waits in the build queue; see `liveThreads`. Nothing changed.
       */
      "tree_busy",
      /** 409: another live thread has taken the task (tracker spec FR-T3); the message names it. */
      "task_taken",
      /** 409: delete refused, the task was taken or another task waits on it (FR-R8, FR-A5). */
      "task_referenced",
      /** 409: `POST /server/update` while an update builds or restarts (single-flight). */
      "update_running",
      /** 409: `POST /server/update` outside a supervised production release; see the status `reason`. */
      "update_unavailable",
      /** 409: the thread belongs to an archived Durable tree, which takes no more changes (S45). */
      "read_only",
      "internal",
    ]),
    message: z.string(),
    /** `ambiguous` only: the matching repo-relative paths, at most `FILE_AMBIGUOUS_CANDIDATES_MAX`. */
    candidates: z.array(z.string()).max(FILE_AMBIGUOUS_CANDIDATES_MAX).optional(),
    /** `project_busy` and `tree_busy` only: the threads that block the removal or the close. */
    liveThreads: z.array(LiveThreadRefSchema).optional(),
    /** `install_failed` only: the last lines of install output (FR-31). */
    outputTail: z.array(z.string()).max(INSTALL_OUTPUT_TAIL_MAX).optional(),
    /** Structured facts behind the message (F42); `files`: repo-relative paths still unmerged. */
    details: z.object({ files: z.array(z.string()).optional() }).optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
export type ApiErrorDetails = NonNullable<ApiError["error"]["details"]>;

// ---- projects (loop factory FR-P1–P10, FR-U1) ----

/** `:id` path parameter of `/projects/:id`. */
export const ProjectParamsSchema = z.object({ id: ProjectIdSchema });
export type ProjectParams = z.infer<typeof ProjectParamsSchema>;

/** GET /projects: projects without `removedAt`, by `lastUsedAt`, newest first (FR-U4). */
export const ListProjectsResponseSchema = z.object({ projects: z.array(ProjectViewSchema) });
export type ListProjectsResponse = z.infer<typeof ListProjectsResponseSchema>;

/**
 * POST /projects (FR-P2, FR-P7). `path` is checked with the FR-1 rules and resolved to its realpath.
 * `name` defaults to the folder name and `baseBranch` to the repo's current branch. A path that
 * belongs to a removed project restores it with its old id and settings. 400 `repo_invalid` for a
 * non-repo, 409 `conflict` for a path inside another project or a canopy worktree.
 */
export const AddProjectRequestSchema = z.object({
  requestId: RequestIdSchema,
  path: AbsolutePathSchema,
  name: ProjectNameSchema.optional(),
  baseBranch: BranchNameSchema.optional(),
});
export type AddProjectRequest = z.infer<typeof AddProjectRequestSchema>;

/** Response of POST and PATCH /projects. */
export const ProjectResponseSchema = z.object({ project: ProjectViewSchema });
export type ProjectResponse = z.infer<typeof ProjectResponseSchema>;

/**
 * PATCH /projects/:id. `name` and `baseBranch` are also written to the project settings file.
 * `touch: true` sets `lastUsedAt` to now (a client switched to the project).
 */
export const UpdateProjectRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    name: ProjectNameSchema.optional(),
    baseBranch: BranchNameSchema.optional(),
    touch: z.literal(true).optional(),
  })
  .refine((b) => b.name !== undefined || b.baseBranch !== undefined || b.touch === true, {
    message: "Nothing to update",
  });
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;

/**
 * DELETE /projects/:id (FR-P6, FR-P7): sets `removedAt` and tombstones every root. 409
 * `project_busy` with `liveThreads` while any thread is running, queued, waiting on a merge
 * conflict, or a driver is awake.
 */
export const RemoveProjectRequestSchema = z.object({ requestId: RequestIdSchema });
export type RemoveProjectRequest = z.infer<typeof RemoveProjectRequestSchema>;

/** POST /projects/:id/stop-all (FR-P6): abort every run and drop every queued build. */
export const StopAllProjectRequestSchema = z.object({ requestId: RequestIdSchema });

export const StartPreviewRequestSchema = z.object({
  requestId: RequestIdSchema,
  name: PreviewNameSchema,
});
export const PreviewActionRequestSchema = z.object({ requestId: RequestIdSchema });
export type StopAllProjectRequest = z.infer<typeof StopAllProjectRequestSchema>;

/** POST /projects/:id/stop-all response: thread ids whose run was aborted or build dequeued. */
export const StopAllProjectResponseSchema = z.object({
  ok: z.literal(true),
  aborted: z.array(z.string().min(1)),
  dequeued: z.array(z.string().min(1)),
});
export type StopAllProjectResponse = z.infer<typeof StopAllProjectResponseSchema>;

/**
 * Run settings a new thread starts with, picked in the composer before the thread exists (New chat,
 * Improve). Absent fields inherit root → global, as an unset thread override does.
 */
export const NewThreadSettingsSchema = z.object({
  model: ModelRefSchema.optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
});
export type NewThreadSettings = z.infer<typeof NewThreadSettingsSchema>;

/**
 * POST /projects/:id/improve (FR-I1, FR-I2): creates the project's Improve root on first use, then
 * a Discuss driver thread from `text` and `images`. Response: `CreatedThreadResponse`.
 */
export const StartProjectImproveRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    text: z.string().trim().default(""),
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
    /** The driver's run settings, set before its first message runs. */
    settings: NewThreadSettingsSchema.optional(),
    /**
     * Tracker FR-I2: the driver takes this feature task. Absent: the server files a `feature` task
     * from `text` (title from its first line, then the model's title) and the driver takes it.
     */
    taskId: TaskIdSchema.optional(),
  })
  .refine((b) => b.text.length > 0, { message: "Describe the change", path: ["text"] });
export type StartProjectImproveRequest = z.infer<typeof StartProjectImproveRequestSchema>;

// ---- settings (FR-P8, FR-P9, FR-U3) ----

/** GET and PUT /projects/:id/settings response. */
export const ProjectSettingsResponseSchema = z.object({ settings: ProjectSettingsSchema });
export type ProjectSettingsResponse = z.infer<typeof ProjectSettingsResponseSchema>;

/** PUT /projects/:id/settings: replaces the whole file. */
export const PutProjectSettingsRequestSchema = z.object({
  requestId: RequestIdSchema,
  settings: ProjectSettingsSchema,
});
export type PutProjectSettingsRequest = z.infer<typeof PutProjectSettingsRequestSchema>;

/** GET and PUT /projects/:id/engine: the engine the project's next trees run on (S41). */
export const ProjectEngineResponseSchema = z.object({ engine: NewTreeEngineSchema });
export type ProjectEngineResponse = z.infer<typeof ProjectEngineResponseSchema>;

/** PUT /projects/:id/engine. Trees that exist keep their engine. */
export const PutProjectEngineRequestSchema = z.object({
  requestId: RequestIdSchema,
  engine: NewTreeEngineSchema,
});
export type PutProjectEngineRequest = z.infer<typeof PutProjectEngineRequestSchema>;

/** Repo-local pi-check overrides. Missing fields inherit global pi-check rules. */
export const PiCheckProjectConfigSchema = z.object({
  reuse: z.boolean().optional(),
  neverReuse: z.array(z.string().min(1)).optional(),
  produces: z.array(z.string().min(1)).optional(),
  keyEnv: z.array(z.string().min(1)).optional(),
  extraKeyPaths: z.array(z.string().min(1)).optional(),
});
export type PiCheckProjectConfig = z.infer<typeof PiCheckProjectConfigSchema>;

/** GET /projects/:id/check-config response. */
export const ProjectCheckConfigResponseSchema = z.object({
  available: z.boolean(),
  config: PiCheckProjectConfigSchema,
  errors: z.array(z.string()),
});
export type ProjectCheckConfigResponse = z.infer<typeof ProjectCheckConfigResponseSchema>;

/** PUT /projects/:id/check-config request. */
export const PutProjectCheckConfigRequestSchema = z.object({
  requestId: RequestIdSchema,
  config: PiCheckProjectConfigSchema,
});
export type PutProjectCheckConfigRequest = z.infer<typeof PutProjectCheckConfigRequestSchema>;

/** GET and PUT /settings response. */
export const GlobalSettingsResponseSchema = z.object({ settings: GlobalSettingsSchema });
export type GlobalSettingsResponse = z.infer<typeof GlobalSettingsResponseSchema>;

/** PUT /settings: replaces the global settings. */
export const PutGlobalSettingsRequestSchema = z.object({
  requestId: RequestIdSchema,
  settings: GlobalSettingsSchema,
});
export type PutGlobalSettingsRequest = z.infer<typeof PutGlobalSettingsRequestSchema>;

/** GET /status?projectId= (FR-U1). Without `projectId` the counts cover every project. */
export const StatusQuerySchema = z.object({ projectId: ProjectIdSchema.optional() });
export type StatusQuery = z.infer<typeof StatusQuerySchema>;

// ---- folder browser (FR-P10) ----

/**
 * GET /fs/browse?path=. Without `path`: the browse roots themselves. 403 `invalid` for a path
 * outside the browse roots (after realpath).
 */
export const BrowseFsQuerySchema = z.object({ path: AbsolutePathSchema.optional() });
export type BrowseFsQuery = z.infer<typeof BrowseFsQuerySchema>;

/** GET /fs/browse response: the child directories of `path`, by name. */
export const BrowseFsResponseSchema = z.object({
  /** The listed folder; null when the response lists the browse roots. */
  path: AbsolutePathSchema.nullable(),
  /** The folder above `path` when it is still under a browse root; null otherwise. */
  parent: AbsolutePathSchema.nullable(),
  entries: z.array(FsEntrySchema),
});
export type BrowseFsResponse = z.infer<typeof BrowseFsResponseSchema>;

/**
 * POST /fs/git-init: `git init` a folder under the browse roots. A missing folder is created first,
 * with any missing parent folders.
 */
export const GitInitRequestSchema = z.object({
  requestId: RequestIdSchema,
  path: AbsolutePathSchema,
});
export type GitInitRequest = z.infer<typeof GitInitRequestSchema>;

export const GitInitResponseSchema = z.object({ entry: FsEntrySchema });
export type GitInitResponse = z.infer<typeof GitInitResponseSchema>;

// ---- skills and extensions (FR-S1–S7, FR-E1–E3) ----

/**
 * GET /projects/:id/skills: every detected skill, project skills shadowing global ones, by name.
 * `enabled` is the effective switch for the project; the Global tab derives its own from
 * `GlobalSettings` with `isSkillEnabled`.
 */
export const ListSkillsResponseSchema = z.object({
  skills: z.array(SkillViewSchema),
  duplicates: z.array(DuplicateSkillSchema),
});
export type ListSkillsResponse = z.infer<typeof ListSkillsResponseSchema>;

/**
 * GET /projects/:id/skills/:scope/:name/file: one detected skill's whole `SKILL.md`, for the
 * Settings preview. The server finds the file by detection, so the client never sends a path;
 * `scope` picks between a global and a project skill with the same name. 404 when the project has
 * no such skill or its file is gone.
 */
export const SkillFileParamsSchema = ProjectParamsSchema.extend({
  scope: SkillScopeSchema,
  name: SkillNameSchema,
});
export type SkillFileParams = z.infer<typeof SkillFileParamsSchema>;
export const SkillFileResponseSchema = z.object({ text: z.string() });
export type SkillFileResponse = z.infer<typeof SkillFileResponseSchema>;

/**
 * GET /projects/:id/branches: the repo's local git branches, most recent commit first, for the New
 * chat base-branch picker. `current` is the checked-out branch; null on a detached HEAD.
 */
export const ListBranchesResponseSchema = z.object({
  branches: z.array(BranchNameSchema),
  current: BranchNameSchema.nullable(),
});
export type ListBranchesResponse = z.infer<typeof ListBranchesResponseSchema>;

/** GET /projects/:id/extensions: every detected extension, by id. Detection runs no code. */
export const ListExtensionsResponseSchema = z.object({ extensions: z.array(ExtensionViewSchema) });
export type ListExtensionsResponse = z.infer<typeof ListExtensionsResponseSchema>;

// ---- close and reopen a tree ----

/**
 * POST /threads/:id/close-tree: close a whole tree. `:id` is a root HEAD, or a feature's driver
 * (which closes its feature root). The tree is the HEAD and its subtree, plus a feature's driver
 * and the driver's subtree. Close freezes it: lifecycles, fork groups and plans stay as they are, the
 * root HEAD and the driver are archived, auto-start and the driver's auto-wake are switched off,
 * and the task the driver or the root took is closed (`done` → `done`, `abandoned` → `dropped`).
 * Then every build worktree in the tree is removed, its uncommitted work kept as a WIP commit
 * (`wip: feature closed`, trailer `Canopy-WIP: close`) on its branch; branches stay.
 *
 * 404 `not_found` for an unknown thread or one that is neither a root HEAD nor a driver with a
 * feature root; 409 `conflict` for the Improve root or an already closed tree with another
 * `requestId`; 409 `tree_busy` with `liveThreads` while anything in the tree runs or is queued.
 * The same `requestId` again returns the same close (and retries any worktree left behind).
 */
export const CloseTreeRequestSchema = z.object({
  requestId: RequestIdSchema,
  outcome: CloseOutcomeSchema,
  reason: z.string().trim().max(MAX_CLOSE_REASON_LENGTH).optional(),
  /** Pi trees: close even while a node has background runs going; they are killed. */
  force: z.boolean().optional(),
});
export type CloseTreeRequest = z.infer<typeof CloseTreeRequestSchema>;

/** A WIP commit Close made on a build branch to keep a dirty worktree's work. */
export const WipCommitSchema = z.object({
  threadId: z.string().min(1),
  branch: z.string().min(1),
  sha: z.string().min(1),
});
export type WipCommit = z.infer<typeof WipCommitSchema>;

/** A worktree Close could not remove; the same `requestId` again retries it. */
export const WorktreeFailureSchema = z.object({
  threadId: z.string().min(1),
  message: z.string(),
});
export type WorktreeFailure = z.infer<typeof WorktreeFailureSchema>;

export const CloseTreeResponseSchema = z.object({
  /** The closed root HEAD (the feature root when `:id` was its driver). */
  rootId: z.string().min(1),
  closed: ClosedTreeViewSchema,
  /** Every WIP commit this close made, across retries. */
  wipCommits: z.array(WipCommitSchema),
  /** Worktrees still in place. Empty when every one is gone. */
  worktreeFailures: z.array(WorktreeFailureSchema),
});
export type CloseTreeResponse = z.infer<typeof CloseTreeResponseSchema>;

/**
 * POST /threads/:id/reopen-tree: undo Close (W10.5's `POST /threads/:id/reopen` reopens one
 * branch). `:id` is the closed root HEAD or its driver. Restores `archived`, the task, `autoStart`
 * and the driver's `autoWake` as they were before Close, and clears `closed`. WIP commits stay;
 * the next build recreates its worktree from the kept branch. 409 `conflict` when the tree is not
 * closed, unless this `requestId` already reopened it.
 */
export const ReopenTreeRequestSchema = z.object({ requestId: RequestIdSchema });
export type ReopenTreeRequest = z.infer<typeof ReopenTreeRequestSchema>;

export const ReopenTreeResponseSchema = z.object({ rootId: z.string().min(1) });
export type ReopenTreeResponse = z.infer<typeof ReopenTreeResponseSchema>;

// ---- feature roots (FR-I11, FR-M3, FR-M4) ----

/**
 * POST /threads/:id/feature-complete (FR-I11): confirm a driver's `propose_complete` card. The
 * driver writes its final summary and goes Done. 409 `conflict` when no card is pending.
 */
export const ConfirmFeatureCompleteRequestSchema = z.object({ requestId: RequestIdSchema });
export type ConfirmFeatureCompleteRequest = z.infer<typeof ConfirmFeatureCompleteRequestSchema>;

/**
 * POST /roots/:id/merge-feature (FR-M3): merge the feature branch into the project's base. 409
 * `conflict` with the refusal text for a dirty checkout or a base checked out elsewhere.
 */
export const MergeFeatureRequestSchema = z.object({ requestId: RequestIdSchema });
export type MergeFeatureRequest = z.infer<typeof MergeFeatureRequestSchema>;

/** POST /roots/:id/cleanup (FR-M4). `keep: true` is Keep: it only hides the offer. */
export const CleanupFeatureRequestSchema = z.object({
  requestId: RequestIdSchema,
  keep: z.boolean().optional(),
});
export type CleanupFeatureRequest = z.infer<typeof CleanupFeatureRequestSchema>;

/**
 * POST /threads/:id/resolve-integration (FR-M2 "I resolved it"): commit the node's open merge in
 * the feature's integration worktree. 404 `not_found` when the node has no integration conflict;
 * 409 `conflict` naming the files still unmerged. On success the node leaves Needs you.
 */
export const ResolveIntegrationRequestSchema = z.object({ requestId: RequestIdSchema });
export type ResolveIntegrationRequest = z.infer<typeof ResolveIntegrationRequestSchema>;

/** The integration merge commit on the feature branch. */
export const ResolveIntegrationResponseSchema = z.object({ sha: z.string().min(1) });
export type ResolveIntegrationResponse = z.infer<typeof ResolveIntegrationResponseSchema>;

/**
 * POST /threads/:id/agent-resolve-integration (FR-M2 "Let agent resolve"): start a run on the
 * node's conversation in the feature's integration worktree, prompted with the conflicting files
 * and both branches. When the run ends the server runs the "I resolved it" check: the node goes
 * Done, or stays Needs you while files are unmerged. 404 `not_found` when the node has no
 * integration conflict; 409 `conflict` while another resolve or run is active. The same
 * `requestId` twice starts one run.
 */
export const AgentResolveIntegrationRequestSchema = z.object({ requestId: RequestIdSchema });
export type AgentResolveIntegrationRequest = z.infer<typeof AgentResolveIntegrationRequestSchema>;

/** The thread whose run resolves the conflict (the node itself). */
export const AgentResolveIntegrationResponseSchema = z.object({ threadId: z.string().min(1) });
export type AgentResolveIntegrationResponse = z.infer<typeof AgentResolveIntegrationResponseSchema>;

// ---- roots ----

/** GET /roots?projectId=. `projectId` is optional until every root has one (loop factory FR-P4). */
export const ListRootsQuerySchema = z.object({ projectId: ProjectIdSchema.optional() });
export type ListRootsQuery = z.infer<typeof ListRootsQuerySchema>;

/** M1. GET /roots */
export const ListRootsResponseSchema = z.object({ roots: z.array(RootSummarySchema) });
export type ListRootsResponse = z.infer<typeof ListRootsResponseSchema>;

/** M1. POST /roots. `repoPath` must be absolute (§8); the server checks it contains `.git` (FR-1). */
/**
 * The task a new root works on (tracker FR-R9, FR-G1):
 * - `existing`: the root takes `taskId` when it is created. Refused with `task_taken` when another
 *   live thread holds it, and `conflict` when it is Done or Dropped. The server puts the task's
 *   title and body ahead of the first message as context.
 * - `new`: the root's first turn is told to `search_tasks`, then `take_task` a match or `file_task`
 *   with `take: true` and this kind (`auto`: the agent picks). Needs a first message.
 */
export const RootTaskRequestSchema = z.discriminatedUnion("from", [
  z.object({ from: z.literal("existing"), taskId: TaskIdSchema }),
  z.object({ from: z.literal("new"), kind: z.union([TaskKindSchema, z.literal("auto")]) }),
]);
export type RootTaskRequest = z.infer<typeof RootTaskRequestSchema>;

export const CreateRootRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    /**
     * When absent, the root starts titled with the first message's first line, and the root's model
     * then writes a short title in the background (as for an Improve driver). A rename before that
     * lands wins.
     */
    title: Title.optional(),
    repoPath: z.string().startsWith("/", { message: "repoPath must be absolute" }),
    /** The git branch the root's work starts from. Absent: the repo's checked-out branch. */
    baseBranch: z.string().min(1).optional(),
    /** Optional first message, sent in the same request. */
    message: Text.optional(),
    /** Images on the first message. Only with `message`. */
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
    /** The root's run settings, set before the first message runs. */
    settings: NewThreadSettingsSchema.optional(),
    /**
     * The project the root belongs to (loop factory FR-P3); `repoPath` must be its path. When absent,
     * the server uses the project whose path is `repoPath` and refuses when there is none.
     */
    projectId: ProjectIdSchema.optional(),
    /** The task the root works on. Absent: none. */
    task: RootTaskRequestSchema.optional(),
  })
  .refine((b) => b.title !== undefined || b.message !== undefined || b.task?.from === "existing", {
    message: "Give a title or a first message",
    path: ["title"],
  })
  .refine((b) => b.images === undefined || b.message !== undefined, {
    message: "Images need a first message",
    path: ["images"],
  })
  .refine((b) => b.task?.from !== "new" || b.message !== undefined, {
    message: "A new task needs a first message",
    path: ["task"],
  });
export type CreateRootRequest = z.infer<typeof CreateRootRequestSchema>;

/** M1. POST /roots response. */
export const CreateRootResponseSchema = z.object({ root: RootSummarySchema });
export type CreateRootResponse = z.infer<typeof CreateRootResponseSchema>;

// ---- threads ----

/** M1. GET /threads?rootId=&archived= (query strings arrive as text). */
export const ListThreadsQuerySchema = z.object({
  rootId: z.string().min(1).optional(),
  /** Loop factory FR-P4: only threads of this project. */
  projectId: ProjectIdSchema.optional(),
  /** Include archived threads. Default false. */
  archived: z.stringbool().optional(),
});
export type ListThreadsQuery = z.infer<typeof ListThreadsQuerySchema>;

/** M1. GET /threads response, sorted by last activity, newest first (FR-33). */
export const ListThreadsResponseSchema = z.object({ threads: z.array(ChatListItemSchema) });
export type ListThreadsResponse = z.infer<typeof ListThreadsResponseSchema>;

/** GET /graph?rootId= */
export const GraphQuerySchema = z.object({
  rootId: z.string().min(1).optional(),
  /** Loop factory FR-P4: without `rootId`, every root of this project. */
  projectId: ProjectIdSchema.optional(),
});
export type GraphQuery = z.infer<typeof GraphQuerySchema>;

/** GET /graph response: nodes with derived status, and edges. */
export const GraphResponseSchema = z.object({
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
});
export type GraphResponse = z.infer<typeof GraphResponseSchema>;

/**
 * M1. POST /threads/:id/messages. `mode` switches discuss → build only (§12.4).
 * Needs non-empty `text` or at least one image. The server maps it to pi-ai's
 * `UserMessage.content` (`TextContent | ImageContent` parts, text first). The whole body must fit
 * in `MAX_SEND_MESSAGE_BODY_BYTES`.
 */
export const SendMessageRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    /** Trimmed. May be empty when `images` is not. */
    text: z.string().trim().default(""),
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
    /**
     * How this message runs. Omitted: in the thread's mode, so a build thread keeps building.
     * `discuss` on a build thread runs read-only against its branch; the thread stays in build mode.
     */
    mode: ThreadModeSchema.optional(),
    /**
     * W5.2: the user confirmed starting a DRAFT branch whose dependencies are not Done. Without it
     * such a send is refused with `waiting_on_sibling`. Ignored once the branch is active.
     */
    startAnyway: z.literal(true).optional(),
    /**
     * FR-22a: what to do when a run is active. `steer` (also when absent) joins the run at its next tool
     * round (pi-durable `whenBusy: "steer"`); `followUp` starts a new turn after the run ends;
     * `interrupt` aborts the run, then sends this as a new run under the same `requestId`.
     * Ignored when the thread is idle. Optional, not defaulted, so a parsed body keeps the shape the
     * client sent; the server reads absent as `steer`.
     */
    whenBusy: WhenBusySchema.optional(),
  })
  .refine((b) => b.text.length > 0 || (b.images?.length ?? 0) > 0, {
    message: "A message needs text or at least one image",
    path: ["text"],
  });
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/** M1. POST /threads/:id/messages response. */
export const SendMessageResponseSchema = AckResponseSchema;
export type SendMessageResponse = AckResponse;

/**
 * POST /threads/:id/fork. No `anchorEntryId` means the latest entry. `execution` is written into
 * the new branch's run settings (W10.4); without it the branch inherits. `mode` is the new
 * branch's mode; without it the branch takes its parent's.
 */
export const ForkRequestSchema = z.object({
  requestId: RequestIdSchema,
  anchorEntryId: z.string().min(1).optional(),
  title: Title,
  execution: BuildExecutionSchema.optional(),
  mode: ThreadModeSchema.optional(),
});
export type ForkRequest = z.infer<typeof ForkRequestSchema>;

/** POST /threads/:id/side-quest. `mode` is the quest's mode; without it the quest discusses. */
export const SideQuestRequestSchema = z.object({
  requestId: RequestIdSchema,
  title: Title,
  instruction: Text.optional(),
  mode: ThreadModeSchema.optional(),
});
export type SideQuestRequest = z.infer<typeof SideQuestRequestSchema>;

/** POST /threads/:id/branches: add a draft branch to the open fork group. */
export const AddBranchRequestSchema = z.object({
  requestId: RequestIdSchema,
  title: Title,
  brief: Text,
  mode: ThreadModeSchema,
  /**
   * Thread ids the branch waits on. The dialog offers siblings in the same fork group only; the
   * server accepts any FR-11 target (a live thread in the same root, not the branch's descendant).
   */
  dependsOn: z.array(z.string().min(1)).optional(),
  /** Written into the branch's run settings (W10.4); without it the branch inherits. */
  execution: BuildExecutionSchema.optional(),
});
export type AddBranchRequest = z.infer<typeof AddBranchRequestSchema>;

/** POST /threads/:id/complete. Without `summary` it starts the completion turn; with it, it confirms an edited summary. */
export const CompleteRequestSchema = z.object({
  requestId: RequestIdSchema,
  summary: Text.optional(),
});
export type CompleteRequest = z.infer<typeof CompleteRequestSchema>;

/** POST /threads/:id/drop */
export const DropRequestSchema = z.object({
  requestId: RequestIdSchema,
  reason: Text.optional(),
});
export type DropRequest = z.infer<typeof DropRequestSchema>;

/** POST /forks/:groupId/cancel */
export const CancelForkRequestSchema = z.object({ requestId: RequestIdSchema });
export type CancelForkRequest = z.infer<typeof CancelForkRequestSchema>;

/**
 * POST /threads/:id/pull (W10.2): add `fromThreadId`'s summary to `:id` as one
 * `canopy.pulled_summary` entry, without starting a run. Idempotent per source thread, also with a
 * new `requestId`. 404 when either thread is unknown; 409 `conflict` when the source is not Done,
 * has no summary, or is in another root.
 */
export const PullSummaryRequestSchema = z.object({
  requestId: RequestIdSchema,
  fromThreadId: z.string().min(1),
});
export type PullSummaryRequest = z.infer<typeof PullSummaryRequestSchema>;

/**
 * POST /threads/:id/split (W10.4): Split with AI. Acknowledged at once; the splitter runs in the
 * background and its proposals arrive by push as DRAFTs in the open fork group (one is created when
 * none is open). Progress and failure show as `ForkGroupView.split`. Replay-safe by `requestId`;
 * Retry sends a new one. No `anchorEntryId` means the latest entry. `execution` goes into every
 * created branch's run settings. `mode` (the dialog's Default mode) overrides the splitter's mode on
 * every draft; without it each draft keeps the mode the splitter proposed.
 */
export const SplitRequestSchema = z.object({
  requestId: RequestIdSchema,
  hint: Instructions.optional(),
  anchorEntryId: z.string().min(1).optional(),
  execution: BuildExecutionSchema.optional(),
  mode: ThreadModeSchema.optional(),
});
export type SplitRequest = z.infer<typeof SplitRequestSchema>;

/**
 * POST /threads/:id/reopen (W10.5): make a Done branch active again, and reopen its fork group if
 * it had settled (§12). When it completes again the parent gets a synthesis with only its changed
 * summary. 404 unknown thread; 409 `conflict` when `ForkBranchView.canReopen` is false.
 */
export const ReopenRequestSchema = z.object({ requestId: RequestIdSchema });
export type ReopenRequest = z.infer<typeof ReopenRequestSchema>;

/**
 * POST /forks/:groupId/pull (W10.5, "Pull N completed now"): pull every Done branch summary the
 * parent has not pulled yet, as `canopy.pulled_summary` entries, without a reply. A no-op when
 * there is none. 404 unknown group.
 */
export const PullForkGroupRequestSchema = z.object({ requestId: RequestIdSchema });
export type PullForkGroupRequest = z.infer<typeof PullForkGroupRequestSchema>;

/**
 * Per-thread run settings. `null` clears the thread override so the value inherits
 * root → global again.
 */
export const RunSettingsPatchSchema = z.object({
  model: ModelRefSchema.nullable().optional(),
  thinkingLevel: ThinkingLevelSchema.nullable().optional(),
  needsYouMode: NeedsYouModeSchema.nullable().optional(),
  /** W10.3: Queued or Off-queue builds. */
  buildExecution: BuildExecutionSchema.nullable().optional(),
  /** W10.3: start the completion turn when a build run succeeds. Branches only. */
  autoComplete: z.boolean().nullable().optional(),
  /** W10.3: added to the agent's system context. */
  extraInstructions: Instructions.nullable().optional(),
});
export type RunSettingsPatch = z.infer<typeof RunSettingsPatchSchema>;

/**
 * M1. PATCH /threads/:id. At least one field besides `requestId`. A `mode` change records a
 * mode-change entry (FR-4); the same mode is a no-op.
 */
export const PatchThreadRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    title: Title.optional(),
    mode: ThreadModeSchema.optional(),
    dependsOn: z.array(z.string().min(1)).optional(),
    /** Archiving clears `autoStart` (FR-12a). */
    archived: z.boolean().optional(),
    settings: RunSettingsPatchSchema.optional(),
    /**
     * FR-11a tag edit: replaces the thread's `tags`. Each is normalised (`normalizeTag`), then
     * deduped; at most `MAX_TAGS_PER_THREAD`. A tag that becomes a user tag leaves `suggestedTags`.
     */
    tags: TagListInputSchema.optional(),
  })
  .refine(
    (b) =>
      b.title !== undefined ||
      b.mode !== undefined ||
      b.dependsOn !== undefined ||
      b.archived !== undefined ||
      b.settings !== undefined ||
      b.tags !== undefined,
    { message: "PATCH needs at least one field to change" },
  );
export type PatchThreadRequest = z.infer<typeof PatchThreadRequestSchema>;

/** M1. PATCH /threads/:id response: the updated chat-list row. */
export const PatchThreadResponseSchema = z.object({ thread: ChatListItemSchema });
export type PatchThreadResponse = z.infer<typeof PatchThreadResponseSchema>;

// ---- tags (FR-11a) ----

/**
 * POST /threads/:id/tags/accept: move one suggested tag to `tags`. A no-op when it is already in
 * `tags`. 409 `conflict` when it is not in `suggestedTags`, or `tags` already has
 * `MAX_TAGS_PER_THREAD`. Response: the updated chat-list row.
 */
export const AcceptTagRequestSchema = z.object({ requestId: RequestIdSchema, tag: TagInputSchema });
export type AcceptTagRequest = z.infer<typeof AcceptTagRequestSchema>;

/**
 * POST /threads/:id/tags/dismiss: remove one suggested tag and add it to `dismissedTags`, so
 * `suggest_tags` skips it for this thread from now on. A no-op when it is already dismissed. 409
 * `conflict` when it is not in `suggestedTags`. Response: the updated chat-list row.
 */
export const DismissTagRequestSchema = z.object({
  requestId: RequestIdSchema,
  tag: TagInputSchema,
});
export type DismissTagRequest = z.infer<typeof DismissTagRequestSchema>;

/** Response of tag accept and dismiss: the updated chat-list row. */
export const ThreadRowResponseSchema = z.object({ thread: ChatListItemSchema });
export type ThreadRowResponse = z.infer<typeof ThreadRowResponseSchema>;

// ---- tracker and next (W11) ----

/**
 * GET /tracker?rootId=&archived= (W11.1). A separate route, not `GET /threads`: rows carry
 * `rootTitle` and `waitsOn` short ids, which the chat list does not need. No `rootId` means every
 * root. Filters other than root and archived run in the web, from the URL. Keep it fresh by
 * refetching on `graph.patch`.
 */
export const TrackerQuerySchema = z.object({
  rootId: z.string().min(1).optional(),
  /** Loop factory FR-P4: without `rootId`, every root of this project. */
  projectId: ProjectIdSchema.optional(),
  /** Include archived threads. Default false. */
  archived: z.stringbool().optional(),
});
export type TrackerQuery = z.infer<typeof TrackerQuerySchema>;

export const TrackerResponseSchema = z.object({ rows: z.array(TrackerRowSchema) });
export type TrackerResponse = z.infer<typeof TrackerResponseSchema>;

/**
 * GET /next?rootId= (W11.2). Rows in display order (`sortNextRows`); the nav badge is
 * `rows.length`. The same rows arrive live as `next.rows` on the graph topic.
 */
export const NextQuerySchema = z.object({
  rootId: z.string().min(1).optional(),
  /** Loop factory FR-P4: without `rootId`, every root of this project. */
  projectId: ProjectIdSchema.optional(),
});
export type NextQuery = z.infer<typeof NextQuerySchema>;

export const NextResponseSchema = z.object({ rows: z.array(NextRowSchema) });
export type NextResponse = z.infer<typeof NextResponseSchema>;

/**
 * POST /threads/:id/start (W11.2 Start on a Ready row): send the thread's brief as its first
 * message, as auto-start does (FR-12a), with the same idempotency key `autostart:<threadId>`, so
 * Start and auto-start never both send. Clears `autoStart`. 409 `conflict` when the status is not
 * Ready or the thread has no brief.
 */
export const StartThreadRequestSchema = z.object({ requestId: RequestIdSchema });
export type StartThreadRequest = z.infer<typeof StartThreadRequestSchema>;

// ---- plans (W12) ----

/** GET /threads/:id/plans: every plan of the thread, any state, in creation order. */
export const ListPlansResponseSchema = z.object({ plans: z.array(PlanViewSchema) });
export type ListPlansResponse = z.infer<typeof ListPlansResponseSchema>;

/** Response of every plan mutation: the plan after the change. */
export const PlanResponseSchema = z.object({ plan: PlanViewSchema });
export type PlanResponse = z.infer<typeof PlanResponseSchema>;

/**
 * PUT /plans/:id (W12.2 Edit plan, Save): replace the branches; the plan stays pending. Branches
 * may be added, removed or edited; keys of new branches are the client's, unique in the plan.
 * Each branch is replaced whole: a field the request leaves out (`parent`, `skills`, `runFirst`,
 * `extensions`) is gone, so the client sends back the ones it has no control for (F52). A thread
 * parent's `title` is set by the server from the thread list; the one sent is ignored.
 * Thread dependencies and thread parents must be live threads in the plan's root (409 `conflict`
 * otherwise). 409
 * `plan_launched` after Launch; 409 `conflict` while discarded.
 */
export const UpdatePlanRequestSchema = z.object({
  requestId: RequestIdSchema,
  branches: PlanBranchesInputSchema,
});
export type UpdatePlanRequest = z.infer<typeof UpdatePlanRequestSchema>;

/**
 * POST /plans/:id/launch (W12.3): create every branch in the thread's open fork group (one is
 * created when none is open), in one request, with `autoStart` set and `planId` recorded. Branch
 * keys in `dependsOn` map to the new thread ids. Idempotent per `requestId`: the same id returns
 * the same plan. A different `requestId` after Launch gets 409 `plan_launched`. 409 `conflict`
 * while discarded, or when a thread dependency is no longer live.
 */
export const LaunchPlanRequestSchema = z.object({
  requestId: RequestIdSchema,
  /**
   * W12.6: the card's warnings the user launched anyway. 409 `conflict` while the plan has one
   * not listed here, as when it changed after the card was read.
   */
  confirmedWarnings: z.array(z.string()).optional(),
});
export type LaunchPlanRequest = z.infer<typeof LaunchPlanRequestSchema>;

/** POST /plans/:id/discard: pending → discarded. A no-op when discarded. 409 `plan_launched`. */
export const DiscardPlanRequestSchema = z.object({ requestId: RequestIdSchema });
export type DiscardPlanRequest = z.infer<typeof DiscardPlanRequestSchema>;

/** POST /plans/:id/restore: discarded → pending. A no-op when pending. 409 `plan_launched`. */
export const RestorePlanRequestSchema = z.object({ requestId: RequestIdSchema });
export type RestorePlanRequest = z.infer<typeof RestorePlanRequestSchema>;

/** POST /threads/:id/compact */
export const CompactRequestSchema = z.object({
  requestId: RequestIdSchema,
  instructions: Text.optional(),
});
export type CompactRequest = z.infer<typeof CompactRequestSchema>;

/**
 * M1. POST /threads/:id/abort (FR-22). Stops the thread's run, and also cancels its queued build
 * (W7.2): the queue item and its waiting message (`ChatListItem.queuedMessage`) are removed, and the
 * thread goes back to its status without the queue (idle when nothing runs). The queued message is
 * never written to the transcript. One call does both; on a thread with neither it is a no-op.
 */
export const AbortRequestSchema = z.object({ requestId: RequestIdSchema });
export type AbortRequest = z.infer<typeof AbortRequestSchema>;

/**
 * POST /threads/:id/retry (§Error handling): run a discuss thread's failed model turn again. The
 * server submits a Durable `continue` under `requestId`, so the model answers the context the failed
 * run left, with no new user message. On a build thread the retry is queued as a build, so it keeps
 * the worktree and build tools. 202 when accepted (a retried `requestId` too); 409 when the thread's
 * run has not failed, its build never started, or the conversation is busy.
 */
export const RetryRequestSchema = z.object({ requestId: RequestIdSchema });
export type RetryRequest = z.infer<typeof RetryRequestSchema>;

/** `details.kind` of a discuss tool result that asks the user to allow reading a folder. */
export const OUTSIDE_READ_REQUEST_KIND = "outside-read-request";

/**
 * `details` of that tool result (`read`, `ls`, `grep`, `run`): the path the model asked for, as
 * written, and the real folder a grant would cover.
 */
export const OutsideReadRequestDetailsSchema = z.object({
  kind: z.literal(OUTSIDE_READ_REQUEST_KIND),
  path: z.string(),
  dir: z.string().startsWith("/"),
});
export type OutsideReadRequestDetails = z.infer<typeof OutsideReadRequestDetailsSchema>;

export const OutsideReadDecisionSchema = z.enum(["allow", "deny"]);
export type OutsideReadDecision = z.infer<typeof OutsideReadDecisionSchema>;

/**
 * POST /threads/:id/outside-reads: answer an outside-read request card. `allow` adds `dir` to the
 * thread's `outsideReadGrants` (idempotent per folder), then sends `Allowed reading <dir>.`; `deny`
 * only sends `Denied reading <dir>.`. The message goes through the send-message path, so
 * `requestId` makes a replay a no-op. Secret paths stay refused whatever is granted.
 */
export const DecideOutsideReadRequestSchema = z.object({
  requestId: RequestIdSchema,
  dir: z.string().startsWith("/"),
  decision: OutsideReadDecisionSchema,
});
export type DecideOutsideReadRequest = z.infer<typeof DecideOutsideReadRequestSchema>;

/**
 * POST /threads/:id/approvals: answer a tool call that waits for approval
 * (`threads/approval.ts`). `taskId` names the parked call's tool task, from the thread view's
 * `approvals`. A call that no longer waits (answered, aborted, or finished) is a 409.
 * `grant` (only with `approve`, only for `isGrantableTool`) also approves the tree's other calls
 * of the same tool, waiting now or made while the grant lasts.
 * `allowAlways` (only with `approve`, only for a `run` call that carries `argv`) saves the argv to
 * the project's `runCommands`, so later calls that start with it run without asking; the tree's
 * waiting `run` calls it covers are approved too. A call it cannot apply to is a 400.
 */
export const DecideApprovalRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    taskId: z.number().int().positive(),
    approve: z.boolean(),
    grant: ApprovalGrantSchema.optional(),
    allowAlways: z.boolean().optional(),
  })
  .refine((body) => body.approve || body.grant === undefined, {
    message: "A denial cannot carry a grant",
    path: ["grant"],
  })
  .refine((body) => body.approve || body.allowAlways !== true, {
    message: "A denial cannot save a command",
    path: ["allowAlways"],
  });
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequestSchema>;

/**
 * POST /threads/:id/ask-answer: the user answers the ask the thread is parked on, in the
 * recipient's place (C5b). `askId` comes from the graph node's `ask`. An ask that is no longer
 * open (answered, cancelled, or replaced) is a 409.
 */
export const AnswerAskRequestSchema = z.object({
  requestId: RequestIdSchema,
  askId: z.string().min(1),
  answer: z.string().trim().min(1).max(MESSAGE_TEXT_MAX),
});
export type AnswerAskRequest = z.infer<typeof AnswerAskRequestSchema>;

/** DELETE /threads/:id. `confirm` must equal the thread title. Hides the subtree (§12.1). */
export const DeleteThreadRequestSchema = z.object({
  requestId: RequestIdSchema,
  confirm: z.string(),
});
export type DeleteThreadRequest = z.infer<typeof DeleteThreadRequestSchema>;

/** GET /threads/:id/diff: the build diff against the start point (unified diff text). */
export const DiffResponseSchema = z.object({
  branch: z.string(),
  startSha: z.string(),
  headSha: z.string().nullable(),
  patch: z.string(),
});
export type DiffResponse = z.infer<typeof DiffResponseSchema>;

/**
 * GET /threads/:id/files?path= (W10.7): a path the agent wrote, as written. Repo-relative, a suffix
 * of one (`app.ts`), or absolute inside the thread's directory.
 */
export const FileQuerySchema = z.object({ path: z.string().min(1).max(1024) });
export type FileQuery = z.infer<typeof FileQuerySchema>;

/**
 * A file read from the thread's tool directory (W10.7). Read-only.
 * - `path`: the resolved repo-relative path.
 * - `content`: UTF-8 text, cut at 512 KB (`truncated`); empty when `binary`.
 * - `size`: the file's full size in bytes.
 * - `image`: an image file (by extension) up to 8 MiB, whole and base64, for a preview.
 * - `source`: where it was read from.
 *   - `worktree`: the thread's build worktree.
 *   - `repo`: the root's checkout (the thread never had a build).
 *   - `branch`: a build thread whose worktree was removed (Done, Dropped): `git show <branch>:<path>`,
 *     suffix matches over `git ls-tree -r <branch>`. `size` is the blob's size.
 *   - `root`: that branch is gone too, so this is the root's checkout, the current version, not the
 *     thread's ("Showing the current version; this thread's branch no longer exists.").
 */
export const FileViewSchema = z.object({
  path: z.string(),
  content: z.string(),
  truncated: z.boolean(),
  binary: z.boolean(),
  size: z.int().min(0),
  image: z.object({ mimeType: z.string(), data: z.string() }).optional(),
  source: z.enum(["worktree", "repo", "branch", "root"]),
});
export type FileView = z.infer<typeof FileViewSchema>;

/** The most entries one `GET /threads/:id/entries` returns. */
export const LIST_ENTRIES_LIMIT_MAX = 200;
/** The page size of `GET /threads/:id/entries` when `limit` is absent. */
export const LIST_ENTRIES_LIMIT_DEFAULT = 50;

/** A positive decimal integer in a query string, such as a Durable `EntryId`; no sign, no leading zero. */
const PositiveIntQuery = z
  .string()
  .regex(/^[1-9][0-9]*$/, { message: "Expected a positive decimal integer" })
  .transform(Number)
  .pipe(z.int().min(1));

/**
 * GET /threads/:id/entries?minEntryId=&maxEntryId=&order=&limit=: one page of the thread's
 * conversation history, as Durable's `Conversation.entries()` without a cursor. Fork-aware: a fork's
 * history includes its parent's entries up to the fork point. Both bounds are inclusive entry ids;
 * `order` defaults to `descending` (newest first). `limit` defaults to
 * `LIST_ENTRIES_LIMIT_DEFAULT`; over `LIST_ENTRIES_LIMIT_MAX` is 400. The web's
 * `ConversationTranscript` re-queries with id bounds, so the response has no cursor.
 */
export const ListEntriesQuerySchema = z.object({
  minEntryId: PositiveIntQuery.optional(),
  maxEntryId: PositiveIntQuery.optional(),
  order: z.enum(["ascending", "descending"]).optional(),
  limit: PositiveIntQuery.pipe(z.int().max(LIST_ENTRIES_LIMIT_MAX)).default(
    LIST_ENTRIES_LIMIT_DEFAULT,
  ),
});
export type ListEntriesQuery = z.infer<typeof ListEntriesQuerySchema>;

/**
 * GET /threads/:id/entries response. `items` are Durable `EntryRecord`s in the query's order, relayed
 * unchanged; typed `unknown` here so shared does not depend on pi-durable (the web checks their
 * shape). `more` is true when Durable's page has a next page: entries past the last item may match
 * the bounds. The transcript reads `more: false` as "the history starts (or the gap ends) here".
 */
export const ListEntriesResponseSchema = z.object({
  items: z.array(z.unknown()),
  more: z.boolean(),
});
export type ListEntriesResponse = z.infer<typeof ListEntriesResponseSchema>;

/** M1. GET /models. `defaultModel` comes from ~/.pi/agent/settings.json. */
export const ListModelsResponseSchema = z.object({
  models: z.array(ModelInfoSchema),
  defaultModel: ModelRefSchema.nullable(),
});
export type ListModelsResponse = z.infer<typeof ListModelsResponseSchema>;

// ---- tasks (tracker spec `.pi/plans/tracker-tasks-spec.md` FR-T*, FR-R*) ----

/** `:id` path parameter of `/tasks/:id`. */
export const TaskParamsSchema = z.object({ id: TaskIdSchema });
/** `/tasks/:id/blockers/:blockerId`. */
export const TaskBlockerParamsSchema = z.object({ id: TaskIdSchema, blockerId: TaskIdSchema });

/** GET /projects/:id/tasks: every task, closed ones included, in creation order. */
export const ListTasksResponseSchema = z.object({ tasks: z.array(TaskRowSchema) });
export type ListTasksResponse = z.infer<typeof ListTasksResponseSchema>;

/** Response of every request that returns one task. */
export const TaskResponseSchema = z.object({ task: TaskRowSchema });
export type TaskResponse = z.infer<typeof TaskResponseSchema>;

/**
 * POST /projects/:id/tasks (FR-R10): the user's free description. The task is created at once
 * with the first line as its title and kind `question`; a background model call then sets title,
 * kind and tags unless the user has edited them first.
 */
export const CreateTaskRequestSchema = z.object({
  requestId: RequestIdSchema,
  text: z.string().trim().min(1, { message: "Describe the task" }).max(MAX_TASK_BODY_LENGTH),
  /** SP-27: set by the user in the New task dialog; the model call never sets it. */
  priority: TaskPrioritySchema.optional(),
});
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

/** PATCH /tasks/:id (FR-T8). */
export const PatchTaskRequestSchema = z.object({
  requestId: RequestIdSchema,
  edit: TaskEditSchema,
});
export type PatchTaskRequest = z.infer<typeof PatchTaskRequestSchema>;

/** POST /tasks/:id/close (FR-T5). Closing a taken task does not stop its thread. */
export const CloseTaskRequestSchema = z.object({
  requestId: RequestIdSchema,
  closed: TaskClosedSchema,
});
export type CloseTaskRequest = z.infer<typeof CloseTaskRequestSchema>;

/** POST /tasks/:id/reopen, DELETE /tasks/:id, DELETE /tasks/:id/blockers/:blockerId. */
export const TaskMutationRequestSchema = z.object({ requestId: RequestIdSchema });
export type TaskMutationRequest = z.infer<typeof TaskMutationRequestSchema>;

/** POST /tasks/:id/blockers (FR-T6): `:id` waits on `blockerId`. 409 `cycle` if it closes one. */
export const AddTaskBlockerRequestSchema = z.object({
  requestId: RequestIdSchema,
  blockerId: TaskIdSchema,
});
export type AddTaskBlockerRequest = z.infer<typeof AddTaskBlockerRequestSchema>;

/**
 * POST /tasks/:id/undo-file (FR-A5): the Filed card's Undo. Deletes a task that was never taken
 * and that no task waits on; otherwise closes it as `dropped`.
 */
export const UndoFileTaskResponseSchema = z.object({ outcome: z.enum(["deleted", "dropped"]) });
export type UndoFileTaskResponse = z.infer<typeof UndoFileTaskResponseSchema>;

/** POST /threads/:id/gate-rerun: run the latest gate commands with fresh evidence. */
export const RerunGateRequestSchema = z.object({ requestId: RequestIdSchema });
export type RerunGateRequest = z.infer<typeof RerunGateRequestSchema>;

// ---- route table ----

/**
 * Every §5.4 endpoint with its schemas. `path` is relative to `/api`. Server routes and the web
 * client read paths and schemas from here so they cannot drift.
 */
export const apiRoutes = {
  listRoots: {
    milestone: "M1",
    method: "GET",
    path: "/roots",
    query: ListRootsQuerySchema,
    response: ListRootsResponseSchema,
  },
  createRoot: {
    milestone: "M1",
    method: "POST",
    path: "/roots",
    body: CreateRootRequestSchema,
    response: CreateRootResponseSchema,
  },
  listThreads: {
    milestone: "M1",
    method: "GET",
    path: "/threads",
    query: ListThreadsQuerySchema,
    response: ListThreadsResponseSchema,
  },
  graph: {
    milestone: "later",
    method: "GET",
    path: "/graph",
    query: GraphQuerySchema,
    response: GraphResponseSchema,
  },
  sendMessage: {
    milestone: "M1",
    method: "POST",
    path: "/threads/:id/messages",
    params: ThreadParamsSchema,
    body: SendMessageRequestSchema,
    response: SendMessageResponseSchema,
  },
  fork: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/fork",
    params: ThreadParamsSchema,
    body: ForkRequestSchema,
    response: CreatedThreadResponseSchema,
  },
  sideQuest: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/side-quest",
    params: ThreadParamsSchema,
    body: SideQuestRequestSchema,
    response: CreatedThreadResponseSchema,
  },
  addBranch: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/branches",
    params: ThreadParamsSchema,
    body: AddBranchRequestSchema,
    response: CreatedThreadResponseSchema,
  },
  complete: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/complete",
    params: ThreadParamsSchema,
    body: CompleteRequestSchema,
    response: AckResponseSchema,
  },
  drop: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/drop",
    params: ThreadParamsSchema,
    body: DropRequestSchema,
    response: AckResponseSchema,
  },
  cancelFork: {
    milestone: "later",
    method: "POST",
    path: "/forks/:groupId/cancel",
    params: ForkGroupParamsSchema,
    body: CancelForkRequestSchema,
    response: AckResponseSchema,
  },
  pull: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/pull",
    params: ThreadParamsSchema,
    body: PullSummaryRequestSchema,
    response: AckResponseSchema,
  },
  split: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/split",
    params: ThreadParamsSchema,
    body: SplitRequestSchema,
    response: AckResponseSchema,
  },
  reopen: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/reopen",
    params: ThreadParamsSchema,
    body: ReopenRequestSchema,
    response: AckResponseSchema,
  },
  pullForkGroup: {
    milestone: "later",
    method: "POST",
    path: "/forks/:groupId/pull",
    params: ForkGroupParamsSchema,
    body: PullForkGroupRequestSchema,
    response: AckResponseSchema,
  },
  patchThread: {
    milestone: "M1",
    method: "PATCH",
    path: "/threads/:id",
    params: ThreadParamsSchema,
    body: PatchThreadRequestSchema,
    response: PatchThreadResponseSchema,
  },
  compact: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/compact",
    params: ThreadParamsSchema,
    body: CompactRequestSchema,
    response: AckResponseSchema,
  },
  abort: {
    milestone: "M1",
    method: "POST",
    path: "/threads/:id/abort",
    params: ThreadParamsSchema,
    body: AbortRequestSchema,
    response: AckResponseSchema,
  },
  retry: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/retry",
    params: ThreadParamsSchema,
    body: RetryRequestSchema,
    response: AckResponseSchema,
  },
  decideOutsideRead: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/outside-reads",
    params: ThreadParamsSchema,
    body: DecideOutsideReadRequestSchema,
    response: AckResponseSchema,
  },
  decideApproval: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/approvals",
    params: ThreadParamsSchema,
    body: DecideApprovalRequestSchema,
    response: AckResponseSchema,
  },
  answerAsk: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/ask-answer",
    params: ThreadParamsSchema,
    body: AnswerAskRequestSchema,
    response: AckResponseSchema,
  },
  deleteThread: {
    milestone: "later",
    method: "DELETE",
    path: "/threads/:id",
    params: ThreadParamsSchema,
    body: DeleteThreadRequestSchema,
    response: AckResponseSchema,
  },
  rerunGate: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/gate-rerun",
    params: ThreadParamsSchema,
    body: RerunGateRequestSchema,
    response: GateViewSchema,
  },
  gateLog: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/gate-log",
    params: ThreadParamsSchema,
    response: GateLogResponseSchema,
  },
  diff: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/diff",
    params: ThreadParamsSchema,
    response: DiffResponseSchema,
  },
  file: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/files",
    params: ThreadParamsSchema,
    query: FileQuerySchema,
    response: FileViewSchema,
  },
  listEntries: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/entries",
    params: ThreadParamsSchema,
    query: ListEntriesQuerySchema,
    response: ListEntriesResponseSchema,
  },
  listModels: {
    milestone: "M1",
    method: "GET",
    path: "/models",
    response: ListModelsResponseSchema,
  },
  acceptTag: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/tags/accept",
    params: ThreadParamsSchema,
    body: AcceptTagRequestSchema,
    response: ThreadRowResponseSchema,
  },
  dismissTag: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/tags/dismiss",
    params: ThreadParamsSchema,
    body: DismissTagRequestSchema,
    response: ThreadRowResponseSchema,
  },
  tracker: {
    milestone: "later",
    method: "GET",
    path: "/tracker",
    query: TrackerQuerySchema,
    response: TrackerResponseSchema,
  },
  next: {
    milestone: "later",
    method: "GET",
    path: "/next",
    query: NextQuerySchema,
    response: NextResponseSchema,
  },
  startThread: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/start",
    params: ThreadParamsSchema,
    body: StartThreadRequestSchema,
    response: AckResponseSchema,
  },
  listPlans: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/plans",
    params: ThreadParamsSchema,
    response: ListPlansResponseSchema,
  },
  updatePlan: {
    milestone: "later",
    method: "PUT",
    path: "/plans/:id",
    params: PlanParamsSchema,
    body: UpdatePlanRequestSchema,
    response: PlanResponseSchema,
  },
  launchPlan: {
    milestone: "later",
    method: "POST",
    path: "/plans/:id/launch",
    params: PlanParamsSchema,
    body: LaunchPlanRequestSchema,
    response: PlanResponseSchema,
  },
  discardPlan: {
    milestone: "later",
    method: "POST",
    path: "/plans/:id/discard",
    params: PlanParamsSchema,
    body: DiscardPlanRequestSchema,
    response: PlanResponseSchema,
  },
  restorePlan: {
    milestone: "later",
    method: "POST",
    path: "/plans/:id/restore",
    params: PlanParamsSchema,
    body: RestorePlanRequestSchema,
    response: PlanResponseSchema,
  },
  // ---- loop factory: projects, settings, status, folder browser ----
  listProjects: {
    milestone: "later",
    method: "GET",
    path: "/projects",
    response: ListProjectsResponseSchema,
  },
  addProject: {
    milestone: "later",
    method: "POST",
    path: "/projects",
    body: AddProjectRequestSchema,
    response: ProjectResponseSchema,
  },
  updateProject: {
    milestone: "later",
    method: "PATCH",
    path: "/projects/:id",
    params: ProjectParamsSchema,
    body: UpdateProjectRequestSchema,
    response: ProjectResponseSchema,
  },
  removeProject: {
    milestone: "later",
    method: "DELETE",
    path: "/projects/:id",
    params: ProjectParamsSchema,
    body: RemoveProjectRequestSchema,
    response: AckResponseSchema,
  },
  stopAllProject: {
    milestone: "later",
    method: "POST",
    path: "/projects/:id/stop-all",
    params: ProjectParamsSchema,
    body: StopAllProjectRequestSchema,
    response: StopAllProjectResponseSchema,
  },
  startProjectImprove: {
    milestone: "later",
    method: "POST",
    path: "/projects/:id/improve",
    params: ProjectParamsSchema,
    body: StartProjectImproveRequestSchema,
    response: CreatedThreadResponseSchema,
  },
  getProjectSettings: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/settings",
    params: ProjectParamsSchema,
    response: ProjectSettingsResponseSchema,
  },
  putProjectSettings: {
    milestone: "later",
    method: "PUT",
    path: "/projects/:id/settings",
    params: ProjectParamsSchema,
    body: PutProjectSettingsRequestSchema,
    response: ProjectSettingsResponseSchema,
  },
  getProjectEngine: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/engine",
    params: ProjectParamsSchema,
    response: ProjectEngineResponseSchema,
  },
  putProjectEngine: {
    milestone: "later",
    method: "PUT",
    path: "/projects/:id/engine",
    params: ProjectParamsSchema,
    body: PutProjectEngineRequestSchema,
    response: ProjectEngineResponseSchema,
  },
  getProjectCheckConfig: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/check-config",
    params: ProjectParamsSchema,
    response: ProjectCheckConfigResponseSchema,
  },
  putProjectCheckConfig: {
    milestone: "later",
    method: "PUT",
    path: "/projects/:id/check-config",
    params: ProjectParamsSchema,
    body: PutProjectCheckConfigRequestSchema,
    response: ProjectCheckConfigResponseSchema,
  },
  getGlobalSettings: {
    milestone: "later",
    method: "GET",
    path: "/settings",
    response: GlobalSettingsResponseSchema,
  },
  putGlobalSettings: {
    milestone: "later",
    method: "PUT",
    path: "/settings",
    body: PutGlobalSettingsRequestSchema,
    response: GlobalSettingsResponseSchema,
  },
  getStatus: {
    milestone: "later",
    method: "GET",
    path: "/status",
    query: StatusQuerySchema,
    response: StatusViewSchema,
  },
  browseFs: {
    milestone: "later",
    method: "GET",
    path: "/fs/browse",
    query: BrowseFsQuerySchema,
    response: BrowseFsResponseSchema,
  },
  gitInit: {
    milestone: "later",
    method: "POST",
    path: "/fs/git-init",
    body: GitInitRequestSchema,
    response: GitInitResponseSchema,
  },
  // ---- loop factory: skills, extensions, feature roots ----
  listSkills: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/skills",
    params: ProjectParamsSchema,
    response: ListSkillsResponseSchema,
  },
  readSkillFile: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/skills/:scope/:name/file",
    params: SkillFileParamsSchema,
    response: SkillFileResponseSchema,
  },
  listBranches: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/branches",
    params: ProjectParamsSchema,
    response: ListBranchesResponseSchema,
  },
  listExtensions: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/extensions",
    params: ProjectParamsSchema,
    response: ListExtensionsResponseSchema,
  },
  // ---- installs: skills and pi packages (.pi/plans/skills-packages-install-spec.md) ----
  searchSkillCatalog: {
    milestone: "later",
    method: "GET",
    path: "/catalog/skills",
    query: SearchSkillsQuerySchema,
    response: SearchSkillsResponseSchema,
  },
  searchPackageCatalog: {
    milestone: "later",
    method: "GET",
    path: "/catalog/packages",
    query: SearchPackagesQuerySchema,
    response: SearchPackagesResponseSchema,
  },
  previewInstall: {
    milestone: "later",
    method: "POST",
    path: "/installs/preview",
    body: PreviewInstallRequestSchema,
    response: InstallPreviewSchema,
  },
  install: {
    milestone: "later",
    method: "POST",
    path: "/installs",
    body: InstallRequestSchema,
    response: InstallResponseSchema,
  },
  checkInstallUpdates: {
    milestone: "later",
    method: "POST",
    path: "/installs/check-updates",
    body: CheckUpdatesRequestSchema,
    response: CheckUpdatesResponseSchema,
  },
  previewInstallUpdate: {
    milestone: "later",
    method: "POST",
    path: "/installs/update-preview",
    body: PreviewUpdateRequestSchema,
    response: UpdatePreviewSchema,
  },
  applyInstallUpdate: {
    milestone: "later",
    method: "POST",
    path: "/installs/update",
    body: ApplyUpdateRequestSchema,
    response: InstallResponseSchema,
  },
  uninstall: {
    milestone: "later",
    method: "POST",
    path: "/installs/uninstall",
    body: UninstallRequestSchema,
    response: UninstallResponseSchema,
  },
  /** A fresh single-use pairing link for the Pair a device QR code (`auth/pair-link.ts`). */
  createPairLink: {
    milestone: "later",
    method: "POST",
    path: "/pair-links",
    body: CreatePairLinkRequestSchema,
    response: CreatePairLinkResponseSchema,
  },
  restartStatus: {
    milestone: "later",
    method: "GET",
    path: "/server/restart",
    response: RestartStatusResponseSchema,
  },
  restartServer: {
    milestone: "later",
    method: "POST",
    path: "/server/restart",
    body: RestartRequestSchema,
    response: AckResponseSchema,
  },
  updateStatus: {
    milestone: "later",
    method: "GET",
    path: "/server/update",
    response: UpdateStatusSchema,
  },
  startUpdate: {
    milestone: "later",
    method: "POST",
    path: "/server/update",
    body: UpdateRequestSchema,
    response: UpdateStatusSchema,
  },
  confirmFeatureComplete: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/feature-complete",
    params: ThreadParamsSchema,
    body: ConfirmFeatureCompleteRequestSchema,
    response: AckResponseSchema,
  },
  closeTree: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/close-tree",
    params: ThreadParamsSchema,
    body: CloseTreeRequestSchema,
    response: CloseTreeResponseSchema,
  },
  reopenTree: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/reopen-tree",
    params: ThreadParamsSchema,
    body: ReopenTreeRequestSchema,
    response: ReopenTreeResponseSchema,
  },
  mergeFeature: {
    milestone: "later",
    method: "POST",
    path: "/roots/:id/merge-feature",
    params: ThreadParamsSchema,
    body: MergeFeatureRequestSchema,
    response: MergeFeatureResultSchema,
  },
  cleanupFeature: {
    milestone: "later",
    method: "POST",
    path: "/roots/:id/cleanup",
    params: ThreadParamsSchema,
    body: CleanupFeatureRequestSchema,
    response: CleanupFeatureResultSchema,
  },
  resolveIntegration: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/resolve-integration",
    params: ThreadParamsSchema,
    body: ResolveIntegrationRequestSchema,
    response: ResolveIntegrationResponseSchema,
  },
  agentResolveIntegration: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/agent-resolve-integration",
    params: ThreadParamsSchema,
    body: AgentResolveIntegrationRequestSchema,
    response: AgentResolveIntegrationResponseSchema,
  },
  listTasks: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/tasks",
    params: ProjectParamsSchema,
    response: ListTasksResponseSchema,
  },
  createTask: {
    milestone: "later",
    method: "POST",
    path: "/projects/:id/tasks",
    params: ProjectParamsSchema,
    body: CreateTaskRequestSchema,
    response: TaskResponseSchema,
  },
  getTask: {
    milestone: "later",
    method: "GET",
    path: "/tasks/:id",
    params: TaskParamsSchema,
    response: TaskResponseSchema,
  },
  patchTask: {
    milestone: "later",
    method: "PATCH",
    path: "/tasks/:id",
    params: TaskParamsSchema,
    body: PatchTaskRequestSchema,
    response: TaskResponseSchema,
  },
  closeTask: {
    milestone: "later",
    method: "POST",
    path: "/tasks/:id/close",
    params: TaskParamsSchema,
    body: CloseTaskRequestSchema,
    response: TaskResponseSchema,
  },
  reopenTask: {
    milestone: "later",
    method: "POST",
    path: "/tasks/:id/reopen",
    params: TaskParamsSchema,
    body: TaskMutationRequestSchema,
    response: TaskResponseSchema,
  },
  deleteTask: {
    milestone: "later",
    method: "DELETE",
    path: "/tasks/:id",
    params: TaskParamsSchema,
    body: TaskMutationRequestSchema,
    response: AckResponseSchema,
  },
  addTaskBlocker: {
    milestone: "later",
    method: "POST",
    path: "/tasks/:id/blockers",
    params: TaskParamsSchema,
    body: AddTaskBlockerRequestSchema,
    response: TaskResponseSchema,
  },
  removeTaskBlocker: {
    milestone: "later",
    method: "DELETE",
    path: "/tasks/:id/blockers/:blockerId",
    params: TaskBlockerParamsSchema,
    body: TaskMutationRequestSchema,
    response: TaskResponseSchema,
  },
  undoFileTask: {
    milestone: "later",
    method: "POST",
    path: "/tasks/:id/undo-file",
    params: TaskParamsSchema,
    body: TaskMutationRequestSchema,
    response: UndoFileTaskResponseSchema,
  },
  /** Tree workflow M1: per-tree turn, token and Needs-you metrics. */
  treeMetrics: {
    milestone: "later",
    method: "GET",
    path: "/roots/:id/metrics",
    params: ThreadParamsSchema,
    response: TreeMetricsSchema,
  },
  /** Chat side panel SP-5 to SP-8, SP-10: one thread's context, usage, tool calls and turns. */
  threadStats: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/stats",
    params: ThreadParamsSchema,
    response: ThreadStatsSchema,
  },
  /** Previews (`.pi/plans/preview-spec.md`): the project's commands and this thread's previews. */
  threadPreviews: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    response: ThreadPreviewsResponseSchema,
  },
  /** Starts preview `name` for the thread, or returns the one already running. */
  startPreview: {
    milestone: "later",
    method: "POST",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    body: StartPreviewRequestSchema,
    response: PreviewViewSchema,
  },
  stopPreview: {
    milestone: "later",
    method: "POST",
    path: "/previews/:previewId/stop",
    params: PreviewParamsSchema,
    body: PreviewActionRequestSchema,
    response: PreviewViewSchema,
  },
  /** A scratch-worktree preview moves to the thread's newest commit and restarts. */
  refreshPreview: {
    milestone: "later",
    method: "POST",
    path: "/previews/:previewId/refresh",
    params: PreviewParamsSchema,
    body: PreviewActionRequestSchema,
    response: PreviewViewSchema,
  },
  previewLog: {
    milestone: "later",
    method: "GET",
    path: "/previews/:previewId/log",
    params: PreviewParamsSchema,
    response: PreviewLogResponseSchema,
  },
  /**
   * Background runs (`plan_multi`, reviews, headless subagents) a pi node or a Terminal tab
   * (`terminal:<tabId>`) started, oldest first. Empty for any other thread.
   */
  listBackgroundRuns: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/background-runs",
    params: ThreadParamsSchema,
    response: ListBackgroundRunsResponseSchema,
  },
  /** One member's prompt or final output, as markdown. */
  backgroundMemberFile: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/background-runs/:runId/members/:key/:file",
    params: BackgroundMemberParamsSchema,
    response: BackgroundMemberFileResponseSchema,
  },
  /** The project's open Terminal tabs, oldest first. */
  listTerminalTabs: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/terminal/tabs",
    params: ProjectParamsSchema,
    response: ListTerminalTabsResponseSchema,
  },
  /**
   * The pi sessions saved for the project's checkout in pi's own folder, newest first, including
   * ones a `pi` in a terminal started.
   */
  terminalHistory: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/terminal/history",
    params: ProjectParamsSchema,
    response: TerminalHistoryResponseSchema,
  },
  /** Opens a tab on a new pi session in the project's checkout, or resumes `resumeFile`. */
  createTerminalTab: {
    milestone: "later",
    method: "POST",
    path: "/projects/:id/terminal/tabs",
    params: ProjectParamsSchema,
    body: CreateTerminalTabRequestSchema,
    response: TerminalTabSchema,
  },
  /** Prompt, steer or follow up; the reply streams on the `thread` topic `terminal:<tabId>`. */
  sendTerminal: {
    milestone: "later",
    method: "POST",
    path: "/terminal/:tabId/send",
    params: TerminalTabParamsSchema,
    body: TerminalSendRequestSchema,
    response: AckResponseSchema,
  },
  abortTerminal: {
    milestone: "later",
    method: "POST",
    path: "/terminal/:tabId/abort",
    params: TerminalTabParamsSchema,
    body: TerminalActionRequestSchema,
    response: AckResponseSchema,
  },
  /** Compacts the tab's context; the ack comes once the compaction finished. */
  compactTerminal: {
    milestone: "later",
    method: "POST",
    path: "/terminal/:tabId/compact",
    params: TerminalTabParamsSchema,
    body: TerminalActionRequestSchema,
    response: AckResponseSchema,
  },
  /** `/` autocomplete: pi's `get_commands` for the tab's session, then the TUI built-ins. */
  terminalCommands: {
    milestone: "later",
    method: "GET",
    path: "/terminal/:tabId/commands",
    params: TerminalTabParamsSchema,
    response: TerminalCommandsResponseSchema,
  },
  /** The model picker: models with auth configured, with their thinking levels. */
  terminalModels: {
    milestone: "later",
    method: "GET",
    path: "/terminal/:tabId/models",
    params: TerminalTabParamsSchema,
    response: TerminalModelsResponseSchema,
  },
  /** Switches the tab's model; the tab comes back with the thinking level pi clamped to it. */
  setTerminalModel: {
    milestone: "later",
    method: "POST",
    path: "/terminal/:tabId/model",
    params: TerminalTabParamsSchema,
    body: SetTerminalModelRequestSchema,
    response: TerminalTabSchema,
  },
  /** Sets the tab's thinking level; the tab comes back with the level clamped to the model. */
  setTerminalThinking: {
    milestone: "later",
    method: "POST",
    path: "/terminal/:tabId/thinking",
    params: TerminalTabParamsSchema,
    body: SetTerminalThinkingRequestSchema,
    response: TerminalTabSchema,
  },
  /** Closes the session and the tab; the session file stays in History. */
  closeTerminalTab: {
    milestone: "later",
    method: "POST",
    path: "/terminal/:tabId/close",
    params: TerminalTabParamsSchema,
    body: TerminalActionRequestSchema,
    response: AckResponseSchema,
  },
  /** The open cards (extension dialogs, approvals, asks) of the project's Terminal tabs. */
  listProjectCards: {
    milestone: "later",
    method: "GET",
    path: "/projects/:id/cards",
    params: ProjectParamsSchema,
    response: ListCardsResponseSchema,
  },
  /**
   * Answers a card. `deliveredLive` is false when the session had stopped waiting: the answer
   * starts a new prompt instead. 409 `conflict` for a withdrawn card; an answered card returns its
   * stored answer.
   */
  answerCard: {
    milestone: "later",
    method: "POST",
    path: "/cards/:cardId/answer",
    params: CardParamsSchema,
    body: AnswerCardRequestSchema,
    response: AnswerCardResponseSchema,
  },
  /** Settings: the pi release the hosts load, the running hosts, and the deny-lists. */
  engineStatus: {
    milestone: "later",
    method: "GET",
    path: "/engine/status",
    response: EngineStatusSchema,
  },
  /**
   * Replaces one host class's deny-list. Sessions opened afterwards use it; running sessions keep
   * their extensions. Returns the new status.
   */
  setDenyList: {
    milestone: "later",
    method: "PUT",
    path: "/engine/deny-list",
    body: SetDenyListRequestSchema,
    response: EngineStatusSchema,
  },
  /** The archived Durable trees (S45): read-only, shown from their snapshot. */
  listArchivedRoots: {
    milestone: "later",
    method: "GET",
    path: "/archive/roots",
    response: ArchivedRootsResponseSchema,
  },
} as const satisfies Record<string, ApiRoute>;

/** Shape of one `apiRoutes` entry. Mutating methods must declare a body. */
export type ApiRoute =
  | {
      milestone: "M1" | "later";
      method: "GET";
      path: string;
      params?: z.ZodType;
      query?: z.ZodType;
      response: z.ZodType;
    }
  | {
      milestone: "M1" | "later";
      method: "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      params?: z.ZodType;
      body: z.ZodType<{ requestId: unknown }>;
      response: z.ZodType;
    };

export type ApiRouteName = keyof typeof apiRoutes;

/**
 * Routes whose body may carry base64 images. The server lets them through up to
 * `MAX_SEND_MESSAGE_BODY_BYTES` instead of the small default limit. `endpoints.test.ts` fails
 * when a route's body schema has an `images` field and the route is missing here.
 */
export const IMAGE_BODY_ROUTES = [
  "sendMessage",
  "createRoot",
  "startProjectImprove",
  "sendTerminal",
] as const satisfies readonly ApiRouteName[];
