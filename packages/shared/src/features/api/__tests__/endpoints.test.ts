import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  AbortRequestSchema,
  AckResponseSchema,
  AddBranchRequestSchema,
  ApiErrorSchema,
  CancelForkRequestSchema,
  CompactRequestSchema,
  CompleteRequestSchema,
  CreateRootRequestSchema,
  CreateRootResponseSchema,
  CreatedThreadResponseSchema,
  DeleteThreadRequestSchema,
  DiffResponseSchema,
  DropRequestSchema,
  FILE_AMBIGUOUS_CANDIDATES_MAX,
  FileQuerySchema,
  FileViewSchema,
  ForkGroupParamsSchema,
  ForkRequestSchema,
  GraphQuerySchema,
  GraphResponseSchema,
  ListModelsResponseSchema,
  ListRootsResponseSchema,
  ListThreadsQuerySchema,
  ListThreadsResponseSchema,
  PatchThreadRequestSchema,
  PatchThreadResponseSchema,
  PullForkGroupRequestSchema,
  PullSummaryRequestSchema,
  ReopenRequestSchema,
  SendMessageRequestSchema,
  SideQuestRequestSchema,
  SplitRequestSchema,
  ThreadParamsSchema,
  apiRoutes,
  IMAGE_BODY_ROUTES,
  LIST_ENTRIES_LIMIT_DEFAULT,
  LIST_ENTRIES_LIMIT_MAX,
  ListEntriesQuerySchema,
  ListEntriesResponseSchema,
} from "../endpoints";
import { ChatListItemSchema, RootSummarySchema, chatListChips } from "../views";
import { RequestIdSchema, type RequestId } from "../request-id";
import { defaultRunSettingsView } from "../../threads/run-settings";

const requestId = "req-1";
const repo = { path: "/home/u/repo", baseBranch: "main", baseSha: "abc123" };
const root = {
  id: "r1",
  title: "Root",
  repo,
  createdAt: 1,
  lastActivityAt: 2,
  baseShortSha: "abc123",
  threadCount: 1,
  statusCounts: { idle: 1 },
};
const chat = {
  id: "t1",
  rootId: "r1",
  parentId: null,
  kind: "head",
  title: "Root",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  messageCount: 4,
  status: { kind: "discussing" },
  dependsOn: ["t0"],
  pulledFrom: [],
  settings: {
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    thinkingLevel: "high",
    needsYouMode: "ask_user",
    buildExecution: "off_queue",
    autoComplete: true,
    extraInstructions: "Answer in French.",
  },
  lastActivityAt: 2,
};
const model = {
  provider: "anthropic",
  id: "claude-opus-5-5",
  name: "Claude Opus",
  shortName: "opus",
  contextWindow: 200_000,
  maxTokens: 32_000,
  reasoning: true,
};

