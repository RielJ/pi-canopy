/** The trees feature on a real server, with a tree in a temp git repo and the fake harness. */
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { vi } from "vitest";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { FakeHarness, type FakeHarnessOptions } from "@/features/harness/fake/fake-harness";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { createTreesFeature } from "../feature";
import type { NewThread, ThreadRecord } from "../records/thread-records";

export const HOLD: ScriptedStep = { kind: "hold" };
export const turn = (...steps: ScriptedStep[]): ScriptedTurn => ({ steps, usage: null });
export const report: ScriptedStep = {
  kind: "toolCall",
  name: "report",
  toolKind: "other",
  paths: [],
  args: { text: "Done." },
  output: "",
};
export const eventually = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 5000 });

export type RouteFixture = Awaited<ReturnType<typeof createRouteFixture>>;

/** A tree whose head builds in a worktree of its own, so the work of its children lands there. */
export const createBuildFixture = (
  options: Pick<Parameters<typeof createTreesFeature>[0], "topics"> = {},
): Promise<RouteFixture> =>
  createRouteFixture({
    ...options,
    resolveProject: async ({ repoPath = "" }) => ({
      projectId: "project",
      repoPath,
      mode: "build",
    }),
  });

export async function createRouteFixture({
  harness = {},
  root = {},
  ...options
}: {
  readonly harness?: FakeHarnessOptions;
  /** Fields of the `POST /roots` body. */
  readonly root?: Readonly<Record<string, unknown>>;
} & Pick<Parameters<typeof createTreesFeature>[0], "now" | "resolveProject" | "topics"> = {}) {
  const dir = await tempDir("pi-canopy-tree-routes-");
  const repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  const fake = new FakeHarness(harness);
  const registry = createHarnessRegistry([{ harness: fake }]);
  await registry.checkHealth("pi");
  const trees = createTreesFeature({ registry, harness: "pi", ...options });
  const server = await bootTestServer({ dir, features: [trees] });
  const { token } = await pair(server);

  const request = async (
    path: string,
    { headers, ...init }: { method?: string; body?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> =>
    server.app.request(`${TEST_ORIGIN}/api${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        origin: TEST_ORIGIN,
        "content-type": "application/json",
        ...headers,
      },
    });

  async function call(method: string, path: string, body?: unknown) {
    const res = await request(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json: unknown = await res.json();
    return { status: res.status, json };
  }

  const created = await call("POST", "/roots", {
    requestId: "root",
    repoPath: repo.path,
    title: "Port it",
    ...root,
  });
  const headId = CreateTreeResponseSchema.parse(created.json).tree.id;
  const { records, readModel, nodes, lifecycle } = trees.parts();
  let requests = 0;

  return {
    dir,
    repo,
    fake,
    registry,
    store: server.store,
    records,
    readModel,
    nodes,
    lifecycle,
    headId,
    /** The raw answer, for its status and headers. */
    request,
    call,
    /** A write on a thread, with a request id of its own unless `body` has one. */
    write(method: string, path: string, body: Readonly<Record<string, unknown>> = {}) {
      requests += 1;
      return call(method, path, { requestId: `r-${requests}`, ...body });
    },
    /** A draft build child of the head. It starts at the next kick, or by a route. */
    child(id: string, fields: Partial<NewThread> = {}): ThreadRecord {
      return records.createThread({
        id,
        treeId: headId,
        parentId: headId,
        kind: "fork",
        title: id,
        mode: "build",
        lifecycle: "draft",
        brief: `Do ${id}.`,
        ...fields,
      });
    },
    thread(id: string): ThreadRecord {
      const thread = records.getThread(id);
      if (thread === undefined) throw new Error(`no thread ${id}`);
      return thread;
    },
    session(id: string) {
      const sessionId = records.getThread(id)?.sessionId;
      const session = sessionId == null ? undefined : fake.store.sessions.get(sessionId);
      if (sessionId == null || session === undefined) throw new Error(`${id} has no session`);
      return { sessionId, ...session };
    },
    /** The user messages the node's session holds: a text part as is, an image as its type. */
    messages(id: string): string[] {
      const sessionId = records.getThread(id)?.sessionId;
      const entries = sessionId == null ? [] : (fake.store.sessions.get(sessionId)?.entries ?? []);
      return entries.flatMap((entry) =>
        entry.kind === "user"
          ? entry.parts.map((part) => (part.type === "text" ? part.markdown : part.type))
          : [],
      );
    },
    async close() {
      await server.close();
      await removeDir(dir);
    },
  };
}

export const errorOf = (json: unknown) => ApiErrorSchema.parse(json).error;
