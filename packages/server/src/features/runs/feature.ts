/**
 * The runs server feature (slice M1.6): what a discuss run can use, and the routes that start and
 * stop runs.
 *
 * Harness contribution (spec §6.4):
 * - the `context-economy` extension (filters, caveman and condensed-milk sections, `recall`);
 * - the skills participant's extension when `participants.skills` is set (the `skills` section,
 *   FR-S3);
 * - the `pi-extensions` dispatcher when `piExtensions` is wired (loop factory FR-E7): the thread's
 *   enabled pi extensions. Its `runEnded` is called after every run, failed and aborted included,
 *   and `dispose` on close;
 * - `participants.features`' extensions, in the order given (loop factory: the Improve driver's
 *   `feature_driver` section, FR-I3);
 * - the `canopy` extension: the discuss tools (`read`, `ls`, `grep`, `run`; FR-17, §12.2),
 *   `ask_user` (§12.3), and the `canopy.context` section (FR-19);
 * - `conversationCreated`: a new top-level conversation gets the default model
 *   (`settings.json`, spec §6.5) and `maxTurns` 30 (§6.9). Forks and task-owned conversations keep
 *   what they inherit (`AgentState.maxTurns`, pi-durable `dist/harness/types.d.ts:515-519`).
 *
 * Run end: pi-durable skips `afterRun` for a failed or aborted run, so the run tracker reports every
 * run end and this feature calls each internal `runEnded` (builds, pi extensions, agent resolve)
 * and every participant's `runEnded` from there (F15, F58).
 *
 * Sections render in extension order, then `instructions` (`Agent.sections`,
 * `dist/harness/types.d.ts:551-575`). The constant context-economy sections come first so the
 * cached prompt prefix stays the same when a thread is renamed.
 *
 * Build mode (M4.2): the `canopy-build` extension ({@link createBuildExtension}) is installed as an
 * optional extension. `mode: "build"` sends go through the build queue ({@link createBuildRuns}),
 * whose launch selects it on the thread in place of `canopy`.
 *
 * Routes: `POST /threads/:id/messages`, `POST /threads/:id/abort` (spec §5.4), and
 * `POST /threads/:id/retry` (§Error handling: Retry on a failed model turn).
 */
import { createRootPromoter } from "@/features/feature-roots/promote/promote-root";
import {
  branchTip,
  createLandingLocks,
  landingTargetOf,
} from "@/features/feature-roots/merge/landing";
import { homedir } from "node:os";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createMaskingExtension } from "@/features/context-economy/masking/masking-extension";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type AgentChange,
  configure,
  defineExtension,
  type DocumentReader,
  type Extension,
  type Harness,
} from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type AckResponse, type DiffResponse } from "@pi-canopy/shared/api/endpoints";
import { DEFAULT_NEEDS_YOU_MODE, type NeedsYouMode } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { agentRole } from "@pi-canopy/shared/threads/thread-role";
import type { ThreadAccess } from "@pi-canopy/shared/tree-metrics/thread-stats";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { type BuildLimits, DEFAULT_BUILD_CAP, type ProjectOf } from "@/features/build/queue";
import type { ModelConfig } from "@/features/models/model-config";
import { defaultModelsPaths } from "@/features/models/paths";
import type { CavemanMode } from "@/features/context-economy/sections";
import { createContextEconomy } from "@/features/context-economy/context-economy";
import { type CheckQueue, createCheckQueue } from "@/features/checks/check-queue";
import { createGateProgressTracker } from "@/features/checks/gate-progress";
import { createModelReviewer, type ReviewManual } from "@/features/checks/manual-review";
import { createJournalStore, type JournalStore } from "@/features/journal/journal-store";
import { createRecordDecisionTool, createTreeRecallTool } from "@/features/journal/journal-tools";
import { type AskTracker, createAskTracker } from "@/features/journal/messaging/ask-tracker";
import type { Messaging } from "@/features/journal/messaging/messaging";
import { createMessagingTools } from "@/features/journal/messaging/messaging-tools";
import {
  BRANCH_READ_TOOL_NAME,
  createOpenReplyConversation,
  replyForOf,
} from "@/features/journal/messaging/reply-for";
import { REPLY_TOOL_NAME } from "@pi-canopy/shared/journal/messaging";
import { createReadTools } from "./tools/read-tools";
import type { ThreadProjection, ThreadRuntimeSource } from "@/features/threads/views/projection";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { PiDriverTrees } from "@/features/feature-roots/driver-trees";
import { runsOnPi } from "@pi-canopy/shared/engine/tree-engine";
import type { PiNodeSends } from "./messaging/pi-node-sends";
import { createPiHeadMail, type PiHeadMail, type PiHeadMailResult } from "./messaging/pi-head-mail";
import { createAutoStart } from "@/features/threads/lifecycle/auto-start";
import { missingPathRefusal, type ProjectPaths } from "@/features/threads/lifecycle/project-path";
import type { ExtensionsFeature, RunExtensions } from "@/features/extensions/feature";
import type { SkillsAtSend } from "@/features/skills/send-skills";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";
import {
  type AgentResolve,
  type AgentResolveIntegration,
  createAgentResolve,
  registerAgentResolveRoute,
} from "./agent-resolve";
import { createAskUserTools } from "./ask-user";
import type { TreeUpkeep } from "@/features/feature-roots/merge/tree-upkeep";
import type { removeWorktree } from "@/features/build/worktrees";
import { type TreeCheck, createTreeCheck } from "@/features/checks/tree-check";
import { CHECK_LOG_DIR, readGateLog } from "@/features/checks/gate-log";
import type { GateLogResponse, GateView } from "@pi-canopy/shared/gate/gate";
import { createRippleRerun, rippleReads } from "@/features/threads/lifecycle/ripple-rerun";
import { recordUserSend } from "@/features/threads/forks/user-turn";
import {
  type RegressionWatch,
  watchRegressions,
} from "@/features/threads/lifecycle/regressions/regression-watch";
import { createTreeUpkeepService } from "@/features/feature-roots/merge/tree-upkeep-service";
import { type BuildRuns, createBuildRuns } from "./build-runs";
import { createBuildExtension, createFeatureBuildExtension } from "./build-tools";
import {
  type CompactionMode,
  createVccCompactionExtension,
} from "@/features/context-economy/compaction/compaction-extension";
import { defaultCavemanConfigPath, loadCavemanMode } from "./caveman-config";
import { createCanopyContextSection, threadGraphFromProjection } from "./canopy-context";
import { createProjectContextSection } from "./project-context";
import {
  createMessageService,
  type MessageService,
  type SendInput,
  type SendResult,
} from "./messages";
import { createRunTracker, recentRequestIds, type RunTracker } from "./run-tracker";
import { turnStarterOf } from "@/features/tree-metrics/classify-turn";
import {
  type PiApprovals,
  registerApprovalRoute,
  type SaveRunCommandResult,
} from "./approvals/approval-route";
import { registerAskAnswerRoute } from "./messaging/ask-answer-route";
import { type ApprovalTracker, createApprovalTracker } from "./approvals/approval-tracker";
import { createApprovalGrants } from "./approvals/approval-grants";
import { setAsideApprovals } from "./approvals/set-aside";
import { createOutputLimitExtension } from "./output-limit/output-limit";
import type { RunParticipant } from "./run-snapshots";
import { discussBranches, discussSource } from "./tools/discuss-source";
import { createDiscussEditExtension } from "@/features/discuss-edit/discuss-edit-tools";
import {
  createEditWorktrees,
  type EditWorktreeDeps,
  worktreeSnapshot,
} from "@/features/discuss-edit/edit-worktree";
import { createEditLanding, type EditLandingDeps } from "@/features/discuss-edit/edit-landing";
import { readRepoScripts } from "./tools/repo-scripts";
import { createDiscussHooks, createDiscussTools, type DiscussTarget } from "./tools/discuss-tools";
import { type CommitSha, resolveBranchHead, resolveCommit } from "./tools/git-tree";
import { createScratchWorktrees } from "./tools/scratch";
import { nodeProcessEnv, serverKeyOf } from "./processes/node-processes";
import { createProcessReaper, type ProcessReaper } from "./processes/process-reaper";
import type { RunInstall } from "./tools/scratch-deps";
import type { OutsideAccess } from "./tools/outside-paths";
import { grantedDirs } from "./outside-reads/grants";
import { registerOutsideReadRoute } from "./outside-reads/outside-read-route";
import { nodeOwns, ownsViewOf } from "./owns-guard";
import {
  createModelCheapAnswer,
  createNodeMessaging,
  rosterOf,
  routeViewOf,
  runtimeOpenAsk,
  slotHoldingRuns,
} from "./messaging/node-messaging";
import { allowlistAccess } from "./thread-access";
import { type RunAllowlist, withSavedCommands } from "./tools/argv-policy";
import type { RunCommand } from "@pi-canopy/shared/projects/settings";
import { CANOPY_EXTENSION } from "./agent-for";
import { liveWorktreeOf, type PreviewTarget } from "./preview-target";

