/**
 * The previews feature as the server wires it: a real root on a temp repo, the runs feature's
 * target, a scratch checkout, and the proxy's better-auth session check.
 */
import { mkdir } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import {
  PreviewViewSchema,
  ThreadPreviewsResponseSchema,
} from "@pi-canopy/shared/previews/preview";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { createLivePreviewsFeature } from "./live-feature";

let dir: string;
let repo: TempRepo;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-live-previews-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write(
    "server.js",
    'require("node:http").createServer((q, s) => s.end("app " + (q.headers.cookie ?? "-"))).listen(Number(process.env.PORT), "127.0.0.1");\n',
  );
  repo.commit("app");
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

function get(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request(url, { headers }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    })
      .on("error", reject)
      .end();
  });
}

describe("createLivePreviewsFeature", () => {
  it("runs a head's preview at its commit behind a proxy that needs the session", async () => {
    const provider = createScriptedProvider();
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      after: (runs, threads) => [
        createLivePreviewsFeature({
          entriesOf: async (threadId) =>
            threads.projection().thread(threadId) === undefined
              ? undefined
              : {
                  entries: [
                    { name: "dev", command: `${JSON.stringify(process.execPath)} server.js` },
                  ],
                  available: true,
                },
          targetOf: (threadId) => runs.previewTarget(threadId),
        }),
      ],
    });
    open.push(booted);
    provider.enqueue(answer("Hi."));
    const created = await callApi(booted, "POST", "/roots", {
      requestId: "req-1",
      title: "Root",
      repoPath: repo.path,
      message: "Hello",
    });
    expect(created.status).toBe(201);
    const rootId = CreateRootResponseSchema.parse(created.json).root.id;

    const started = await callApi(booted, "POST", `/threads/${rootId}/previews`, {
      requestId: "p1",
      name: "dev",
    });
    expect(started.status).toBe(200);
    const view = PreviewViewSchema.parse(started.json);
    expect(view.url).toBeNull(); // no ts.net publicUrl in tests: nothing is published

    await vi.waitFor(
      async () => {
        const listed = ThreadPreviewsResponseSchema.parse(
          (await callApi(booted, "GET", `/threads/${rootId}/previews`)).json,
        );
        expect(listed.previews[0]).toMatchObject({
          state: "ready",
          source: { kind: "commit", behind: 0 },
        });
      },
      { timeout: 15_000 },
    );

    expect(await get(view.localUrl, {})).toMatchObject({ status: 401 });
    expect(await get(view.localUrl, { authorization: "Bearer not-a-session" })).toMatchObject({
      status: 401,
    });
    expect(
      await get(view.localUrl, { authorization: `Bearer ${booted.token}`, cookie: "theme=dark" }),
    ).toEqual({ status: 200, body: "app theme=dark" });
  });
});
