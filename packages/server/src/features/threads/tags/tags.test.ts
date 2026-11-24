/**
 * FR-11a tags: the pure row changes, then `PATCH /threads/:id` tags, Accept, Dismiss and the
 * `suggest_tags` tool through a real server with the scripted faux provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  ApiErrorSchema,
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  ThreadRowResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import {
  SUGGEST_TAGS_TOOL_NAME,
  SuggestTagsResultSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootRunsServer, callApi, type RunsServer } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { acceptTag, dismissTag, editTags, suggestTags } from "./tag-edits";

const ctx = BACKGROUND_CONTEXT;

describe("tag edits (pure)", () => {
  it("an edit replaces tags and takes chosen tags out of the suggestions", () => {
    expect(editTags({ suggestedTags: ["api", "db"] }, ["api"])).toEqual({
      tags: ["api"],
      suggestedTags: ["db"],
    });
  });

  it("accept moves a suggestion, is a no-op for a tag already set, and stops at 8", () => {
    expect(acceptTag({ tags: ["a"], suggestedTags: ["b"] }, "b")).toEqual({
      kind: "changed",
      fields: { tags: ["a", "b"], suggestedTags: [] },
    });
    expect(acceptTag({ tags: ["b"] }, "b")).toEqual({ kind: "unchanged" });
    expect(acceptTag({ tags: [] }, "b").kind).toBe("conflict");
    const full = ["a", "b", "c", "d", "e", "f", "g", "h"];
    expect(acceptTag({ tags: full, suggestedTags: ["i"] }, "i").kind).toBe("conflict");
  });

  it("dismiss remembers the tag, and a later suggestion of it is skipped", () => {
    const dismissed = dismissTag({ suggestedTags: ["b"] }, "b");
    expect(dismissed).toEqual({
      kind: "changed",
      fields: { suggestedTags: [], dismissedTags: ["b"] },
    });
    expect(dismissTag({ dismissedTags: ["b"] }, "b")).toEqual({ kind: "unchanged" });
    expect(dismissTag({}, "b").kind).toBe("conflict");
    expect(suggestTags({ dismissedTags: ["b"] }, ["b", "c"]).result).toEqual({
      added: ["c"],
      skipped: ["b"],
      suggestedTags: ["c"],
    });
  });

  it("suggest skips tags the thread has or already suggested, and caps at 8", () => {
    expect(suggestTags({ tags: ["a"], suggestedTags: ["b"] }, ["a", "b", "c"]).result).toEqual({
      added: ["c"],
      skipped: ["a", "b"],
      suggestedTags: ["b", "c"],
    });
    const seven = ["a", "b", "c", "d", "e", "f", "g"];
    expect(suggestTags({ suggestedTags: seven }, ["h", "i"]).result.skipped).toEqual(["i"]);
  });
});

describe("tag routes and suggest_tags (FR-11a)", () => {
  let dir: string;
  let repo: TempRepo;
  let provider: ScriptedProvider;
  const open: RunsServer[] = [];

  beforeEach(async () => {
    dir = await tempDir("pi-canopy-tags-");
    await mkdir(join(dir, "data"), { recursive: true });
    repo = await createTempRepo(join(dir, "repo"));
    await repo.write("README.md", "hello\n");
    repo.commit("initial");
    provider = createScriptedProvider();
  });

  afterEach(async () => {
    for (const booted of open.splice(0)) await booted.server.close();
    await removeDir(dir);
  });

  async function boot(): Promise<RunsServer> {
    const booted = await bootRunsServer({ dir, provider: provider.provider });
    open.push(booted);
    return booted;
  }

  async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
    const thread = booted.threads.projection().thread(threadId);
    if (thread === undefined) throw new Error(`no thread ${threadId}`);
    const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
    await conversation?.waitForIdle(ctx);
  }

  async function createRoot(booted: RunsServer, message?: string): Promise<string> {
    const res = await callApi(booted, "POST", "/roots", {
      requestId: `root-${message ?? "none"}`,
      title: "Root",
      repoPath: repo.path,
      ...(message === undefined ? {} : { message }),
    });
    expect(res.status).toBe(201);
    return CreateRootResponseSchema.parse(res.json).root.id;
  }

  /** The `suggest_tags` result details on the thread's newest tool-result entry. */
  async function lastSuggestResult(booted: RunsServer, threadId: string) {
    const thread = booted.threads.projection().thread(threadId);
    const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
    const list = (await conversation!.entries({ order: "descending" }, 50, undefined, ctx)).items;
    for (const entry of list) {
      const message = entry.model?.[0];
      if (message?.role === "toolResult" && message.toolName === SUGGEST_TAGS_TOOL_NAME) {
        return SuggestTagsResultSchema.parse(message.details);
      }
    }
    throw new Error("no suggest_tags result");
  }

  it("PATCH normalises tags, rejects invalid ones and more than 8", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    const ok = await callApi(booted, "PATCH", `/threads/${rootId}`, {
      requestId: "t1",
      tags: ["  Auth  Flow ", "auth-flow", "DB"],
    });
    expect(ok.status).toBe(200);
    expect(ThreadRowResponseSchema.parse(ok.json).thread.tags).toEqual(["auth-flow", "db"]);
    for (const tags of [["!bad"], ["a", "b", "c", "d", "e", "f", "g", "h", "i"]]) {
      const res = await callApi(booted, "PATCH", `/threads/${rootId}`, { requestId: "t2", tags });
      expect(res.status).toBe(400);
      expect(ApiErrorSchema.parse(res.json).error.code).toBe("bad_request");
    }
  });

  it("a fork and a side quest inherit the parent's tags but not its suggestions", async () => {
    const booted = await boot();
    provider.enqueue(
      callTools(toolCall(SUGGEST_TAGS_TOOL_NAME, { tags: ["later"] })),
      answer("ok"),
    );
    const rootId = await createRoot(booted, "hello");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    await waitIdle(booted, rootId);
    await callApi(booted, "PATCH", `/threads/${rootId}`, { requestId: "t", tags: ["api"] });
    for (const [path, body] of [
      ["fork", { requestId: "f", title: "Fork" }],
      ["side-quest", { requestId: "s", title: "Quest" }],
    ] as const) {
      const res = await callApi(booted, "POST", `/threads/${rootId}/${path}`, body);
      expect(res.status).toBe(201);
      const { threadId } = CreatedThreadResponseSchema.parse(res.json);
      const doc = booted.threads.projection().thread(threadId)?.doc;
      expect(doc?.tags).toEqual(["api"]);
      expect(doc?.suggestedTags).toBeUndefined();
    }
  });

  it("suggest_tags adds suggestions; accept and dismiss move them; a dismissed tag stays out", async () => {
    const booted = await boot();
    provider.enqueue(
      callTools(toolCall(SUGGEST_TAGS_TOOL_NAME, { tags: ["API", "Auth Flow"] })),
      answer("tagged"),
    );
    const rootId = await createRoot(booted, "tag this");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    await waitIdle(booted, rootId);
    expect(await lastSuggestResult(booted, rootId)).toEqual({
      added: ["api", "auth-flow"],
      skipped: [],
      suggestedTags: ["api", "auth-flow"],
    });

    const accepted = await callApi(booted, "POST", `/threads/${rootId}/tags/accept`, {
      requestId: "a1",
      tag: "API",
    });
    expect(ThreadRowResponseSchema.parse(accepted.json).thread).toMatchObject({
      tags: ["api"],
      suggestedTags: ["auth-flow"],
    });
    const dismissed = await callApi(booted, "POST", `/threads/${rootId}/tags/dismiss`, {
      requestId: "d1",
      tag: "auth-flow",
    });
    expect(ThreadRowResponseSchema.parse(dismissed.json).thread).toMatchObject({
      tags: ["api"],
      suggestedTags: [],
    });
    const again = await callApi(booted, "POST", `/threads/${rootId}/tags/accept`, {
      requestId: "a2",
      tag: "auth-flow",
    });
    expect(again.status).toBe(409);

    provider.enqueue(
      callTools(toolCall(SUGGEST_TAGS_TOOL_NAME, { tags: ["auth-flow", "api", "perf"] })),
      answer("tagged again"),
    );
    const sent = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
      requestId: "m2",
      text: "more tags",
    });
    expect(sent.status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(4));
    await waitIdle(booted, rootId);
    expect(await lastSuggestResult(booted, rootId)).toEqual({
      added: ["perf"],
      skipped: ["auth-flow", "api"],
      suggestedTags: ["perf"],
    });
    expect(booted.threads.projection().thread(rootId)?.doc).toMatchObject({
      tags: ["api"],
      suggestedTags: ["perf"],
      dismissedTags: ["auth-flow"],
    });
  });
});