/** C5b: the only extension a Done node's reply fork selects. */
const REPLY_EXTENSION = "canopy-reply";

/** Spend cap for a discuss run (spec §6.9). */
export const DISCUSS_MAX_TURNS = 30;

/**
 * The skills feature as a run participant (`SkillsFeature` fits): its extension, its run end, and
 * the picked skills at a thread's first send (loop factory FR-S5 run-first, FR-S7 missing-skill
 * notice). `skillsAtSend` is a required field here, so the skills section cannot be wired without
 * it.
 */
export type SkillsParticipant = RunParticipant & { readonly skillsAtSend: SkillsAtSend };

/**
 * Other features' extensions that every conversation selects, by install slot. Each participant's
 * `runEnded` is called after every run end, failed and aborted ones too. Both keys are required,
 * so a composition states what it leaves out.
 */
export type RunParticipants = {
  /**
   * Installed after context-economy and before the pi extensions, so its per-run text follows the
   * constant sections and precedes `canopy_context`, which changes more often. `undefined`: no
   * skills section, and sends carry no skill blocks.
   */
  readonly skills: SkillsParticipant | undefined;
  /**
   * Installed after the pi extensions and before `canopy`, in this order (the Improve driver's
   * section, FR-I3).
   */
  readonly features: readonly RunParticipant[];
};

/** For a composition with no skills and no feature participants (tests). */
export const NO_RUN_PARTICIPANTS: RunParticipants = { skills: undefined, features: [] };

export type RunsFeatureOptions = {
  /**
   * The threads feature, listed before this one: its projection and run settings (W10.3) are read
   * from `routes` on. The global Needs-you mode is its option.
   */
  readonly threads: Pick<ThreadsFeature, "projection" | "settings"> &
    Partial<Pick<ThreadsFeature, "branches" | "plans" | "journal" | "digest" | "finishDone">>;
  /** caveman-milk mode. Default: read from `cavemanConfigPath`. */
  readonly cavemanMode?: CavemanMode;
  /** Default `~/.config/caveman-milk-pi.json`. */
  readonly cavemanConfigPath?: string;
  /**
   * M3: `vcc` (default) answers automatic compactions with a pi-vcc summary and no model call;
   * `llm` leaves every compaction to Durable's LLM summarizer.
   */
  readonly compaction?: CompactionMode;
  /**
   * M3: mask old tool results and arguments on requests that find a cold prompt cache (default
   * true). `false` sends every request unmasked.
   */
  readonly masking?: boolean;
  /**
   * The pi agent dir whose AGENTS.md leads the `project_context` section. `false`: no section, so
   * tests never read the user's files. Default: pi's agent dir.
   */
  readonly projectContextAgentDir?: string | false;
  /**
   * The pi trees drivers launched: a driver's roster lists their HEADs and its `send` reaches them.
   * Read per message; undefined until the pi feature is built.
   */
  readonly piHeads?: () => PiDriverTrees | undefined;
  /**
   * Where the composer's messages and Stop for a `pt_` id go. Read per request; unwired or not yet
   * built: such an id is `not_found`.
   */
  readonly piNodes?: () => PiNodeSends | undefined;
  /** The skills and feature participants (see {@link RunParticipants}). */
  readonly participants: RunParticipants;
  /**
   * The pi extensions dispatcher (loop factory FR-E7), built in `harness` and installed after the
   * skills extension and before `canopy`. Unwired: no pi extensions.
   */
  readonly piExtensions?: Pick<ExtensionsFeature, "dispatcher">;
  /**
   * Wraps the run-state source the projection reads (loop factory FR-M2: an open integration
   * conflict shows Needs you). Applied once in `routes`. Default: the source as is.
   */
  readonly wrapRuntime?: (source: ThreadRuntimeSource) => ThreadRuntimeSource;
  /**
   * The project registry, for loop factory §8: `send` and auto-start refuse while the thread's
   * project folder is missing. Called per send, after `routes`. Unwired: no check.
   */
  readonly projects?: { readonly service: () => ProjectPaths };
  /** Multi-tree Grow FR-X1: a project's driver wave cap, which an ask to a driver respects. */
  readonly driverWaveCap?: (projectId: string) => Promise<number | undefined>;
  /**
   * The commands `run` allows besides git reads and `rg` (§12.2), for the thread's repo at `commit`.
   * Default: the repository's own check scripts at that commit (`tools/repo-scripts.ts`).
   */
  readonly allowlistFor?: (root: {
    readonly rootId: string;
    readonly repoPath: string;
    readonly commit: CommitSha;
  }) => RunAllowlist | Promise<RunAllowlist>;
  /**
   * The commands the user saved for the project of root `rootId` ("Always allow" on a `run`
   * approval card), added to `allowlistFor`'s. Read per call, so a save applies at once. Unwired:
   * none.
   */
  readonly savedRunCommands?: (rootId: string) => Promise<readonly RunCommand[]>;
  /** Save `argv` for the project of thread `threadId`. Unwired: "Always allow" is refused. */
  readonly saveRunCommand?: (threadId: string, argv: RunCommand) => Promise<SaveRunCommandResult>;
  /** Pi nodes' approvals, answered through the same route. Read per request. */
  readonly piApprovals?: () => PiApprovals | undefined;
  /**
   * Build slot limits (loop factory FR-Q2), read at every pump. Default: `maxConcurrentBuilds`
   * (else 2) per project, and no project limits.
   */
  readonly buildLimits?: () => BuildLimits;
  /** The project of a thread, for its project's build limit. Default: none (one bucket). */
  readonly projectOf?: ProjectOf;
  /** Hears every run end, failed and aborted ones too, after the participants (U7 spawns). */
  readonly runEnded?: (threadId: string) => void;
  /** Replaces the dependency install in new build worktrees; tests use it to avoid a package manager. */
  readonly runInstall?: RunInstall;
  /** Replaces build worktree removal; tests hold it to overlap a removal with a launch. */
  readonly removeWorktree?: typeof removeWorktree;
  /** Feature merge (FR-M2), for "Let agent resolve". Absent: the route answers 404. */
  readonly integration?: () => AgentResolveIntegration;
  /**
   * Outside reads (discuss tools on `/` and `~/` paths): the home `~` expands to (default
   * `os.homedir()`) and the paths never readable besides the built-in deny-list (default: config
   * dir, data dir, and the pi CLI `auth.json`, as the files feature protects).
   */
  readonly outsideReads?: {
    readonly home?: string;
    readonly protectedPaths?: readonly string[];
  };
};