const cases: { name: string; schema: z.ZodType; valid: unknown; invalid: unknown }[] = [
  {
    name: "RequestId",
    schema: RequestIdSchema,
    valid: requestId,
    invalid: "",
  },
  {
    name: "ApiError",
    schema: ApiErrorSchema,
    valid: { error: { code: "not_found", message: "no" } },
    invalid: { error: { code: "nope", message: "no" } },
  },
  { name: "Ack", schema: AckResponseSchema, valid: { ok: true }, invalid: { ok: false } },
  {
    name: "CreatedThread",
    schema: CreatedThreadResponseSchema,
    valid: { threadId: "t2" },
    invalid: {},
  },
  { name: "ThreadParams", schema: ThreadParamsSchema, valid: { id: "t1" }, invalid: { id: "" } },
  {
    name: "ForkGroupParams",
    schema: ForkGroupParamsSchema,
    valid: { groupId: "g1" },
    invalid: {},
  },
  { name: "RootSummary", schema: RootSummarySchema, valid: root, invalid: { ...root, repo: null } },
  {
    name: "RootSummary baseShortSha (W10.6)",
    schema: RootSummarySchema,
    valid: root,
    invalid: { ...root, baseShortSha: "" },
  },
  {
    name: "RootSummary statusCounts",
    schema: RootSummarySchema,
    valid: { ...root, statusCounts: {} },
    invalid: { ...root, statusCounts: { sleeping: 1 } },
  },
  {
    name: "ListRootsResponse",
    schema: ListRootsResponseSchema,
    valid: { roots: [root] },
    invalid: { roots: [{ id: "r1" }] },
  },
  {
    name: "CreateRootRequest",
    schema: CreateRootRequestSchema,
    valid: { requestId, title: "Plan", repoPath: "/home/u/repo", message: "hi" },
    invalid: { requestId, title: "Plan", repoPath: "repo" },
  },
  {
    name: "CreateRootRequest requestId",
    schema: CreateRootRequestSchema,
    valid: { requestId, title: "Plan", repoPath: "/r" },
    invalid: { title: "Plan", repoPath: "/r" },
  },
  {
    name: "CreateRootRequest existing task needs no title or message",
    schema: CreateRootRequestSchema,
    valid: { requestId, repoPath: "/r", task: { from: "existing", taskId: "t1" } },
    invalid: { requestId, repoPath: "/r", task: { from: "existing" } },
  },
  {
    name: "CreateRootRequest new task needs a first message",
    schema: CreateRootRequestSchema,
    valid: { requestId, repoPath: "/r", message: "hi", task: { from: "new", kind: "auto" } },
    invalid: { requestId, repoPath: "/r", title: "Plan", task: { from: "new", kind: "bug" } },
  },
  {
    name: "CreateRootResponse",
    schema: CreateRootResponseSchema,
    valid: { root },
    invalid: { root: {} },
  },
  {
    name: "ListThreadsQuery",
    schema: ListThreadsQuerySchema,
    valid: { rootId: "r1", archived: "true" },
    invalid: { archived: "maybe" },
  },
  {
    name: "ChatListItem",
    schema: ChatListItemSchema,
    valid: chat,
    invalid: { ...chat, kind: "x" },
  },
  {
    name: "ChatListItem default settings",
    schema: ChatListItemSchema,
    valid: { ...chat, settings: defaultRunSettingsView() },
    invalid: { ...chat, settings: undefined },
  },
  {
    name: "ChatListItem dependsOn",
    schema: ChatListItemSchema,
    valid: { ...chat, dependsOn: [] },
    invalid: { ...chat, dependsOn: undefined },
  },
  {
    name: "ChatListItem pulledFrom",
    schema: ChatListItemSchema,
    valid: { ...chat, pulledFrom: ["t3"] },
    invalid: { ...chat, pulledFrom: undefined },
  },
  {
    name: "ChatListItem settings.buildExecution",
    schema: ChatListItemSchema,
    valid: { ...chat, settings: { ...chat.settings, buildExecution: "queued" } },
    invalid: { ...chat, settings: { ...chat.settings, buildExecution: "now" } },
  },
  {
    name: "ListThreadsResponse",
    schema: ListThreadsResponseSchema,
    valid: { threads: [chat] },
    invalid: { threads: [{ ...chat, messageCount: -1 }] },
  },
  { name: "GraphQuery", schema: GraphQuerySchema, valid: {}, invalid: { rootId: "" } },
  {
    name: "GraphResponse",
    schema: GraphResponseSchema,
    valid: { nodes: [], edges: [{ id: "e", kind: "dependency", source: "a", target: "b" }] },
    invalid: { nodes: [], edges: [{ id: "e", kind: "sibling", source: "a", target: "b" }] },
  },
  {
    name: "SendMessageRequest",
    schema: SendMessageRequestSchema,
    valid: { requestId, text: "hello", mode: "build" },
    invalid: { requestId, text: "   " },
  },
  {
    name: "ForkRequest",
    schema: ForkRequestSchema,
    valid: { requestId, title: "Alt", anchorEntryId: "e1" },
    invalid: { requestId, title: "" },
  },
  {
    name: "ForkRequest execution",
    schema: ForkRequestSchema,
    valid: { requestId, title: "Alt", execution: "off_queue" },
    invalid: { requestId, title: "Alt", execution: "parallel" },
  },
  {
    name: "SideQuestRequest",
    schema: SideQuestRequestSchema,
    valid: { requestId, title: "Check" },
    invalid: { title: "Check" },
  },
  {
    name: "ForkRequest mode",
    schema: ForkRequestSchema,
    valid: { requestId, title: "Alt", mode: "build" },
    invalid: { requestId, title: "Alt", mode: "ship" },
  },
  {
    name: "SideQuestRequest mode",
    schema: SideQuestRequestSchema,
    valid: { requestId, title: "Check", mode: "discuss" },
    invalid: { requestId, title: "Check", mode: "ship" },
  },
  {
    name: "AddBranchRequest",
    schema: AddBranchRequestSchema,
    valid: { requestId, title: "B", brief: "do b", mode: "build", dependsOn: ["t2"] },
    invalid: { requestId, title: "B", brief: "do b", mode: "ship" },
  },
  {
    name: "AddBranchRequest execution",
    schema: AddBranchRequestSchema,
    valid: { requestId, title: "B", brief: "do b", mode: "build", execution: "queued" },
    invalid: { requestId, title: "B", brief: "do b", mode: "build", execution: "" },
  },
  {
    name: "PullSummaryRequest",
    schema: PullSummaryRequestSchema,
    valid: { requestId, fromThreadId: "t2" },
    invalid: { requestId, fromThreadId: "" },
  },
  {
    name: "SplitRequest",
    schema: SplitRequestSchema,
    valid: { requestId, hint: "by router", anchorEntryId: "e1", execution: "off_queue" },
    invalid: { requestId, hint: "   " },
  },
  {
    name: "SplitRequest minimal",
    schema: SplitRequestSchema,
    valid: { requestId },
    invalid: { requestId, execution: "later" },
  },
  {
    name: "SplitRequest mode",
    schema: SplitRequestSchema,
    valid: { requestId, mode: "discuss" },
    invalid: { requestId, mode: "ship" },
  },
  {
    name: "ReopenRequest",
    schema: ReopenRequestSchema,
    valid: { requestId },
    invalid: { requestId: "" },
  },
  {
    name: "PullForkGroupRequest",
    schema: PullForkGroupRequestSchema,
    valid: { requestId },
    invalid: {},
  },
  {
    name: "CompleteRequest",
    schema: CompleteRequestSchema,
    valid: { requestId, summary: "done" },
    invalid: { requestId: 1 },
  },
  {
    name: "DropRequest",
    schema: DropRequestSchema,
    valid: { requestId },
    invalid: { requestId, reason: "" },
  },
  {
    name: "CancelForkRequest",
    schema: CancelForkRequestSchema,
    valid: { requestId },
    invalid: {},
  },
  {
    name: "PatchThreadRequest",
    schema: PatchThreadRequestSchema,
    valid: {
      requestId,
      archived: true,
      settings: { model: { provider: "openai", id: "gpt" }, thinkingLevel: null },
    },
    invalid: { requestId },
  },
  {
    name: "PatchThreadRequest settings",
    schema: PatchThreadRequestSchema,
    valid: { requestId, settings: { needsYouMode: "text" } },
    invalid: { requestId, settings: { thinkingLevel: "extreme" } },
  },
  {
    name: "PatchThreadRequest W10 settings",
    schema: PatchThreadRequestSchema,
    valid: {
      requestId,
      settings: { buildExecution: "off_queue", autoComplete: true, extraInstructions: "Be brief." },
    },
    invalid: { requestId, settings: { buildExecution: "eventually" } },
  },
  {
    name: "PatchThreadRequest settings reset to defaults",
    schema: PatchThreadRequestSchema,
    valid: {
      requestId,
      settings: { buildExecution: null, autoComplete: null, extraInstructions: null },
    },
    invalid: { requestId, settings: { autoComplete: "yes" } },
  },
  {
    name: "PatchThreadRequest mode alone counts as a change",
    schema: PatchThreadRequestSchema,
    valid: { requestId, mode: "build" },
    invalid: { requestId, mode: "ship" },
  },
  {
    name: "PatchThreadResponse",
    schema: PatchThreadResponseSchema,
    valid: { thread: chat },
    invalid: { thread: null },
  },
  {
    name: "CompactRequest",
    schema: CompactRequestSchema,
    valid: { requestId, instructions: "keep the plan" },
    invalid: { instructions: "x" },
  },
  { name: "AbortRequest", schema: AbortRequestSchema, valid: { requestId }, invalid: {} },
  {
    name: "DeleteThreadRequest",
    schema: DeleteThreadRequestSchema,
    valid: { requestId, confirm: "Root" },
    invalid: { requestId },
  },
  {
    name: "DiffResponse",
    schema: DiffResponseSchema,
    valid: { branch: "pi-canopy/x", startSha: "a", headSha: null, patch: "" },
    invalid: { branch: "pi-canopy/x", patch: "" },
  },
  {
    name: "FileQuery",
    schema: FileQuerySchema,
    valid: { path: "src/app.ts" },
    invalid: { path: "" },
  },
  {
    name: "FileQuery (over 1024 chars)",
    schema: FileQuerySchema,
    valid: { path: "a".repeat(1024) },
    invalid: { path: "a".repeat(1025) },
  },
  {
    name: "FileView",
    schema: FileViewSchema,
    valid: {
      path: "src/app.ts",
      content: "export {};\n",
      truncated: false,
      binary: false,
      size: 11,
      source: "worktree",
    },
    invalid: {
      path: "src/app.ts",
      content: "",
      truncated: false,
      binary: false,
      size: 0,
      source: "disk",
    },
  },
  {
    name: "FileView (retired build: branch, then root)",
    schema: z.array(FileViewSchema),
    valid: ["branch", "root"].map((source) => ({
      path: "a.ts",
      content: "",
      truncated: false,
      binary: false,
      size: 0,
      source,
    })),
    invalid: [{ path: "a.ts", content: "", truncated: false, binary: false, size: 0 }],
  },
  {
    name: "ApiError (secret)",
    schema: ApiErrorSchema,
    valid: { error: { code: "secret", message: "Hidden: this file may contain secrets" } },
    invalid: { error: { code: "forbidden", message: "no" } },
  },
  {
    name: "ChatListItem queuedMessage",
    schema: ChatListItemSchema,
    valid: { ...chat, queuedMessage: { text: "Build it", imageCount: 1 } },
    invalid: { ...chat, queuedMessage: { text: "Build it", imageCount: -1 } },
  },
  {
    name: "ApiError (ambiguous with candidates)",
    schema: ApiErrorSchema,
    valid: {
      error: { code: "ambiguous", message: "2 files match", candidates: ["a/x.ts", "b/x.ts"] },
    },
    invalid: {
      error: {
        code: "ambiguous",
        message: "too many",
        candidates: Array.from({ length: FILE_AMBIGUOUS_CANDIDATES_MAX + 1 }, (_, i) => `${i}.ts`),
      },
    },
  },
  {
    name: "ApiError (invalid)",
    schema: ApiErrorSchema,
    valid: { error: { code: "invalid", message: "outside the directory" } },
    invalid: { error: { code: "forbidden", message: "x" } },
  },
  {
    name: "ListModelsResponse",
    schema: ListModelsResponseSchema,
    valid: { models: [model], defaultModel: { provider: "anthropic", id: "claude-opus-5-5" } },
    invalid: { models: [{ ...model, contextWindow: 0 }], defaultModel: null },
  },
];

