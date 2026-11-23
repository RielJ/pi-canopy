import { z } from "zod";
import { ThreadModeSchema } from "../threads";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "./image-attachment";
import { RequestIdSchema } from "./request-id";
import {
  ChatListItemSchema,
  GraphEdgeSchema,
  GraphNodeSchema,
  ModelInfoSchema,
  ModelRefSchema,
  NeedsYouModeSchema,
  RootSummarySchema,
  ThinkingLevelSchema,
} from "./views";

/**
 * HTTP API contracts (spec §5.4). Every path is under `/api` and needs `Authorization: Bearer`.
 * Every mutating body carries `requestId`. Schemas exist for every endpoint so later milestones
 * only implement them. M1 implements: GET/POST /roots, GET /threads, POST /threads/:id/messages,
 * POST /threads/:id/abort, PATCH /threads/:id, GET /models.
 */

// ---- shared pieces ----

const Text = z.string().trim().min(1);
const Title = z.string().trim().min(1).max(200);

/** `:id` path parameter. */
export const ThreadParamsSchema = z.object({ id: z.string().min(1) });
export type ThreadParams = z.infer<typeof ThreadParamsSchema>;

/** `:groupId` path parameter. */
export const ForkGroupParamsSchema = z.object({ groupId: z.string().min(1) });
export type ForkGroupParams = z.infer<typeof ForkGroupParamsSchema>;

/** Response for a mutation that only needs acknowledging. */
export const AckResponseSchema = z.object({ ok: z.literal(true) });
export type AckResponse = z.infer<typeof AckResponseSchema>;

/** Response for a mutation that creates a thread. */
export const CreatedThreadResponseSchema = z.object({ threadId: z.string() });
export type CreatedThreadResponse = z.infer<typeof CreatedThreadResponseSchema>;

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
      "internal",
    ]),
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ---- roots ----

/** M1. GET /roots */
export const ListRootsResponseSchema = z.object({ roots: z.array(RootSummarySchema) });
export type ListRootsResponse = z.infer<typeof ListRootsResponseSchema>;

/** M1. POST /roots. `repoPath` must be absolute (§8); the server checks it contains `.git` (FR-1). */
export const CreateRootRequestSchema = z.object({
  requestId: RequestIdSchema,
  title: Title,
  repoPath: z.string().startsWith("/", { message: "repoPath must be absolute" }),
  baseBranch: z.string().min(1).optional(),
  /** Optional first message, sent in the same request. */
  message: Text.optional(),
});
export type CreateRootRequest = z.infer<typeof CreateRootRequestSchema>;

/** M1. POST /roots response. */
export const CreateRootResponseSchema = z.object({ root: RootSummarySchema });
export type CreateRootResponse = z.infer<typeof CreateRootResponseSchema>;

// ---- threads ----

/** M1. GET /threads?rootId=&archived= (query strings arrive as text). */
export const ListThreadsQuerySchema = z.object({
  rootId: z.string().min(1).optional(),
  /** Include archived threads. Default false. */
  archived: z.stringbool().optional(),
});
export type ListThreadsQuery = z.infer<typeof ListThreadsQuerySchema>;

/** M1. GET /threads response, sorted by last activity, newest first (FR-33). */
export const ListThreadsResponseSchema = z.object({ threads: z.array(ChatListItemSchema) });
export type ListThreadsResponse = z.infer<typeof ListThreadsResponseSchema>;

/** GET /graph?rootId= */
export const GraphQuerySchema = z.object({ rootId: z.string().min(1).optional() });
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
    mode: ThreadModeSchema.optional(),
    /**
     * W5.2: the user confirmed starting a DRAFT branch whose dependencies are not Done. Without it
     * such a send is refused with `waiting_on_sibling`. Ignored once the branch is active.
     */
    startAnyway: z.literal(true).optional(),
  })
  .refine((b) => b.text.length > 0 || (b.images?.length ?? 0) > 0, {
    message: "A message needs text or at least one image",
    path: ["text"],
  });
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/** M1. POST /threads/:id/messages response. */
export const SendMessageResponseSchema = AckResponseSchema;
export type SendMessageResponse = AckResponse;