/** Check-script allowlists by `repoPath@commit`; a commit's files never change. */
const MAX_CACHED_ALLOWLISTS = 64;

export type RunsFeature = ServerFeature & {
  /**
   * Send a message as `POST /threads/:id/messages` does: build enters the build queue, discuss
   * passes the build gate first. Available from this feature's `routes` hook on; throws before.
   */
  send(threadId: string, input: SendInput & { readonly mode: ThreadMode }): Promise<SendResult>;
  /** Runs and build slots now, for `GET /status` (FR-Q3). Available from `routes` on; throws before. */
  activity(): RunActivity;
  /**
   * Stop a thread as `POST /threads/:id/abort` does: cancel its queued build (W7.2), then abort its
   * run. Accepted when nothing is queued or running. Available from `routes` on; throws before.
   */
  stop(threadId: string): Promise<SendResult>;
  /** What thread `threadId`'s agent may run (side panel): its shell or its `run` allowlist. */
  threadAccess(threadId: string): Promise<ThreadAccess>;
  /** A pi HEAD's message to its driver (option1-rewrite slice 39f). Available from `routes` on. */
  piHeadMail(mail: PiHeadMail): Promise<PiHeadMailResult>;
  /** Where thread `threadId`'s preview runs (`./preview-target`); undefined without a repo. */
  previewTarget(threadId: string): Promise<PreviewTarget | undefined>;
};

const NO_ACCESS: ThreadAccess = { kind: "none" };

/** Thread ids by what they are doing now. */
export type RunActivity = {
  /** Threads whose run is active, every mode. */
  readonly active: readonly string[];
  /** Build threads holding a slot (off-queue builds hold none). */
  readonly buildsRunning: readonly string[];
  /** Build threads waiting for a slot, in queue order (off-queue items excluded). */
  readonly buildsQueued: readonly string[];
};

/** The agent settings of a new top-level thread: the default model (§6.5) and the turn cap (§6.9). */
function threadDefaults(modelConfig: ModelConfig): AgentChange {
  const model = modelConfig.defaultModel;
  return {
    maxTurns: DISCUSS_MAX_TURNS,
    ...(model === undefined ? {} : { model: { provider: model.provider, modelId: model.id } }),
  };
}

