/**
 * The preview routes on a real server: list, start, log, refresh and stop, with a tiny Node HTTP
 * server as the command, a plain directory as the source and a gateway that only records.
 */
import { writeFile } from "node:fs/promises";
import {
  PreviewLogResponseSchema,
  PreviewViewSchema,
  ThreadPreviewsResponseSchema,
} from "@pi-canopy/shared/previews/preview";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createPreviewsFeature, type PreviewEntriesOf } from "./feature";
import { createPreviewManager, type PreviewGateway, type PreviewSources } from "./preview-manager";

const node = JSON.stringify(process.execPath);
let dir: string;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-previews-route-");
  await writeFile(
    `${dir}/server.js`,
    'require("node:http").createServer((_q, s) => s.end("ok")).listen(Number(process.argv[2]), "127.0.0.1");\n',
  );
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

const gateway: PreviewGateway = {
  open: async ({ proxyPort }) => ({
    url: `https://box.tail.ts.net:${proxyPort}/`,
    setTarget: () => undefined,
    close: async () => undefined,
  }),
};

const entriesOf: PreviewEntriesOf = async (threadId) => {
  if (threadId === "no-repo") return { entries: [], available: false };
  if (threadId !== "t1") return undefined;
  return {
    entries: [
      { name: "dev", command: `${node} server.js {port}` },
      { name: "web", command: `${node} server.js {port}` },
      { name: "broken", command: "exit 1" },
    ],
    available: true,
  };
};

async function boot(
  sources: PreviewSources = {
    prepare: async () => ({ cwd: dir, source: { kind: "worktree", path: dir } }),
  },
): Promise<RunsServer> {
  const booted = await bootRunsServer({
    dir,
    provider: createScriptedProvider().provider,
    after: () => [
      createPreviewsFeature({
        entriesOf,
        sources,
        gateway,
        manager: createPreviewManager({
          sources,
          gateway,
          ports: { from: 47451, to: 47452 },
          stopGraceMs: 1000,
        }),
      }),
    ],
  });
  open.push(booted);
  return booted;
}

describe("preview routes", () => {
  it("lists the commands, starts one, reads its log, refreshes and stops it", async () => {
    const booted = await boot();
    const empty = ThreadPreviewsResponseSchema.parse(
      (await callApi(booted, "GET", "/threads/t1/previews")).json,
    );
    expect(empty).toMatchObject({ available: true, previews: [] });
    expect(empty.entries.map((each) => each.name)).toEqual(["dev", "web", "broken"]);

    const res = await callApi(booted, "POST", "/threads/t1/previews", {
      requestId: "r1",
      name: "Dev",
    });
    expect(res.status).toBe(200);
    const started = PreviewViewSchema.parse(res.json);
    expect(started).toMatchObject({ name: "dev", url: "https://box.tail.ts.net:47451/" });

    await vi.waitFor(
      async () => {
        const listed = ThreadPreviewsResponseSchema.parse(
          (await callApi(booted, "GET", "/threads/t1/previews")).json,
        );
        expect(listed.previews.map((each) => each.state)).toEqual(["ready"]);
      },
      { timeout: 10_000 },
    );
    const log = PreviewLogResponseSchema.parse(
      (await callApi(booted, "GET", `/previews/${started.id}/log`)).json,
    );
    expect(log.lines.at(-1)).toMatch(/^\[pi-canopy\] Ready on port \d+$/);

    const refreshed = await callApi(booted, "POST", `/previews/${started.id}/refresh`, {
      requestId: "r2",
    });
    expect(refreshed.status).toBe(200);

    const stopped = await callApi(booted, "POST", `/previews/${started.id}/stop`, {
      requestId: "r3",
    });
    expect(PreviewViewSchema.parse(stopped.json).state).toBe("stopped");

    const again = await callApi(booted, "POST", `/previews/${started.id}/refresh`, {
      requestId: "r4",
    });
    expect(again.status).toBe(409);
  });

  it("answers 404 for an unknown thread, command or preview, and 409 without a repo", async () => {
    const booted = await boot();
    expect((await callApi(booted, "GET", "/threads/nope/previews")).status).toBe(404);
    const unknown = await callApi(booted, "POST", "/threads/t1/previews", {
      requestId: "r1",
      name: "storybook",
    });
    expect(unknown.status).toBe(404);
    expect(unknown.json).toMatchObject({
      error: { message: 'No preview named "storybook" in the project settings' },
    });
    const noRepo = await callApi(booted, "POST", "/threads/no-repo/previews", {
      requestId: "r2",
      name: "dev",
    });
    expect(noRepo.status).toBe(409);
    expect((await callApi(booted, "GET", "/previews/nope/log")).status).toBe(404);
    expect((await callApi(booted, "POST", "/previews/nope/stop", { requestId: "r3" })).status).toBe(
      404,
    );
  });

  it("counts how far a commit preview is behind when it lists", async () => {
    const booted = await boot({
      prepare: async () => ({ cwd: dir, source: { kind: "commit", commit: "c1", behind: 0 } }),
      behind: async ({ threadId, commit }) => (threadId === "t1" && commit === "c1" ? 3 : -1),
    });
    await callApi(booted, "POST", "/threads/t1/previews", { requestId: "r1", name: "dev" });
    await vi.waitFor(
      async () => {
        const listed = ThreadPreviewsResponseSchema.parse(
          (await callApi(booted, "GET", "/threads/t1/previews")).json,
        );
        expect(listed.previews[0]?.source).toEqual({ kind: "commit", commit: "c1", behind: 3 });
      },
      { timeout: 10_000 },
    );
  });

  it("answers 409 when every preview port is held", async () => {
    const booted = await boot();
    for (const [i, name] of ["dev", "web"].entries()) {
      const res = await callApi(booted, "POST", "/threads/t1/previews", {
        requestId: `r${i}`,
        name,
      });
      expect(res.status).toBe(200);
    }
    const extra = await callApi(booted, "POST", "/threads/t1/previews", {
      requestId: "r9",
      name: "broken",
    });
    expect(extra.json).toMatchObject({
      error: { message: "All 2 preview ports are in use; stop one first" },
    });
    expect(extra.status).toBe(409);
  });
});