describe("api schemas", () => {
  it.each(cases)("$name accepts a valid sample", ({ schema, valid }) => {
    expect(schema.safeParse(valid).success).toBe(true);
  });

  it.each(cases)("$name rejects an invalid sample", ({ schema, invalid }) => {
    expect(schema.safeParse(invalid).success).toBe(false);
  });

  it("brands requestId only through parsing", () => {
    const body = AbortRequestSchema.parse({ requestId });
    expectTypeOf(body.requestId).toEqualTypeOf<RequestId>();
    // @ts-expect-error a plain string is not a RequestId
    const raw: RequestId = "req-2";
    expect(raw).toBe("req-2");
  });

  it("parses ?archived=false as false", () => {
    expect(ListThreadsQuerySchema.parse({ archived: "false" }).archived).toBe(false);
  });
});

describe("ListEntriesQuery", () => {
  it("defaults limit to 50 and leaves bounds and order unset", () => {
    expect(ListEntriesQuerySchema.parse({})).toEqual({ limit: LIST_ENTRIES_LIMIT_DEFAULT });
    expect(LIST_ENTRIES_LIMIT_DEFAULT).toBe(50);
  });

  it("parses decimal entry ids, an order and a limit from query text", () => {
    expect(
      ListEntriesQuerySchema.parse({
        minEntryId: "3",
        maxEntryId: "120",
        order: "ascending",
        limit: "200",
      }),
    ).toEqual({ minEntryId: 3, maxEntryId: 120, order: "ascending", limit: 200 });
    expect(ListEntriesQuerySchema.parse({ order: "descending" }).order).toBe("descending");
  });

  it.each([
    ["minEntryId", "0"],
    ["minEntryId", "-1"],
    ["minEntryId", "abc"],
    ["minEntryId", "1.5"],
    ["minEntryId", "1e3"],
    ["minEntryId", "007"],
    ["minEntryId", " 7"],
    ["maxEntryId", ""],
    ["maxEntryId", String(Number.MAX_SAFE_INTEGER + 2)],
    ["order", "newest"],
    ["limit", "0"],
    ["limit", "abc"],
    ["limit", String(LIST_ENTRIES_LIMIT_MAX + 1)],
  ])("rejects %s=%j", (key, value) => {
    expect(ListEntriesQuerySchema.safeParse({ [key]: value }).success).toBe(false);
  });

  it("caps limit at 200", () => {
    expect(LIST_ENTRIES_LIMIT_MAX).toBe(200);
    expect(ListEntriesQuerySchema.parse({ limit: "200" }).limit).toBe(200);
  });

  it("answers items with a more flag and no cursor", () => {
    const parsed = ListEntriesResponseSchema.parse({ items: [{ id: 1 }], more: true, next: {} });
    expect(parsed).toEqual({ items: [{ id: 1 }], more: true });
    expect(ListEntriesResponseSchema.safeParse({ items: [] }).success).toBe(false);
  });
});