function failure(result: Exclude<SendResult, { kind: "accepted" }>): Response {
  switch (result.kind) {
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
    case "conflict":
      return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
    case "waiting_on_sibling":
      return apiErrorResponse({ status: 409, code: "waiting_on_sibling", message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

export function createRunsFeature(options: RunsFeatureOptions): RunsFeature {
  const context = BACKGROUND_CONTEXT;
  const needsYouMode = (threadId: string): NeedsYouMode =>
    options.threads.settings(threadId)?.needsYouMode ?? DEFAULT_NEEDS_YOU_MODE;
  // K4: where each node's gate is; read into the runtime for the Checking status.
  const gateProgress = createGateProgressTracker((threadId) =>
    options.threads.projection().runtimeChanged(threadId),
  );
  const scriptAllowlists = new Map<string, Promise<RunAllowlist>>();
  const allowlistFor =
    options.allowlistFor ??
    (({ repoPath, commit }: { repoPath: string; commit: CommitSha }) => {
      const key = `${repoPath}@${commit}`;
      let found = scriptAllowlists.get(key);
      if (found === undefined) {
        if (scriptAllowlists.size >= MAX_CACHED_ALLOWLISTS) scriptAllowlists.clear();
        found = readRepoScripts({ repoPath, commit }, context);
        scriptAllowlists.set(key, found);
      }
      return found;
    });
  /** The repo's commands plus the ones saved for the root's project. */
  const targetAllowlist = async (root: {
    readonly rootId: string;
    readonly repoPath: string;
    readonly commit: CommitSha;
  }): Promise<RunAllowlist> => {
    const [repo, saved] = await Promise.all([
      allowlistFor(root),
      options.savedRunCommands?.(root.rootId) ?? [],
    ]);
    return withSavedCommands(repo, saved);
  };
  const { skills, features } = options.participants;
  const participants = skills === undefined ? features : [skills, ...features];

  // Tools of a resumed run can execute before `routes` runs (`createServer` resumes the Harness
  // first), so they wait for the projection here.
  let provideProjection: (projection: ThreadProjection) => void = () => undefined;
  const projectionReady = new Promise<ThreadProjection>((resolve) => {
    provideProjection = resolve;
  });
  let tracker: RunTracker | undefined;
  let approvalTracker: ApprovalTracker | undefined;
  // Tree-wide grants of an approval ("15 min", "until done"), read by every approval gate and
  // written by the approval route. The projection is read per call, so it may come later.
  const grants = createApprovalGrants({
    thread: (id) => options.threads.projection().thread(id)?.doc,
  });
  /** Tree workflow C5a: open asks between nodes, and the service behind ask/reply/send. */
  let askTracker: AskTracker | undefined;
  let messaging: Messaging | undefined;
  let piHeadMail: ((mail: PiHeadMail) => Promise<PiHeadMailResult>) | undefined;
  let builds: BuildRuns | undefined;
  let agentResolve: AgentResolve | undefined;
  let unsubscribe: (() => void) | undefined;
  let stopAutoStart: (() => void) | undefined;
  // U5: regression checks; tree upkeep queues a tree check after a base merge.
  let regressions: RegressionWatch | undefined;
  let sendWith: RunsFeature["send"] | undefined;
  let stopWith: RunsFeature["stop"] | undefined;
  // Set by `harness`, read by `routes`.
  let extensionsFor: { canopy: Extension; build: Extension } | undefined;
  /** C5b: a Done node's reply fork selects only this extension (`reply`, `branch_read`). */
  let replyExtension: Extension | undefined;
  /** Set by `routes`; `branch_read` reads the fork's `canopy.replyFor` doc through it. */
  let docReader: Pick<DocumentReader, "snapshot"> | undefined;
  /** Set by `routes`; masking writes its entries through it. */
  let maskingHarness: Pick<Harness, "conversation"> | undefined;
  let piExtensions: RunExtensions | undefined;
  let dataDir = "";
  /** Tags every node shell so its leftover processes can be found (`processes/`); set in `harness`. */
  let processKey = "";
  const processEnv = (threadId: string) => nodeProcessEnv(processKey, threadId);
  let reaper: ProcessReaper | undefined;
  /** The tree journal (tree workflow C1); set in `routes`, which runs before any tool call. */
  let journal: JournalStore | undefined;
  // U4b: one lock per tree branch, shared by finish's landing and tree upkeep's base merge.
  const landingLocks = createLandingLocks();
  // Set by `routes`, read per landing.
  let treeUpkeep: TreeUpkeep | undefined;
  // Tree-roles O2: whether a worktree holding a tree branch may move with a landing (an idle
  // HEAD's own build worktree). Set by `routes`, read per landing.
  let landsInPlace: ((path: string) => boolean) | undefined;
  // U5: the per-tree check worktree, set with the check queue; `routes` hands it to the ripple.
  let treeCheck: TreeCheck | undefined;
  // K8: reviews `acceptManual` bars on the node's own model until K9 adds a review role.
  let reviewer: ReviewManual | undefined;
  // Set by `harness` from the server paths.
  let protectedPaths: readonly string[] = [];
  /** Tree-roles §4.4: set in `routes`, once the projection and the promoter exist. */
  let checkQueue: CheckQueue | undefined;
  let landingDeps: EditLandingDeps | undefined;
  // Tree-roles FR-DE5: a Discuss node's edits land when its run ends.
  const editLanding = createEditLanding(() => landingDeps);
  let editDeps: EditWorktreeDeps | undefined;
  const editWorktrees = createEditWorktrees(() => {
    if (editDeps === undefined) throw new Error("runs: a Discuss edit before routes");
    return editDeps;
  });

  // Roots store `baseSha` short (`git rev-parse --short`); the tools need the full id. A root's
  // repo never changes, so each lookup runs git once.
  const fullShas = new Map<string, Promise<CommitSha | undefined>>();
  function fullSha(repoPath: string, baseSha: string): Promise<CommitSha | undefined> {
    const key = `${repoPath}\0${baseSha}`;
    let found = fullShas.get(key);
    if (found === undefined) {
      found = resolveCommit(repoPath, baseSha, context);
      fullShas.set(key, found);
      found.then(
        (sha) => sha === undefined && fullShas.delete(key),
        () => fullShas.delete(key),
      );
    }
    return found;
  }

  async function resolveTarget({
    conversationId,
  }: {
    conversationId: number;
  }): Promise<DiscussTarget | undefined> {
    const projection = await projectionReady;
    await projection.ready();
    const thread = projection.thread(String(conversationId));
    if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
    const root = projection.thread(thread.doc.rootId)?.doc;
    const repo = root?.repo;
    if (repo === undefined) return undefined;
    // Tree-roles FR-DE3: a node with an edit worktree reads (and runs in) that worktree.
    const edit = thread.doc.discussEdit;
    if (edit !== undefined) {
      const snapshot = await worktreeSnapshot(edit.worktree, context);
      if (snapshot !== undefined) {
        return {
          repoPath: repo.path,
          commit: snapshot,
          worktree: edit.worktree,
          rootId: thread.doc.rootId,
          threadId: thread.id,
          allowlist: await targetAllowlist({
            rootId: thread.doc.rootId,
            repoPath: repo.path,
            commit: snapshot,
          }),
        };
      }
    }
    const parentId = thread.doc.parentId;
    const parent = parentId === null ? undefined : projection.thread(parentId)?.doc;
    const source = discussSource({ thread: thread.doc, root, parent });
    // A parent's build branch is deleted at cleanup; a deleted branch falls through to the next.
    const { branches, baseCommitFallback } = discussBranches(source);
    let commit: CommitSha | undefined;
    for (const branch of branches) {
      commit = await resolveBranchHead(repo.path, branch, context);
      if (commit !== undefined) break;
    }
    if (commit === undefined && baseCommitFallback) commit = await fullSha(repo.path, repo.baseSha);
    if (commit === undefined) return undefined;
    return {
      repoPath: repo.path,
      commit,
      rootId: thread.doc.rootId,
      threadId: thread.id,
      allowlist: await targetAllowlist({ rootId: thread.doc.rootId, repoPath: repo.path, commit }),
    };
  }

  async function threadAccess(threadId: string): Promise<ThreadAccess> {
    const projection = await projectionReady;
    await projection.ready();
    const thread = projection.thread(threadId);
    if (thread === undefined) return NO_ACCESS;
    if (thread.doc.mode === "build") return { kind: "shell", run: "build" };
    if (agentRole(thread.doc, (id) => projection.thread(id)?.doc).edits) {
      return { kind: "shell", run: "discuss" };
    }
    const target = await resolveTarget({ conversationId: thread.conversationId });
    if (target === undefined) return NO_ACCESS;
    const [repo, saved] = await Promise.all([
      allowlistFor({ rootId: target.rootId, repoPath: target.repoPath, commit: target.commit }),
      options.savedRunCommands?.(target.rootId) ?? [],
    ]);
    return allowlistAccess({ repo: repo.commands, saved });
  }

  async function previewTarget(threadId: string): Promise<PreviewTarget | undefined> {
    const projection = await projectionReady;
    await projection.ready();
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
    const live = await liveWorktreeOf(thread.doc);
    if (live !== undefined) return { kind: "worktree", path: live };
    const target = await resolveTarget({ conversationId: thread.conversationId });
    if (target === undefined) return undefined;
    return {
      kind: "commit",
      repoPath: target.repoPath,
      rootId: target.rootId,
      threadId: target.threadId,
      commit: target.commit,
    };
  }

  async function resolveOutside({
    conversationId,
  }: {
    conversationId: number;
  }): Promise<OutsideAccess | undefined> {
    const projection = await projectionReady;
    await projection.ready();
    const thread = projection.thread(String(conversationId));
    if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
    return {
      home: options.outsideReads?.home ?? homedir(),
      protectedPaths,
      grants: grantedDirs(thread.doc),
    };
  }

  return {
    name: "runs",
    send(threadId, input) {
      if (sendWith === undefined) throw new Error("runs: send before routes");
      return sendWith(threadId, input);
    },
    stop(threadId) {
      if (stopWith === undefined) throw new Error("runs: stop before routes");
      return stopWith(threadId);
    },
    piHeadMail(mail) {
      if (piHeadMail === undefined) throw new Error("runs: piHeadMail before routes");
      return piHeadMail(mail);
    },
    threadAccess,
    previewTarget,
    activity() {
      if (tracker === undefined || builds === undefined)
        throw new Error("runs: activity before routes");
      const { scheduler } = builds;
      return {
        active: tracker.activeRuns(),
        buildsRunning: scheduler.running(),
        buildsQueued: scheduler
          .queued()
          .filter((threadId) => scheduler.position(threadId) !== null),
      };
    },
    async harness({ paths, modelConfig, log }) {
      const mode =
        options.cavemanMode ??
        (await loadCavemanMode(options.cavemanConfigPath ?? defaultCavemanConfigPath()));
      const economy = createContextEconomy({
        dataDir: paths.dataDir,
        mode,
        telemetry: {
          recall: (event) => log.info(event, "context economy: recall"),
          repeated: (event) => log.info(event, "context economy: repeated call"),
        },
      });
      protectedPaths = options.outsideReads?.protectedPaths ?? [
        paths.configDir,
        paths.dataDir,
        defaultModelsPaths().authJson,
      ];
      const worktrees = createScratchWorktrees({ dataDir: paths.dataDir });
      processKey = serverKeyOf(paths.dataDir);
      const messagingService = (): Messaging => {
        if (messaging === undefined) throw new Error("runs: messaging before routes");
        return messaging;
      };
      const checks = createCheckQueue({
        logDir: join(paths.dataDir, CHECK_LOG_DIR),
      });
      checkQueue = checks;
      const discussTools = createDiscussTools({
        resolveTarget,
        resolveOutside,
        worktrees,
        checks,
        grants,
        processEnv,
      });
      const graph = threadGraphFromProjection(
        () => options.threads.projection(),
        (threadId) =>
          rosterOf(
            routeViewOf({
              projection: options.threads.projection(),
              plans: () => options.threads.plans?.(),
              journal: () => journal,
              ...(options.piHeads === undefined ? {} : { piHeads: options.piHeads }),
            }),
            threadId,
          ),
      );
      // AGENTS.md for discuss and build alike: a build node reads it at its worktree's commit.
      const projectContext =
        options.projectContextAgentDir === false
          ? []
          : [
              createProjectContextSection(
                options.projectContextAgentDir === undefined
                  ? {}
                  : { agentDir: options.projectContextAgentDir },
              ),
            ];
      const canopy = defineExtension({
        name: CANOPY_EXTENSION,
        tools: [
          ...discussTools,
          ...createAskUserTools(),
          createRecordDecisionTool(),
          createTreeRecallTool(() => journal),
          ...createMessagingTools(messagingService),
        ],
        // The projection exists once `routes` ran; sections render only after that.
        sections: [createCanopyContextSection(graph), ...projectContext],
        hooks: createDiscussHooks(resolveTarget, grants),
      });
      treeCheck = createTreeCheck({ worktrees, queue: checks });
      const discussEdit = createDiscussEditExtension({
        edits: editWorktrees,
        log,
        context,
        protectedPaths: () => protectedPaths,
        grants,
      });
      const build = createBuildExtension({
        graph,
        log,
        protectedPaths: () => protectedPaths,
        checks,
        gateProgress,
        review: () => reviewer,
        journal: () => journal,
        digest: options.threads.digest,
        owns: (threadId) =>
          nodeOwns(ownsViewOf(options.threads.projection(), options.threads.plans?.()), threadId),
        messaging: messagingService,
        landing: landingLocks,
        inPlace: (path) => landsInPlace?.(path) === true,
        upkeep: () => treeUpkeep,
        done: () => options.threads.finishDone,
        sections: projectContext,
        grants,
      });
      replyExtension = defineExtension({
        name: REPLY_EXTENSION,
        tools: [
          ...createMessagingTools(messagingService).filter((tool) => tool.name === REPLY_TOOL_NAME),
          ...createReadTools({
            resolveTree: async (request) => {
              const nodeId =
                docReader === undefined
                  ? undefined
                  : await replyForOf(docReader, request.conversationId, request.context);
              if (nodeId === undefined) return undefined;
              const target = await resolveTarget({ conversationId: Number(nodeId) });
              return target === undefined
                ? undefined
                : { repoPath: target.repoPath, commit: target.commit };
            },
            read: {
              name: BRANCH_READ_TOOL_NAME,
              description:
                "Read a file from your own branch as you left it when you finished. You cannot change it.",
            },
          }).filter((tool) => tool.name === BRANCH_READ_TOOL_NAME),
        ],
      });
      extensionsFor = { canopy, build };
      dataDir = paths.dataDir;
      // Every tool name canopy installs itself, read from the real registrations. A pi extension's
      // tool with one of these names is never registered (it would shadow canopy's).
      const reservedToolNames = new Set(
        [
          economy.extension,
          ...(skills === undefined ? [] : [skills.extension]),
          ...features.map((participant) => participant.extension),
          canopy,
          build,
          CodingTools,
        ].flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)),
      );
      piExtensions = await options.piExtensions?.dispatcher({
        paths,
        log,
        reservedToolNames,
        discussCwd: async (threadId) => {
          const target = await resolveTarget({ conversationId: Number(threadId) });
          if (target === undefined) return undefined;
          const worktree = await worktrees.ensure(target, context);
          if (worktree.ok) return worktree.path;
          log.warn(
            { threadId, reason: worktree.reason },
            "no scratch worktree: extension tools refuse",
          );
          return undefined;
        },
      });
      return {
        extensions: [
          economy.extension,
          // First among the beforeRequest hooks: it matches the request against stored entries.
          ...((options.masking ?? true)
            ? [
                createMaskingExtension({
                  conversation: async (id, at) => maskingHarness?.conversation(id, at),
                  context,
                  log: {
                    step: (step) => {
                      if (step.applied > 0) economy.telemetry?.markMasked(step.conversationId);
                      log.info(
                        step,
                        "masking: placeholders sent (cold cache or large results), write scheduled",
                      );
                    },
                    writeFailed: ({ conversationId, error }) =>
                      log.warn({ conversationId, err: error }, "masking: write failed"),
                    blocked: (blocked) =>
                      log.info(blocked, "masking: blocked a call that carries a placeholder"),
                  },
                }).extension,
              ]
            : []),
          // A reply cut off at the output limit is retried instead of ending the run quietly.
          createOutputLimitExtension(),
          ...(skills === undefined ? [] : [skills.extension]),
          ...(piExtensions === undefined ? [] : [piExtensions.extension]),
          // After the pi extensions: an adapted summary or cancel wins; observers still run first.
          ...((options.compaction ?? "vcc") === "vcc"
            ? [
                createVccCompactionExtension({
                  log: ({ error, ...entry }) =>
                    error === undefined
                      ? log.info(entry, "pi-vcc compaction: summary placed, no model call")
                      : log.warn({ ...entry, err: error }, "pi-vcc compaction failed: LLM summary"),
                }),
              ]
            : []),
          ...features.map((participant) => participant.extension),
          canopy,
        ],
        optionalExtensions: [build, createFeatureBuildExtension(), replyExtension, discussEdit],
        // The coding tools' environment: the agent `cwd`, which only a build launch sets (the
        // thread's worktree). Discuss conversations have none, so they get no environment.
        env: (target) =>
          target.cwd === undefined
            ? undefined
            : new NodeExecutionEnv({
                cwd: target.cwd,
                shellEnv: { ...scrubbedEnv(), ...processEnv(String(target.conversationId)) },
              }),
        conversationCreated: async (tx, conversation) => {
          if (conversation.parent !== undefined || conversation.owner !== undefined) return;
          await configure(tx, conversation.id, threadDefaults(modelConfig));
        },
      };
    },
    routes({ api, harness, storage, models, modelConfig, log }) {
      docReader = harness;
      maskingHarness = harness;
      journal = options.threads.journal?.() ?? createJournalStore({ harness, storage, context });
      // K9: reviews and cheap answers use the small model when one is configured.
      const smallModel = (threadId: string) =>
        modelConfig.roleModels?.small ??
        options.threads.settings(threadId)?.model ??
        modelConfig.defaultModel;
      reviewer = createModelReviewer(models, smallModel);
      const projection = options.threads.projection();
      provideProjection(projection);
      // A dev server or watcher a node starts outlives its command; stop it when the node is done.
      reaper = createProcessReaper({
        serverKey: processKey,
        projection,
        log: (message) => log.warn(message),
      });
      reaper
        .start()
        .catch((error: unknown) => log.warn({ error }, "node process cleanup failed at start"));
      treeUpkeep = createTreeUpkeepService({
        harness,
        projection,
        journal: () => journal,
        locks: landingLocks,
        log: (message) => log.warn(message),
        queueReruns: (rootId) => regressions?.queueTree(rootId),
        context,
      });
      const runTracker = createRunTracker({
        harness,
        projection,
        needsYouMode,
        // Every run end, failed and aborted ones too: pi-durable skips `afterRun` for those.
        runEnded: (threadId) => {
          builds?.runEnded(threadId);
          piExtensions?.runEnded(threadId);
          agentResolve?.runEnded(threadId);
          for (const participant of participants) participant.runEnded(threadId);
          void editLanding.runEnded(threadId);
          reaper?.runEnded(threadId);
          options.runEnded?.(threadId);
        },
        turnStarter: turnStarterOf,
        bootRequestIds: (conversationId) => recentRequestIds(storage, conversationId, context),
        log,
        context,
      });
      landsInPlace = (path) =>
        projection.threads().some(
          (t) =>
            t.doc.kind === "head" &&
            t.doc.deletedAt === undefined &&
            // FR-DE2: a HEAD's Discuss edits use the same feature worktree as its builds.
            (t.doc.build?.worktree === path || t.doc.discussEdit?.worktree === path) &&
            runTracker.runtime(t.id).run !== "active",
        );
      tracker = runTracker;
      const approvals = createApprovalTracker({
        harness,
        changed: (threadId) => projection.runtimeChanged(threadId),
        log,
        context,
      });
      approvalTracker = approvals;
      const asks = createAskTracker({ harness, log, context });
      askTracker = asks;
      // Waiting on B: a parked asker's runtime changes with its ask.
      asks.subscribe((threadId) => projection.runtimeChanged(threadId));
      const nodeMessaging = createNodeMessaging({
        harness,
        projection,
        plans: () => options.threads.plans?.(),
        journal: () => journal,
        asks,
        running: (threadId) => runTracker.runtime(threadId).run === "active",
        ...(options.threads.digest === undefined ? {} : { digest: options.threads.digest }),
        openReplyConversation: createOpenReplyConversation({
          harness,
          conversationOf: (threadId) => projection.thread(threadId)?.conversationId,
          extension: () => replyExtension,
          context,
        }),
        cheapAnswer: createModelCheapAnswer(models, smallModel),
        context,
        ...(options.driverWaveCap === undefined ? {} : { waveCap: options.driverWaveCap }),
        ...(options.piHeads === undefined ? {} : { piHeads: options.piHeads }),
      });
      messaging = nodeMessaging;
      piHeadMail = createPiHeadMail({
        harness,
        projection,
        running: (threadId) => runTracker.runtime(threadId).run === "active",
        now: Date.now,
        context,
      });
      // Run state from the tracker; queue position, start failures and conflicts from the builds.
      const runtime: ThreadRuntimeSource = (threadId) => {
        const run = {
          ...runTracker.runtime(threadId),
          approvals: approvals.approvals(threadId),
          gate: gateProgress.get(threadId),
          openAsk: runtimeOpenAsk(asks.open(threadId), (id) => projection.thread(id)?.doc.title),
        };
        const build = builds?.runtime(threadId);
        if (build === undefined) return run;
        return {
          ...run,
          queuePosition: build.queuePosition,
          queuedMessage: build.queuedMessage,
          lastRunFailure: run.lastRunFailure ?? build.lastRunFailure,
          needsYou: run.needsYou ?? build.needsYou,
          behindDep: build.behindDep,
        };
      };
      projection.setRuntimeSource(options.wrapRuntime?.(runtime) ?? runtime, async () => {
        await Promise.all([runTracker.ready(), approvals.ready(), asks.ready()]);
      });
      const messages: MessageService = createMessageService({
        harness,
        projection,
        models,
        log,
        context,
        threadDefaults: () => threadDefaults(modelConfig),
        // F49, F53: a project's default model just saved reaches this send (the snapshot is
        // written through before the save resolves).
        settings: (threadId) => options.threads.settings(threadId),
        skillsAtSend: skills?.skillsAtSend,
      });

      if (extensionsFor === undefined) throw new Error("runs: routes ran before harness");
      const promote = createRootPromoter({ harness, projection, context });
      editDeps = { harness, projection, promote, dataDir, context };
      if (checkQueue === undefined) throw new Error("runs: routes ran before harness");
      landingDeps = {
        harness,
        projection,
        checks: checkQueue,
        locks: landingLocks,
        inPlace: (path) => landsInPlace?.(path) === true,
        progress: gateProgress.reporter,
        afterLanding: (rootId) => void treeUpkeep?.afterLanding(rootId),
        log,
        context,
      };
      const buildRuns = createBuildRuns({
        harness,
        projection,
        promote,
        messages,
        dataDir,
        buildExtension: extensionsFor.build,
        limits:
          options.buildLimits ??
          (() => ({
            globalCap: modelConfig.maxConcurrentBuilds ?? DEFAULT_BUILD_CAP,
            projectLimit: () => undefined,
          })),
        ...(options.projectOf === undefined ? {} : { projectOf: options.projectOf }),
        ...(options.runInstall === undefined ? {} : { runInstall: options.runInstall }),
        ...(options.removeWorktree === undefined ? {} : { removeWorktree: options.removeWorktree }),
        // C5a: a run parked on an ask holds no invocation, so it leaves its build slot free.
        activeRuns: () =>
          slotHoldingRuns(runTracker.activeRuns(), (id) => asks.open(id) !== undefined),
        isRunActive: (threadId) => runTracker.runtime(threadId).run === "active",
        settings: (threadId) => options.threads.settings(threadId),
        log,
        context,
      });
      builds = buildRuns;
      // An ask opening frees a slot; one closing takes it back. Either way the queue looks again.
      asks.subscribe(() => buildRuns.scheduler.kick());
      // Loop factory §8: no model work while the project's folder is missing.
      const refusal = async (
        threadId: string,
      ): Promise<Exclude<SendResult, { kind: "accepted" }> | undefined> => {
        if (options.projects === undefined) return undefined;
        const message = await missingPathRefusal({
          projection,
          projects: options.projects.service(),
          threadId,
        });
        return message === undefined ? undefined : { kind: "conflict", message };
      };
      // A send with no mode continues in the thread's mode: a build thread keeps building.
      const modeOf = async (threadId: string, mode: ThreadMode | undefined) => {
        if (mode !== undefined) return mode;
        await projection.ready();
        return projection.thread(threadId)?.doc.mode ?? "discuss";
      };
      const deliver: NonNullable<typeof sendWith> = async (threadId, { mode, ...input }) => {
        const refused = await refusal(threadId);
        if (refused !== undefined) return refused;
        if ((await modeOf(threadId, mode)) === "build") return buildRuns.send(threadId, input);
        const gate = await buildRuns.discussGate(threadId);
        if (gate.kind !== "ok") return gate;
        return messages.send(threadId, input, gate.within);
      };
      // C5a: the user writing to a node parked on its own ask ends that ask.
      sendWith = async (threadId, input) => {
        const result = await deliver(threadId, input);
        if (result.kind === "accepted") await messaging?.cancel(threadId);
        return result;
      };
      registerAskAnswerRoute({
        api,
        isLive: (id) => {
          const thread = projection.thread(id);
          return thread !== undefined && thread.doc.deletedAt === undefined;
        },
        messaging: () => nodeMessaging,
        invalid: badRequest,
      });
      registerApprovalRoute({
        api,
        harness,
        projection,
        approvals,
        grants,
        ...(options.saveRunCommand === undefined ? {} : { saveRunCommand: options.saveRunCommand }),
        ...(options.piApprovals === undefined ? {} : { pi: options.piApprovals }),
        invalid: badRequest,
        context,
      });
      registerOutsideReadRoute({
        api,
        harness,
        projection,
        send: sendWith,
        failure,
        invalid: badRequest,
        context,
      });
      const stop: RunsFeature["stop"] = async (threadId) => {
        // A queued build is cancelled first (W7.2), so its slot cannot start it mid-abort.
        const cancelled = await buildRuns.cancel(threadId);
        if (cancelled.kind !== "accepted") return cancelled;
        return messages.abort(threadId);
      };
      stopWith = stop;
      agentResolve = createAgentResolve({
        harness,
        projection,
        ...(options.integration === undefined ? {} : { integration: options.integration }),
        buildExtension: extensionsFor.build,
        isRunActive: (threadId) => runTracker.runtime(threadId).run === "active",
        log,
        context,
      });
      registerAgentResolveRoute(api, agentResolve, badRequest);
      buildRuns.start().catch((err: unknown) => log.error({ err }, "build queue start failed"));

      // First messages (FR-1): each thread is checked once, at boot or when it first appears.
      const checked = new Set<string>();
      const checkFirstMessage = (threadId: string): void => {
        if (checked.has(threadId)) return;
        checked.add(threadId);
        messages.sendPendingFirstMessage(threadId).catch((err: unknown) => {
          checked.delete(threadId);
          log.error({ err, threadId }, "could not send the first message");
        });
      };
      unsubscribe = projection.subscribe((change) => {
        if (change.kind === "upsert") checkFirstMessage(change.threadId);
      });
      projection
        .ready()
        .then(() => {
          for (const thread of projection.threads()) {
            if (thread.doc.deletedAt === undefined) checkFirstMessage(thread.id);
          }
        })
        .catch((err: unknown) => log.error({ err }, "first-message scan failed"));

      api.post(
        apiRoutes.sendMessage.path,
        zValidator("param", apiRoutes.sendMessage.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.sendMessage.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          if (runsOnPi(id)) {
            if ((body.images ?? []).length > 0) {
              return failure({
                kind: "conflict",
                message: "Images cannot be sent to this tree's engine yet.",
              });
            }
            const pi = options.piNodes?.();
            if (pi === undefined) return failure({ kind: "not_found" });
            const whenBusy = body.whenBusy ?? "steer";
            // Interrupt: stop the turn, then the message starts the next one (or follows the
            // turn if the abort has not landed by delivery).
            if (whenBusy === "interrupt") {
              const stopped = await pi.abort(id);
              if (stopped.kind !== "accepted") return failure(stopped);
            }
            const result = await pi.send(id, {
              requestId: body.requestId,
              text: body.text,
              whenBusy: whenBusy === "interrupt" ? "followUp" : whenBusy,
            });
            if (result.kind !== "accepted") return failure(result);
            return c.json({ ok: true } satisfies AckResponse, 202);
          }
          const input = {
            requestId: body.requestId,
            text: body.text,
            ...(body.images === undefined ? {} : { images: body.images }),
            ...(body.startAnyway === undefined ? {} : { startAnyway: body.startAnyway }),
            // FR-22a: a client that sends no `whenBusy` steers.
            whenBusy: body.whenBusy ?? "steer",
          };
          // U7: a spawn proposed in the run this message starts launches without a click.
          await recordUserSend({ harness, threadId: id, requestId: body.requestId, context });
          // A call waiting for approval holds the run's tool round open; typing sets it aside so
          // the message reaches the model instead of waiting behind the card.
          await setAsideApprovals({ harness, approvals, threadId: id, context });
          if ((await modeOf(id, body.mode)) === "build") {
            const result = await buildRuns.send(id, input);
            if (result.kind !== "accepted") return failure(result);
            return c.json({ ok: true } satisfies AckResponse, 202);
          }
          const gate = await buildRuns.discussGate(id);
          if (gate.kind !== "ok") return failure(gate);
          const result = await messages.send(id, input, gate.within);
          if (result.kind !== "accepted") return failure(result);
          return c.json({ ok: true } satisfies AckResponse, 202);
        },
      );

      // FR-12a auto-start and W11.2 Start share one start path and idempotency key.
      const autoStart = createAutoStart({
        harness,
        projection,
        log,
        context,
        branches: options.threads.branches?.(),
        digest: options.threads.digest,
        // U5: read per rerun, since the check queue is made with the Build extension.
        ripple: createRippleRerun({
          reads: rippleReads(harness, context),
          projection,
          treeCheck: {
            run: (input) =>
              treeCheck === undefined
                ? Promise.resolve({ result: "none", failed: [], passed: [] })
                : treeCheck.run(input),
          },
          context,
        }),
        send: async ({ threadId, mode, requestId, text }) => {
          const refused = await refusal(threadId);
          if (refused !== undefined) return refused;
          if (mode === "build") return buildRuns.send(threadId, { requestId, text });
          const gate = await buildRuns.discussGate(threadId);
          if (gate.kind !== "ok") return gate;
          return messages.send(threadId, { requestId, text }, gate.within);
        },
      });
      stopAutoStart = autoStart.stop;
      // `harness()` ran first (create-server), so the check worktree exists when Build is on.
      if (treeCheck !== undefined) {
        regressions = watchRegressions({
          harness,
          projection,
          treeCheck,
          acceptOf: rippleReads(harness, context).acceptOf,
          log,
          context,
        });
      }
      api.post(
        apiRoutes.startThread.path,
        zValidator("param", apiRoutes.startThread.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.startThread.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const result = await autoStart.start(c.req.valid("param").id);
          if (result.kind !== "accepted") return failure(result);
          return c.json({ ok: true } satisfies AckResponse, 202);
        },
      );

      api.post(
        apiRoutes.abort.path,
        zValidator("param", apiRoutes.abort.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.abort.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const pi = runsOnPi(id) ? options.piNodes?.() : undefined;
          const result = runsOnPi(id)
            ? pi === undefined
              ? ({ kind: "not_found" } as const)
              : await pi.abort(id)
            : await stop(id);
          if (result.kind !== "accepted") return failure(result);
          return c.json({ ok: true } satisfies AckResponse);
        },
      );

      // §Error handling: Retry a failed turn. A build thread's run belongs to the build queue (a
      // slot, the build extension, the worktree), so its retry is queued as a build.
      api.post(
        apiRoutes.retry.path,
        zValidator("param", apiRoutes.retry.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.retry.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const { requestId } = c.req.valid("json");
          const refused = await refusal(id);
          if (refused !== undefined) return failure(refused);
          if ((await modeOf(id, undefined)) === "build") {
            const result = await buildRuns.retry(id, requestId);
            if (result.kind !== "accepted") return failure(result);
            return c.json({ ok: true } satisfies AckResponse, 202);
          }
          const gate = await buildRuns.discussGate(id);
          if (gate.kind !== "ok") return failure(gate);
          const result = await messages.retry(id, requestId, gate.within);
          if (result.kind !== "accepted") return failure(result);
          return c.json({ ok: true } satisfies AckResponse, 202);
        },
      );

      api.post(
        apiRoutes.rerunGate.path,
        zValidator("param", apiRoutes.rerunGate.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.rerunGate.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const thread = projection.thread(id);
          const root = thread === undefined ? undefined : projection.thread(thread.doc.rootId);
          const target = thread === undefined ? undefined : landingTargetOf(thread.doc, root?.doc);
          if (thread === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          if (treeCheck === undefined || target === undefined) {
            return apiErrorResponse({
              status: 409,
              code: "conflict",
              message: "This gate cannot be rerun",
            });
          }
          const [accept, commit] = await Promise.all([
            rippleReads(harness, context).acceptOf(thread),
            branchTip(target),
          ]);
          if (accept.length === 0 || commit === undefined) {
            return apiErrorResponse({
              status: 409,
              code: "conflict",
              message: "This gate has no runnable commands",
            });
          }
          const run = await treeCheck.run({
            repoPath: target.repoPath,
            rootId: thread.doc.rootId,
            commit,
            accept,
            context,
            force: true,
          });
          const [first] = run.failed;
          return c.json({
            result: run.result,
            ...(first === undefined ? {} : { failed: first.command }),
          } satisfies GateView);
        },
      );

      // U1: the gate line's log; reads only inside the check-log folder.
      api.get(
        apiRoutes.gateLog.path,
        zValidator("param", apiRoutes.gateLog.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const thread = projection.thread(id);
          if (thread === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          // No data dir: the Build extension never started, so no gate wrote a log.
          const body =
            dataDir === ""
              ? { entries: [] }
              : await readGateLog({ gate: thread.doc.gate, logDir: join(dataDir, CHECK_LOG_DIR) });
          return c.json(body satisfies GateLogResponse);
        },
      );

      api.get(
        apiRoutes.diff.path,
        zValidator("param", apiRoutes.diff.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const result = await buildRuns.diff(id);
          switch (result.kind) {
            case "ok": {
              const { kind: _kind, ...body } = result;
              return c.json(body satisfies DiffResponse);
            }
            case "failed":
              return apiErrorResponse({ status: 500, code: "internal", message: result.message });
            default:
              return failure(result);
          }
        },
      );
    },
    async close() {
      stopAutoStart?.();
      regressions?.stop();
      unsubscribe?.();
      builds?.stop();
      tracker?.stop();
      approvalTracker?.stop();
      askTracker?.stop();
      await piExtensions?.dispose();
      await reaper?.close();
    },
  };
}
