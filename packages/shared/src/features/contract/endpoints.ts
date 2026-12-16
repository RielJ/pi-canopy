import { z } from "zod";
import {
  AcceptTagRequestSchema,
  apiRoutes,
  CreateRootRequestSchema,
  DismissTagRequestSchema,
  FileQuerySchema,
  FileViewSchema,
  ListThreadsQuerySchema,
  PatchThreadRequestSchema,
  ProjectParamsSchema,
  ThreadParamsSchema,
} from "../api/endpoints";
import { RequestIdSchema } from "../api/request-id";
import { CreatePairLinkRequestSchema } from "../auth/pair-link";
import { AnswerCardRequestSchema, CardParamsSchema } from "../engine/cards";
import { PreviewLogResponseSchema, PreviewParamsSchema } from "../previews/preview";
import { SetTerminalModelRequestSchema, TerminalTabParamsSchema } from "../terminal/terminal-api";
import {
  AnswerProjectCardResponseSchema,
  ListProjectCardsResponseSchema,
} from "./cards/project-cards";
import { ListBackgroundRunsResponseSchema } from "./background-runs/background-runs";
import { PairLinkViewSchema } from "./devices/pairing";
import { HarnessIdSchema } from "./harness";
import { KeySchema, TreeIdSchema } from "./keys";
import { TreeMetricsViewSchema } from "./metrics/tree-metrics";
import { PreviewViewSchema, ThreadPreviewsResponseSchema } from "./previews/preview";
import { DiffViewSchema, ThreadOverviewSchema } from "./side-panel/side-panel";
import {
  ListHarnessesResponseSchema,
  SetSmallModelRequestSchema,
} from "./settings/harness-settings";
import { ModelsViewSchema } from "./settings/models";
import {
  GlobalSettingsViewSchema,
  ProjectChecksViewSchema,
  ProjectSettingsViewSchema,
} from "./settings/project-settings";
import {
  CreateTerminalTabRequestSchema,
  ListTerminalTabsResponseSchema,
  SetTerminalThinkingRequestSchema,
  TerminalHistoryResponseSchema,
  TerminalTabSchema,
} from "./terminal/terminal-tab";
import { ChatRowSchema } from "./threads/chat-list";
import { ThreadHeaderSchema } from "./threads/thread-header";
import { TranscriptRowSchema } from "./transcript/transcript-rows";
import { TreeSummarySchema } from "./tree/tree";

// ---- request and response shapes that are new in this contract ----

/** `GET /chats` (replaces `GET /threads` and `GET /tracker`). Query strings arrive as text. */
export const ListChatsQuerySchema = ListThreadsQuerySchema;
export const ListChatsResponseSchema = z.object({ chats: z.array(ChatRowSchema) });
export type ListChatsResponse = z.infer<typeof ListChatsResponseSchema>;

export const ListTreesQuerySchema = z.object({ projectId: z.string().min(1).optional() });
export const ListTreesResponseSchema = z.object({ trees: z.array(TreeSummarySchema) });
export type ListTreesResponse = z.infer<typeof ListTreesResponseSchema>;
export const CreateTreeResponseSchema = z.object({ tree: TreeSummarySchema });
export type CreateTreeResponse = z.infer<typeof CreateTreeResponseSchema>;

export const ThreadResponseSchema = z.object({ thread: ChatRowSchema });
export type ThreadResponse = z.infer<typeof ThreadResponseSchema>;

export const ThreadHeaderResponseSchema = z.object({ header: ThreadHeaderSchema });
export type ThreadHeaderResponse = z.infer<typeof ThreadHeaderResponseSchema>;

/** Largest page of `GET /threads/:id/rows`. */
export const ROWS_LIMIT_MAX = 200;
export const ROWS_LIMIT_DEFAULT = 50;

