/**
 * Test helper: boot the live server's composition (`composeFeatures`) on a scripted provider in a
 * temp dir, with a paired token, plus the thread and project steps the LF.12 tests share.
 */
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { agentRole } from "@pi-canopy/shared/threads/thread-role";
import { pino } from "pino";
import { expect, vi } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { composeFeatures } from "@/app/run-server";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { applyAgentFor } from "@/features/runs/agent-for";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import { callApi } from "@/features/runs/testing/runs-server";
import type { ScriptedProvider } from "@/lib/durable/testing/scripted-provider";

const ctx = BACKGROUND_CONTEXT;

export type ComposedServer = {
  readonly server: CanopyServer;
  readonly token: string;
} & Omit<ReturnType<typeof composeFeatures>, "features">;

let requests = 0;
export const nextRequestId = () => RequestIdSchema.parse(`lf12-req-${(requests += 1)}`);

export async function bootComposed({
  dir,
  provider,
  onCreated,
  newTreeEngine = "durable",
}: {
  dir: string;
  provider: ScriptedProvider;
  /** Default `durable`; `pi` boots as production does, which archives the Durable trees. */
  newTreeEngine?: "durable" | "pi";
  /** Runs synchronously once `createServer` resolved, before pairing awaits anything. */
  onCreated?: (booted: Omit<ComposedServer, "token">) => void;
}): Promise<ComposedServer> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.provider.id,
    defaultModel: "faux-1",
  });
  const { features, ...composed } = composeFeatures({
    homeDir: join(dir, "home"),
    modelTitles: false,
    // Written for Durable trees; slice 47 moves these tests to pi.
    newTreeEngine,
    // Checks start at once: a full test run loads the machine past its cores (K5 load wait).
  });
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 7420 }),
    features,
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider.provider],
  });
  onCreated?.({ server, ...composed });
  const { token } = await pair(server);
  return { server, token, ...composed };
}

export function threadOf(booted: ComposedServer, threadId: string) {
  const found = booted.threads.projection().thread(threadId);
  if (found === undefined) throw new Error(`no thread ${threadId}`);
  return found;
}

/** Waits until the thread's run has ended and the provider script is used up. */
export async function waitIdle(
  booted: ComposedServer,
  provider: ScriptedProvider,
  threadId: string,
): Promise<void> {
  const conversation = await booted.server.harness.conversation(
    threadOf(booted, threadId).conversationId,
    ctx,
  );
  await vi.waitFor(async () => {
    await conversation?.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  await conversation?.waitForIdle(ctx);
}

export async function addProject(booted: ComposedServer, dir: string) {
  const { project, repo } = await createTestProject({
    projects: booted.projects.service(),
    path: join(dir, "repo"),
  });
  return { id: project.id, repo };
}

export async function createRoot(
  booted: ComposedServer,
  project: { id: string; repo: { path: string } },
): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Feature root",
    repoPath: project.repo.path,
    projectId: project.id,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

/** A branch of `rootId` (the root needs one entry to branch from, so one is appended first). */
export async function addBranch(
  booted: ComposedServer,
  rootId: string,
  { title, mode }: { title: string; mode: "discuss" | "build" },
): Promise<string> {
  await booted.server.harness.commit(async (tx) => {
    await tx.appendEntry(threadOf(booted, rootId).conversationId, {
      kind: "canopy.test.message",
      model: [{ role: "user", content: "plan", timestamp: 1 }],
    });
  }, ctx);
  const res = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
    requestId: nextRequestId(),
    title,
    brief: "Build it.",
    mode,
  });
  expect(res.status).toBe(201);
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

/**
 * Changes the thread's `canopy.threads` row in one commit, and re-derives its role's tools in that
 * commit, as every production write of a role field does (tree-roles FR-T3). A fixture that turns a
 * root into a feature HEAD gets the HEAD's tools.
 */
export async function writeThread(
  booted: ComposedServer,
  threadId: string,
  patch: (row: ThreadDoc) => void,
): Promise<void> {
  const projection = booted.threads.projection();
  const thread = projection.thread(threadId);
  if (thread === undefined) return;
  await booted.server.harness.commit(async (tx) => {
    const row = await tx.doc(ThreadDocs, threadId, thread.doc);
    patch(row);
    await applyAgentFor(tx, thread.conversationId, {
      ...agentRole(row, (id) => (id === threadId ? row : projection.thread(id)?.doc)),
    });
  }, BACKGROUND_CONTEXT);
}
