/**
 * Options `composeFeatures` passes between features, where a missing line still type-checks:
 * `/status` reads project settings (F31).
 */
import { ProjectSettingsResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { StatusViewSchema } from "@pi-canopy/shared/projects/status-view";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addProject,
  bootComposed,
  type ComposedServer,
  nextRequestId,
} from "@/features/threads/views/testing/composed-server";
import {
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-run-server-wiring-");
  provider = createScriptedProvider();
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
});
