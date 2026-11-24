/** Loop factory FR-P4, FR-P5 over the socket: a project-scoped graph, and the `projects` topic. */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "@pi-canopy/shared/sync/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import {
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import {
  bootSyncServer,
  createRoot,
  open,
  sendMessage,
  type SyncServer,
  type TestClient,
} from "./testing/sync-server";

type GraphPatch = Extract<ServerMessage, { type: "graph.patch" }>;
type NeedsYou = Extract<ServerMessage, { type: "projects.needsYou" }>;

let dir: string;
let provider: ScriptedProvider;
let booted: SyncServer | undefined;
const clients: TestClient[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-sync-projects-")));
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  await booted?.server.close();
  booted = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function bootWithTwoProjects() {
  const server = await bootSyncServer({ dir, provider: provider.provider, withProjects: true });
  booted = server;
  const projects = server.projects;
  if (projects === undefined) throw new Error("booted without projects");
  const alpha = await createTestProject({ projects: projects.service(), path: join(dir, "alpha") });
  const beta = await createTestProject({ projects: projects.service(), path: join(dir, "beta") });
  return {
    server,
    alpha: alpha.project,
    beta: beta.project,
    alphaPath: alpha.repo.path,
    betaPath: beta.repo.path,
  };
}

async function client(server: SyncServer): Promise<TestClient> {
  const opened = await open({ port: server.port, cookie: server.cookie });
  clients.push(opened);
  return opened;
}

const isPatch = (message: ServerMessage): message is GraphPatch => message.type === "graph.patch";
const isNeedsYou = (message: ServerMessage): message is NeedsYou =>
  message.type === "projects.needsYou";
/** Each test boots a server and makes git repos; the full suite's load pushes that past 5 s. */
const SOCKET_TEST_MS = 30_000;
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("graph topic scoped to a project (FR-P4)", () => {
  it(
    "sends only the project's roots, and no patch for another project's root",
    async () => {
      const { server, alpha, alphaPath, betaPath } = await bootWithTwoProjects();
      const alphaRoot = await createRoot(server, "Alpha root", alphaPath);
      await createRoot(server, "Beta root", betaPath);

      const scoped = await client(server);
      scoped.send({ type: "subscribe", subscription: { topic: "graph", projectId: alpha.id } });
      const reset = await scoped.next((m): m is GraphPatch => isPatch(m) && m.reset);
      expect(reset.upsertNodes.map((node) => node.id)).toEqual([alphaRoot]);

      const mark = scoped.frames.length;
      const betaRoot = await createRoot(server, "Beta two", betaPath);
      const alphaTwo = await createRoot(server, "Alpha two", alphaPath);
      const added = await scoped.next(
        (m): m is GraphPatch => isPatch(m) && m.upsertNodes.some((n) => n.id === alphaTwo),
        { start: mark },
      );
      expect(added.upsertNodes.map((n) => n.id)).not.toContain(betaRoot);
      await settle();
      const seen = scoped.frames
        .slice(mark)
        .flatMap((f) => (isPatch(f.message) ? f.message.upsertNodes.map((n) => n.id) : []));
      expect(seen).not.toContain(betaRoot);
    },
    SOCKET_TEST_MS,
  );
});

describe("projects topic (FR-P5)", () => {
  it(
    "sends every project's needsYou count, then again when a count changes",
    async () => {
      const { server, alpha, beta, alphaPath } = await bootWithTwoProjects();
      const root = await createRoot(server, "Alpha root", alphaPath);

      const ws = await client(server);
      ws.send({ type: "subscribe", subscription: { topic: "projects" } });
      const first = await ws.next(isNeedsYou);
      expect(first.projects).toEqual([
        { projectId: alpha.id, needsYou: 0 },
        { projectId: beta.id, needsYou: 0 },
      ]);

      const mark = ws.frames.length;
      provider.enqueue(callTools(toolCall("ask_user", { question: "Which one?" })));
      expect((await sendMessage(server, root, "ask me")).status).toBe(202);
      const asked = await ws.next(
        (m): m is NeedsYou => isNeedsYou(m) && m.projects.some((p) => p.needsYou > 0),
        { start: mark },
      );
      expect(asked.projects).toEqual([
        { projectId: alpha.id, needsYou: 1 },
        { projectId: beta.id, needsYou: 0 },
      ]);
      // Status changes that leave the counts alone send nothing more.
      await settle();
      expect(ws.frames.slice(mark).filter((f) => isNeedsYou(f.message))).toHaveLength(1);
    },
    SOCKET_TEST_MS,
  );

  it(
    "answers unknown_topic on a server without projects",
    async () => {
      const server = await bootSyncServer({ dir, provider: provider.provider });
      booted = server;
      const ws = await client(server);
      ws.send({ type: "subscribe", subscription: { topic: "projects" } });
      const error = await ws.next(
        (m): m is Extract<ServerMessage, { type: "error" }> => m.type === "error",
      );
      expect(error.code).toBe("unknown_topic");
    },
    SOCKET_TEST_MS,
  );
});
