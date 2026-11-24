/**
 * Options `composeFeatures` passes between features, where a missing line still type-checks:
 * `/status` reads project settings (F31); runs and the thread list use the project and global
 * default model (F49).
 */
import {
  GlobalSettingsResponseSchema,
  ListThreadsResponseSchema,
  ProjectSettingsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { StatusViewSchema } from "@pi-canopy/shared/projects/status-view";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  waitIdle,
} from "@/features/threads/views/testing/composed-server";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-run-server-wiring-");
  // `faux-1` is the pi CLI default (`bootComposed` writes it to `settings.json`).
  provider = createScriptedProvider({
    extraModelIds: ["faux-project", "faux-global", "faux-root"],
  });
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<ComposedServer> {
  const booted = await bootComposed({ dir, provider });
  open.push(booted);
  return booted;
}

async function currentSettings(booted: ComposedServer, projectId: string) {
  const res = await callApi(booted, "GET", `/projects/${projectId}/settings`);
  return ProjectSettingsResponseSchema.parse(res.json).settings;
}

async function putProjectModel(booted: ComposedServer, projectId: string, model: ModelRef) {
  const put = await callApi(booted, "PUT", `/projects/${projectId}/settings`, {
    requestId: nextRequestId(),
    settings: { ...(await currentSettings(booted, projectId)), defaultModel: model },
  });
  expect(put.status).toBe(200);
}

/** Sends one message to `threadId` and returns the model id its one request used. */
async function sentModelId(booted: ComposedServer, threadId: string): Promise<string | undefined> {
  const before = provider.requests.length;
  provider.enqueue(answer("ok"));
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text: "hello",
  });
  expect(res.status).toBe(202);
  await waitIdle(booted, provider, threadId);
  expect(provider.requests).toHaveLength(before + 1);
  return provider.requests.at(-1)?.modelId;
}

/** The model `GET /threads` shows for `threadId`. */
async function listedModel(booted: ComposedServer, threadId: string) {
  const res = await callApi(booted, "GET", "/threads");
  expect(res.status).toBe(200);
  const row = ListThreadsResponseSchema.parse(res.json).threads.find((t) => t.id === threadId);
  return row?.settings.model;
}

describe("composeFeatures wiring", () => {
  it("GET /status reports the project's default model (F31)", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const model = { provider: "anthropic", id: "claude-project" };
    const put = await callApi(booted, "PUT", `/projects/${project.id}/settings`, {
      requestId: nextRequestId(),
      settings: { ...(await currentSettings(booted, project.id)), defaultModel: model },
    });
    expect(put.status).toBe(200);

    const res = await callApi(booted, "GET", `/status?projectId=${project.id}`);
    expect(res.status).toBe(200);
    expect(StatusViewSchema.parse(res.json).model).toEqual(model);
  });

  describe("default model (F49)", () => {
    it("a new root in a project runs on the project's default model", async () => {
      const booted = await boot();
      const project = await addProject(booted, dir);
      const model = { provider: provider.provider.id, id: "faux-project" };
      await putProjectModel(booted, project.id, model);
      const rootId = await createRoot(booted, project);

      expect(await listedModel(booted, rootId)).toEqual(model);
      expect(await sentModelId(booted, rootId)).toBe("faux-project");
    });

    it("the canopy global default model applies when the project has none", async () => {
      const booted = await boot();
      const project = await addProject(booted, dir);
      const model = { provider: provider.provider.id, id: "faux-global" };
      const global = await callApi(booted, "GET", "/settings");
      const put = await callApi(booted, "PUT", "/settings", {
        requestId: nextRequestId(),
        settings: {
          ...GlobalSettingsResponseSchema.parse(global.json).settings,
          defaultModel: model,
        },
      });
      expect(put.status).toBe(200);
      const rootId = await createRoot(booted, project);

      expect(await listedModel(booted, rootId)).toEqual(model);
      expect(await sentModelId(booted, rootId)).toBe("faux-global");
    });

    it("a root's own model setting wins over the project default", async () => {
      const booted = await boot();
      const project = await addProject(booted, dir);
      await putProjectModel(booted, project.id, {
        provider: provider.provider.id,
        id: "faux-project",
      });
      const rootId = await createRoot(booted, project);
      const own = { provider: provider.provider.id, id: "faux-root" };
      const patch = await callApi(booted, "PATCH", `/threads/${rootId}`, {
        requestId: nextRequestId(),
        settings: { model: own },
      });
      expect(patch.status).toBe(200);

      expect(await listedModel(booted, rootId)).toEqual(own);
      expect(await sentModelId(booted, rootId)).toBe("faux-root");
    });

    it("changing the project's default model updates a listed thread without a restart", async () => {
      const booted = await boot();
      const project = await addProject(booted, dir);
      const rootId = await createRoot(booted, project);
      expect(await listedModel(booted, rootId)).toEqual({
        provider: provider.provider.id,
        id: "faux-1",
      });

      const first = { provider: provider.provider.id, id: "faux-project" };
      await putProjectModel(booted, project.id, first);
      expect(await listedModel(booted, rootId)).toEqual(first);
      expect(await sentModelId(booted, rootId)).toBe("faux-project");

      const second = { provider: provider.provider.id, id: "faux-global" };
      await putProjectModel(booted, project.id, second);
      expect(await listedModel(booted, rootId)).toEqual(second);
      expect(await sentModelId(booted, rootId)).toBe("faux-global");
    });

    it("with no project or global default, a root runs on the pi CLI default", async () => {
      const booted = await boot();
      const project = await addProject(booted, dir);
      const rootId = await createRoot(booted, project);

      expect(await listedModel(booted, rootId)).toEqual({
        provider: provider.provider.id,
        id: "faux-1",
      });
      expect(await sentModelId(booted, rootId)).toBe("faux-1");
    });
  });

  it("the first settings reads after boot see the saved settings, with no wait (ARCH.7)", async () => {
    const first = await boot();
    const project = await addProject(first, dir);
    const model = { provider: provider.provider.id, id: "faux-project" };
    const put = await callApi(first, "PUT", `/projects/${project.id}/settings`, {
      requestId: nextRequestId(),
      settings: {
        ...(await currentSettings(first, project.id)),
        defaultModel: model,
        buildLimit: 1,
      },
    });
    expect(put.status).toBe(200);
    const global = await callApi(first, "GET", "/settings");
    const putGlobal = await callApi(first, "PUT", "/settings", {
      requestId: nextRequestId(),
      settings: { ...GlobalSettingsResponseSchema.parse(global.json).settings, buildCap: 5 },
    });
    expect(putGlobal.status).toBe(200);
    const rootId = await createRoot(first, project);
    await first.server.close();
    open.splice(0);

    // Read in the same tick `createServer` resolved: nothing else had a chance to finish a load.
    let seen: { model: unknown; globalCap: number; projectLimit: number | undefined } | undefined;
    const restarted = await bootComposed({
      dir,
      provider,
      onCreated: (booted) => {
        const limits = booted.buildLimits();
        seen = {
          model: booted.projects.settings.defaultModel(project.id),
          globalCap: limits.globalCap,
          projectLimit: limits.projectLimit(project.id),
        };
      },
    });
    open.push(restarted);
    expect(seen).toEqual({ model, globalCap: 5, projectLimit: 1 });
    await restarted.threads.projection().ready();
    expect(restarted.threads.settings(rootId)?.model).toEqual(model);
  });
});