describe("apiRoutes", () => {
  it("has a body with requestId on every mutating route", () => {
    for (const route of Object.values(apiRoutes)) {
      if (route.method === "GET") continue;
      expect(route.body.safeParse({}).success).toBe(false);
    }
  });

  it("lists every route whose body takes images in IMAGE_BODY_ROUTES", () => {
    // A missing route gets the server's small default body limit, and any real image 413s.
    const withImages = Object.entries(apiRoutes)
      .filter(([, route]) => {
        if (route.method === "GET") return false;
        // Every body is an object today; a union or pipe would hide its fields from this check.
        expect(route.body).toBeInstanceOf(z.ZodObject);
        return route.body instanceof z.ZodObject && "images" in route.body.shape;
      })
      .map(([name]) => name)
      .sort();
    expect(withImages).toEqual([...IMAGE_BODY_ROUTES].sort());
  });

  it("marks exactly the M1 endpoints", () => {
    const m1 = Object.values(apiRoutes)
      .filter((r) => r.milestone === "M1")
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(m1).toEqual(
      [
        "GET /models",
        "GET /roots",
        "GET /threads",
        "PATCH /threads/:id",
        "POST /roots",
        "POST /threads/:id/abort",
        "POST /threads/:id/messages",
      ].sort(),
    );
  });

  it("covers the 17 §5.4, 5 W10, 10 M5, 13 LF.1a, 5 LF.1b 2 merge, 10 install, 1 DR.2 retry, 1 New chat branches, 1 outside-reads, 1 approvals, 1 ask-answer, 2 server update, 1 skill-file, 1 entries, 2 tree-metrics (tree and thread stats), 2 close-tree, 1 gate-log, 1 pair-links, 3 project-check, 5 preview, 11 Terminal, 2 card, 2 engine, 2 project-engine, 2 background-run and 1 archive endpoints (W13's 3 removed, F6; tree-budget removed: spend is tracked, not capped)", () => {
    expect(Object.keys(apiRoutes)).toHaveLength(115);
  });

  it("routes the M5 endpoints (W11, W12, FR-11a)", () => {
    expect(
      [
        apiRoutes.acceptTag,
        apiRoutes.dismissTag,
        apiRoutes.tracker,
        apiRoutes.next,
        apiRoutes.startThread,
        apiRoutes.listPlans,
        apiRoutes.updatePlan,
        apiRoutes.launchPlan,
        apiRoutes.discardPlan,
        apiRoutes.restorePlan,
      ].map((r) => `${r.method} ${r.path}`),
    ).toEqual([
      "POST /threads/:id/tags/accept",
      "POST /threads/:id/tags/dismiss",
      "GET /tracker",
      "GET /next",
      "POST /threads/:id/start",
      "GET /threads/:id/plans",
      "PUT /plans/:id",
      "POST /plans/:id/launch",
      "POST /plans/:id/discard",
      "POST /plans/:id/restore",
    ]);
  });

  it("routes file links as GET /threads/:id/files?path= (W10.7)", () => {
    const route = apiRoutes.file;
    expect(`${route.method} ${route.path}`).toBe("GET /threads/:id/files");
    expect(route.query.parse({ path: "README.md" })).toEqual({ path: "README.md" });
    expect(route.params.parse({ id: "t1" })).toEqual({ id: "t1" });
  });

  it("routes older transcript entries as GET /threads/:id/entries", () => {
    const route = apiRoutes.listEntries;
    expect(`${route.method} ${route.path}`).toBe("GET /threads/:id/entries");
    expect(route.params.parse({ id: "t1" })).toEqual({ id: "t1" });
  });

  it("routes the W10 endpoints", () => {
    expect(
      [apiRoutes.pull, apiRoutes.split, apiRoutes.reopen, apiRoutes.pullForkGroup].map(
        (r) => `${r.method} ${r.path}`,
      ),
    ).toEqual([
      "POST /threads/:id/pull",
      "POST /threads/:id/split",
      "POST /threads/:id/reopen",
      "POST /forks/:groupId/pull",
    ]);
  });
});

describe("chatListChips", () => {
  it("adds Branch for non-roots", () => {
    expect(chatListChips({ kind: "head", status: { kind: "discussing" } })).toEqual(["Discussing"]);
    expect(chatListChips({ kind: "fork", status: { kind: "building" } })).toEqual([
      "Branch",
      "Building",
    ]);
  });
});

describe("preview routes", () => {
  it("route a thread's previews and act on one preview by id", () => {
    expect(
      [
        apiRoutes.threadPreviews,
        apiRoutes.startPreview,
        apiRoutes.stopPreview,
        apiRoutes.refreshPreview,
        apiRoutes.previewLog,
      ].map((route) => `${route.method} ${route.path}`),
    ).toEqual([
      "GET /threads/:id/previews",
      "POST /threads/:id/previews",
      "POST /previews/:previewId/stop",
      "POST /previews/:previewId/refresh",
      "GET /previews/:previewId/log",
    ]);
  });
});
