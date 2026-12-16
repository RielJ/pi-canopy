/**
 * `POST /roots` from the unified composer (slice composer-unify-A): the picked run settings are on
 * the root before its first message runs, and the request's images reach that message. Real server
 * and Harness on temp SQLite, the scripted faux provider, and a temp git repository.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { RootSummarySchema } from "@pi-canopy/shared/api/views";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let booted: RunsServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-roots-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  provider = createScriptedProvider({ extraModelIds: ["faux-2"] });
  booted = await bootRunsServer({ dir, provider: provider.provider });
});

afterEach(async () => {
  await booted?.server.close();
  booted = undefined;
  await removeDir(dir);
});

function server(): RunsServer {
  if (booted === undefined) throw new Error("not booted");
  return booted;
}

async function waitIdle(threadId: string): Promise<void> {
  const thread = server().threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await server().server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

async function postRoot(body: Record<string, unknown>): Promise<string> {
  const res = await callApi(server(), "POST", "/roots", { repoPath: repo.path, ...body });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

describe("POST /roots with settings and images", { timeout: 20_000 }, () => {
  it("runs the first turn on the picked model, with the picked thinking level", async () => {
    provider.enqueue(answer("hi back"));
    const rootId = await postRoot({
      requestId: "settings-1",
      title: "Picked model",
      message: "first words",
      settings: {
        model: { provider: provider.model.provider, id: "faux-2" },
        thinkingLevel: "high",
      },
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    await waitIdle(rootId);
    expect(provider.requests[0]?.modelId).toBe("faux-2");
    expect(server().threads.projection().thread(rootId)?.doc.settings).toEqual({
      model: { provider: provider.model.provider, id: "faux-2" },
      thinkingLevel: "high",
    });
    expect(server().threads.settings(rootId)?.thinkingLevel).toBe("high");
  });

  it("sends the request's images with the first message", async () => {
    provider.enqueue(answer("nice picture"));
    const rootId = await postRoot({
      requestId: "images-1",
      title: "With an image",
      message: "what is this?",
      images: [{ mimeType: "image/png", data: PNG_BASE64 }],
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    await waitIdle(rootId);
    const user = provider.requests[0]?.messages.find((message) => message.role === "user");
    expect(user?.content).toEqual([
      { type: "text", text: "what is this?" },
      expect.objectContaining({ type: "image", mimeType: "image/png" }),
    ]);
  });

  it("a retried requestId returns the same root and sends nothing again", async () => {
    provider.enqueue(answer("once"));
    const body = {
      requestId: "retry-1",
      title: "Retried",
      message: "only once",
      settings: { model: { provider: provider.model.provider, id: "faux-2" } },
    };
    const first = await postRoot(body);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    await waitIdle(first);
    const res = await callApi(server(), "POST", "/roots", { repoPath: repo.path, ...body });
    expect(CreateRootResponseSchema.parse(res.json).root.id).toBe(first);
    await waitIdle(first);
    expect(provider.requests).toHaveLength(1);
  });
});

describe("POST /roots in a project whose new trees run on pi", { timeout: 20_000 }, () => {
  const PI_ROOT = "pt_00000000-0000-0000-0000-0000000000a1";

  async function bootPi(onPi: (projectId: string) => boolean) {
    await booted?.server.close();
    const started: { projectId: string; title: string; message: string | undefined }[] = [];
    booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      threadsOptions: {
        piRootStarter: () => ({
          runsOnPi: onPi,
          start: ({ projectId, title, message }) => {
            started.push({ projectId, title, message });
            return PI_ROOT;
          },
        }),
        piRoots: () => () =>
          started.length === 0
            ? []
            : [
                RootSummarySchema.parse({
                  id: PI_ROOT,
                  title: started[0]?.title ?? "",
                  projectId: started[0]?.projectId,
                  repo: { path: repo.path, baseBranch: "main", baseSha: "abc" },
                  createdAt: 1,
                  lastActivityAt: 1,
                  threadCount: 1,
                  statusCounts: {},
                }),
              ],
      },
    });
    return started;
  }

  it("starts a pi tree with the first message and answers with its root", async () => {
    const started = await bootPi((projectId) => projectId === "p-pi");
    const res = await callApi(server(), "POST", "/roots", {
      repoPath: repo.path,
      projectId: "p-pi",
      requestId: "pi-1",
      message: "hello pi",
    });
    expect({ status: res.status, id: CreateRootResponseSchema.parse(res.json).root.id }).toEqual({
      status: 201,
      id: PI_ROOT,
    });
    expect(started).toEqual([{ projectId: "p-pi", title: "hello pi", message: "hello pi" }]);
    expect(provider.requests).toHaveLength(0);

    const again = await callApi(server(), "POST", "/roots", {
      repoPath: repo.path,
      projectId: "p-pi",
      requestId: "pi-1",
      message: "hello pi",
    });
    expect(CreateRootResponseSchema.parse(again.json).root.id).toBe(PI_ROOT);
    expect(started).toHaveLength(1);
  });

  it("keeps a Durable project's root on Durable", async () => {
    const started = await bootPi(() => false);
    provider.enqueue(answer("durable"));
    const rootId = await postRoot({ requestId: "d-1", projectId: "p-durable", message: "hi" });
    expect(rootId.startsWith("pt_")).toBe(false);
    expect(started).toHaveLength(0);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    await waitIdle(rootId);
  });
});