/** `GET /threads/:id/rows?before=<Key>&limit=`: older rows, newest first page by `before`. */
export const ListRowsQuerySchema = z.object({
  /** The key of the `earlier` row (or the oldest loaded row). Absent: the newest page. */
  before: KeySchema.optional(),
  limit: z.coerce.number().int().min(1).max(ROWS_LIMIT_MAX).default(ROWS_LIMIT_DEFAULT),
});
export type ListRowsQuery = z.infer<typeof ListRowsQuerySchema>;
export const ListRowsResponseSchema = z.object({
  /** Ascending by `seq`. */
  rows: z.array(TranscriptRowSchema),
  more: z.boolean(),
});
export type ListRowsResponse = z.infer<typeof ListRowsResponseSchema>;

export const ThreadOverviewResponseSchema = ThreadOverviewSchema;

export const ModelsQuerySchema = z.object({ harness: HarnessIdSchema });
export type ModelsQuery = z.infer<typeof ModelsQuerySchema>;

export const ProjectSettingsResponseSchema = z.object({ settings: ProjectSettingsViewSchema });
export type ProjectSettingsResponse = z.infer<typeof ProjectSettingsResponseSchema>;
export const PutProjectSettingsRequestSchema = z.object({
  requestId: RequestIdSchema,
  settings: ProjectSettingsViewSchema,
});
export type PutProjectSettingsRequest = z.infer<typeof PutProjectSettingsRequestSchema>;

export const GlobalSettingsResponseSchema = z.object({ settings: GlobalSettingsViewSchema });
export type GlobalSettingsResponse = z.infer<typeof GlobalSettingsResponseSchema>;
export const PutGlobalSettingsRequestSchema = z.object({
  requestId: RequestIdSchema,
  settings: GlobalSettingsViewSchema,
});
export type PutGlobalSettingsRequest = z.infer<typeof PutGlobalSettingsRequestSchema>;

export const ProjectChecksResponseSchema = z.object({
  available: z.boolean(),
  config: ProjectChecksViewSchema,
  errors: z.array(z.string()),
});
export type ProjectChecksResponse = z.infer<typeof ProjectChecksResponseSchema>;
export const PutProjectChecksRequestSchema = z.object({
  requestId: RequestIdSchema,
  config: ProjectChecksViewSchema,
});
export type PutProjectChecksRequest = z.infer<typeof PutProjectChecksRequestSchema>;

export const HarnessParamsSchema = z.object({ harness: HarnessIdSchema });

export const TreeParamsSchema = z.object({ id: TreeIdSchema });

// ---- route table ----

/** Shape of one route. Mutating methods must declare a body that carries a `requestId`. */
export type ContractRoute =
  | {
      method: "GET";
      /** Relative to `/api`. */
      path: string;
      params?: z.ZodType;
      query?: z.ZodType;
      response: z.ZodType;
      /** Designed and schematized, not built yet: the server answers "not built yet". */
      deferred?: true;
    }
  | {
      method: "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      params?: z.ZodType;
      body: z.ZodType<{ requestId: unknown }>;
      response: z.ZodType;
      deferred?: true;
    };

/** A legacy route entry without its milestone: request and response shapes unchanged. */
function same<R extends { milestone: string }>(route: R): Omit<R, "milestone"> {
  const { milestone: _milestone, ...rest } = route;
  return rest;
}

/** Same, marked deferred. */
function deferred<R extends { milestone: string }>(
  route: R,
): Omit<R, "milestone"> & { deferred: true } {
  return { ...same(route), deferred: true };
}

/**
 * The route table of the UI-first contract. `path` is relative to `/api`. Routes the audit drops
 * (Q13) are absent: `graph`, `next` and `listPlans` (sync replaces them), `listThreads` and
 * `tracker` (now `listChats`), `listEntries` (now `listRows`), `threadStats` (now `overview`),
 * `listModels` and `terminalModels` (now `listModels` with `?harness=`), and the engine routes
 * (now `harnesses`).
 */