/** POST /threads/:id/fork. No `anchorEntryId` means the latest entry. */
export const ForkRequestSchema = z.object({
  requestId: RequestIdSchema,
  anchorEntryId: z.string().min(1).optional(),
  title: Title,
});
export type ForkRequest = z.infer<typeof ForkRequestSchema>;

/** POST /threads/:id/side-quest */
export const SideQuestRequestSchema = z.object({
  requestId: RequestIdSchema,
  title: Title,
  instruction: Text.optional(),
});
export type SideQuestRequest = z.infer<typeof SideQuestRequestSchema>;

/** POST /threads/:id/branches: add a draft branch to the open fork group. */
export const AddBranchRequestSchema = z.object({
  requestId: RequestIdSchema,
  title: Title,
  brief: Text,
  mode: ThreadModeSchema,
  /** Sibling thread ids in the same fork group (FR-11). */
  dependsOn: z.array(z.string().min(1)).optional(),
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
 * Per-thread run settings. `null` clears the thread override so the value inherits
 * root → global again.
 */
export const RunSettingsPatchSchema = z.object({
  model: ModelRefSchema.nullable().optional(),
  thinkingLevel: ThinkingLevelSchema.nullable().optional(),
  needsYouMode: NeedsYouModeSchema.nullable().optional(),
});
export type RunSettingsPatch = z.infer<typeof RunSettingsPatchSchema>;

/** M1. PATCH /threads/:id. At least one field besides `requestId`. */
export const PatchThreadRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    title: Title.optional(),
    dependsOn: z.array(z.string().min(1)).optional(),
    archived: z.boolean().optional(),
    settings: RunSettingsPatchSchema.optional(),
  })
  .refine(
    (b) =>
      b.title !== undefined ||
      b.dependsOn !== undefined ||
      b.archived !== undefined ||
      b.settings !== undefined,
    { message: "PATCH needs at least one field to change" },
  );
export type PatchThreadRequest = z.infer<typeof PatchThreadRequestSchema>;

/** M1. PATCH /threads/:id response: the updated chat-list row. */
export const PatchThreadResponseSchema = z.object({ thread: ChatListItemSchema });
export type PatchThreadResponse = z.infer<typeof PatchThreadResponseSchema>;

/** POST /threads/:id/compact */
export const CompactRequestSchema = z.object({
  requestId: RequestIdSchema,
  instructions: Text.optional(),
});
export type CompactRequest = z.infer<typeof CompactRequestSchema>;

/** M1. POST /threads/:id/abort (FR-22). */
export const AbortRequestSchema = z.object({ requestId: RequestIdSchema });
export type AbortRequest = z.infer<typeof AbortRequestSchema>;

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

/** M1. GET /models. `defaultModel` comes from ~/.pi/agent/settings.json. */
export const ListModelsResponseSchema = z.object({
  models: z.array(ModelInfoSchema),
  defaultModel: ModelRefSchema.nullable(),
});
export type ListModelsResponse = z.infer<typeof ListModelsResponseSchema>;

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
  deleteThread: {
    milestone: "later",
    method: "DELETE",
    path: "/threads/:id",
    params: ThreadParamsSchema,
    body: DeleteThreadRequestSchema,
    response: AckResponseSchema,
  },
  diff: {
    milestone: "later",
    method: "GET",
    path: "/threads/:id/diff",
    params: ThreadParamsSchema,
    response: DiffResponseSchema,
  },
  listModels: {
    milestone: "M1",
    method: "GET",
    path: "/models",
    response: ListModelsResponseSchema,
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
      method: "POST" | "PATCH" | "DELETE";
      path: string;
      params?: z.ZodType;
      body: z.ZodType<{ requestId: unknown }>;
      response: z.ZodType;
    };

export type ApiRouteName = keyof typeof apiRoutes;