export const contractRoutes = {
  // ---- trees and chats ----
  listTrees: {
    method: "GET",
    path: "/roots",
    query: ListTreesQuerySchema,
    response: ListTreesResponseSchema,
  },
  createTree: {
    method: "POST",
    path: "/roots",
    body: CreateRootRequestSchema,
    response: CreateTreeResponseSchema,
  },
  listChats: {
    method: "GET",
    path: "/chats",
    query: ListChatsQuerySchema,
    response: ListChatsResponseSchema,
  },
  // ---- one thread ----
  threadHeader: {
    method: "GET",
    path: "/threads/:id/header",
    params: ThreadParamsSchema,
    response: ThreadHeaderResponseSchema,
  },
  /** Older transcript rows (Q11): the live view arrives on the thread topic. */
  listRows: {
    method: "GET",
    path: "/threads/:id/rows",
    params: ThreadParamsSchema,
    query: ListRowsQuerySchema,
    response: ListRowsResponseSchema,
  },
  overview: {
    method: "GET",
    path: "/threads/:id/overview",
    params: ThreadParamsSchema,
    response: ThreadOverviewResponseSchema,
  },
  diff: {
    method: "GET",
    path: "/threads/:id/diff",
    params: ThreadParamsSchema,
    response: DiffViewSchema,
  },
  file: {
    method: "GET",
    path: "/threads/:id/files",
    params: ThreadParamsSchema,
    query: FileQuerySchema,
    response: FileViewSchema,
  },
  gateLog: {
    method: "GET",
    path: "/threads/:id/gate-log",
    params: ThreadParamsSchema,
    response: apiRoutes.gateLog.response,
  },
  sendMessage: same(apiRoutes.sendMessage),
  fork: same(apiRoutes.fork),
  complete: same(apiRoutes.complete),
  drop: same(apiRoutes.drop),
  cancelFork: same(apiRoutes.cancelFork),
  pull: same(apiRoutes.pull),
  reopen: same(apiRoutes.reopen),
  pullForkGroup: same(apiRoutes.pullForkGroup),
  patchThread: {
    method: "PATCH",
    path: "/threads/:id",
    params: ThreadParamsSchema,
    body: PatchThreadRequestSchema,
    response: ThreadResponseSchema,
  },
  /** Needs the `compact` capability. */
  compact: same(apiRoutes.compact),
  abort: same(apiRoutes.abort),
  retry: same(apiRoutes.retry),
  decideOutsideRead: same(apiRoutes.decideOutsideRead),
  decideApproval: same(apiRoutes.decideApproval),
  answerAsk: same(apiRoutes.answerAsk),
  deleteThread: same(apiRoutes.deleteThread),
  rerunGate: same(apiRoutes.rerunGate),
  acceptTag: {
    method: "POST",
    path: "/threads/:id/tags/accept",
    params: ThreadParamsSchema,
    body: AcceptTagRequestSchema,
    response: ThreadResponseSchema,
  },
  dismissTag: {
    method: "POST",
    path: "/threads/:id/tags/dismiss",
    params: ThreadParamsSchema,
    body: DismissTagRequestSchema,
    response: ThreadResponseSchema,
  },
  startThread: same(apiRoutes.startThread),
  closeTree: same(apiRoutes.closeTree),
  reopenTree: same(apiRoutes.reopenTree),
  resolveIntegration: same(apiRoutes.resolveIntegration),
  agentResolveIntegration: same(apiRoutes.agentResolveIntegration),
  // ---- plans ----
  updatePlan: same(apiRoutes.updatePlan),
  launchPlan: same(apiRoutes.launchPlan),
  discardPlan: same(apiRoutes.discardPlan),
  restorePlan: same(apiRoutes.restorePlan),
  // ---- models and harnesses ----
  listModels: {
    method: "GET",
    path: "/models",
    query: ModelsQuerySchema,
    response: ModelsViewSchema,
  },
  listHarnesses: {
    method: "GET",
    path: "/harnesses",
    response: ListHarnessesResponseSchema,
  },
  setSmallModel: {
    method: "PUT",
    path: "/harnesses/:harness/small-model",
    params: HarnessParamsSchema,
    body: SetSmallModelRequestSchema,
    response: ListHarnessesResponseSchema,
  },
  /** Pi's extension deny-lists: the typed pi panel keeps its editor. */
  setDenyList: same(apiRoutes.setDenyList),
  // ---- projects and settings ----
  listProjects: same(apiRoutes.listProjects),
  addProject: same(apiRoutes.addProject),
  updateProject: same(apiRoutes.updateProject),
  removeProject: same(apiRoutes.removeProject),
  stopAllProject: same(apiRoutes.stopAllProject),
  getProjectSettings: {
    method: "GET",
    path: "/projects/:id/settings",
    params: ProjectParamsSchema,
    response: ProjectSettingsResponseSchema,
  },
  putProjectSettings: {
    method: "PUT",
    path: "/projects/:id/settings",
    params: ProjectParamsSchema,
    body: PutProjectSettingsRequestSchema,
    response: ProjectSettingsResponseSchema,
  },
  getProjectChecks: {
    method: "GET",
    path: "/projects/:id/check-config",
    params: ProjectParamsSchema,
    response: ProjectChecksResponseSchema,
  },
  putProjectChecks: {
    method: "PUT",
    path: "/projects/:id/check-config",
    params: ProjectParamsSchema,
    body: PutProjectChecksRequestSchema,
    response: ProjectChecksResponseSchema,
  },
  getGlobalSettings: {
    method: "GET",
    path: "/settings",
    response: GlobalSettingsResponseSchema,
  },
  putGlobalSettings: {
    method: "PUT",
    path: "/settings",
    body: PutGlobalSettingsRequestSchema,
    response: GlobalSettingsResponseSchema,
  },
  getStatus: same(apiRoutes.getStatus),
  browseFs: same(apiRoutes.browseFs),
  gitInit: same(apiRoutes.gitInit),
  listBranches: same(apiRoutes.listBranches),
  listArchivedRoots: same(apiRoutes.listArchivedRoots),
  // ---- skills, extensions, installs ----
  listSkills: same(apiRoutes.listSkills),
  readSkillFile: same(apiRoutes.readSkillFile),
  listExtensions: same(apiRoutes.listExtensions),
  searchSkillCatalog: same(apiRoutes.searchSkillCatalog),
  searchPackageCatalog: same(apiRoutes.searchPackageCatalog),
  previewInstall: same(apiRoutes.previewInstall),
  install: same(apiRoutes.install),
  checkInstallUpdates: same(apiRoutes.checkInstallUpdates),
  previewInstallUpdate: same(apiRoutes.previewInstallUpdate),
  applyInstallUpdate: same(apiRoutes.applyInstallUpdate),
  uninstall: same(apiRoutes.uninstall),
  // ---- devices and server ----
  createPairLink: {
    method: "POST",
    path: "/pair-links",
    body: CreatePairLinkRequestSchema,
    response: PairLinkViewSchema,
  },
  restartStatus: same(apiRoutes.restartStatus),
  restartServer: same(apiRoutes.restartServer),
  updateStatus: same(apiRoutes.updateStatus),
  startUpdate: same(apiRoutes.startUpdate),
  // ---- tasks ----
  listTasks: same(apiRoutes.listTasks),
  createTask: same(apiRoutes.createTask),
  getTask: same(apiRoutes.getTask),
  patchTask: same(apiRoutes.patchTask),
  closeTask: same(apiRoutes.closeTask),
  reopenTask: same(apiRoutes.reopenTask),
  deleteTask: same(apiRoutes.deleteTask),
  addTaskBlocker: same(apiRoutes.addTaskBlocker),
  removeTaskBlocker: same(apiRoutes.removeTaskBlocker),
  undoFileTask: same(apiRoutes.undoFileTask),
  // ---- background runs ----
  listBackgroundRuns: {
    method: "GET",
    path: "/threads/:id/background-runs",
    params: ThreadParamsSchema,
    response: ListBackgroundRunsResponseSchema,
  },
  backgroundMemberFile: same(apiRoutes.backgroundMemberFile),
  // ---- terminal (needs the `terminal` capability) ----
  listTerminalTabs: {
    method: "GET",
    path: "/projects/:id/terminal/tabs",
    params: ProjectParamsSchema,
    response: ListTerminalTabsResponseSchema,
  },
  terminalHistory: {
    method: "GET",
    path: "/projects/:id/terminal/history",
    params: ProjectParamsSchema,
    response: TerminalHistoryResponseSchema,
  },
  createTerminalTab: {
    method: "POST",
    path: "/projects/:id/terminal/tabs",
    params: ProjectParamsSchema,
    body: CreateTerminalTabRequestSchema,
    response: TerminalTabSchema,
  },
  sendTerminal: same(apiRoutes.sendTerminal),
  abortTerminal: same(apiRoutes.abortTerminal),
  compactTerminal: same(apiRoutes.compactTerminal),
  terminalCommands: same(apiRoutes.terminalCommands),
  setTerminalModel: {
    method: "POST",
    path: "/terminal/:tabId/model",
    params: TerminalTabParamsSchema,
    body: SetTerminalModelRequestSchema,
    response: TerminalTabSchema,
  },
  setTerminalThinking: {
    method: "POST",
    path: "/terminal/:tabId/thinking",
    params: TerminalTabParamsSchema,
    body: SetTerminalThinkingRequestSchema,
    response: TerminalTabSchema,
  },
  closeTerminalTab: same(apiRoutes.closeTerminalTab),
  listProjectCards: {
    method: "GET",
    path: "/projects/:id/cards",
    params: ProjectParamsSchema,
    response: ListProjectCardsResponseSchema,
  },
  answerCard: {
    method: "POST",
    path: "/cards/:cardId/answer",
    params: CardParamsSchema,
    body: AnswerCardRequestSchema,
    response: AnswerProjectCardResponseSchema,
  },
  // ---- deferred: designed and schematized, not built yet ----
  /** P1 Grow / improve. */
  startProjectImprove: deferred(apiRoutes.startProjectImprove),
  confirmFeatureComplete: deferred(apiRoutes.confirmFeatureComplete),
  mergeFeature: deferred(apiRoutes.mergeFeature),
  cleanupFeature: deferred(apiRoutes.cleanupFeature),
  /** P2 tree metrics. */
  treeMetrics: {
    method: "GET",
    path: "/roots/:id/metrics",
    params: TreeParamsSchema,
    response: TreeMetricsViewSchema,
    deferred: true,
  },
  /** P2 previews. */
  threadPreviews: {
    method: "GET",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    response: ThreadPreviewsResponseSchema,
    deferred: true,
  },
  startPreview: {
    method: "POST",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    body: apiRoutes.startPreview.body,
    response: PreviewViewSchema,
    deferred: true,
  },
  stopPreview: {
    method: "POST",
    path: "/previews/:previewId/stop",
    params: PreviewParamsSchema,
    body: apiRoutes.stopPreview.body,
    response: PreviewViewSchema,
    deferred: true,
  },
  refreshPreview: {
    method: "POST",
    path: "/previews/:previewId/refresh",
    params: PreviewParamsSchema,
    body: apiRoutes.refreshPreview.body,
    response: PreviewViewSchema,
    deferred: true,
  },
  previewLog: {
    method: "GET",
    path: "/previews/:previewId/log",
    params: PreviewParamsSchema,
    response: PreviewLogResponseSchema,
    deferred: true,
  },
  /** P3 side quest, split and add branch. */
  sideQuest: deferred(apiRoutes.sideQuest),
  split: deferred(apiRoutes.split),
  addBranch: deferred(apiRoutes.addBranch),
} as const satisfies Record<string, ContractRoute>;

export type ContractRouteName = keyof typeof contractRoutes;

/** Routes whose body may carry base64 images. */
export const CONTRACT_IMAGE_BODY_ROUTES = [
  "sendMessage",
  "createTree",
  "startProjectImprove",
  "sendTerminal",
] as const satisfies readonly ContractRouteName[];
