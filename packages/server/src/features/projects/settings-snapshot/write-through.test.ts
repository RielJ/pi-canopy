/**
 * F53: a settings save reaches every synchronous reader before it resolves, through the live
 * server's composition. No test here waits between the save and the read.
 */
import { join } from "node:path";
import {
  GlobalSettingsResponseSchema,
  ProjectSettingsResponseSchema,
  ThreadRowResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { ProjectSettings } from "@pi-canopy/shared/projects/settings";
import { StatusViewSchema } from "@pi-canopy/shared/projects/status-view";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeSkill } from "@/features/skills/testing/skill-files";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  waitIdle,
  writeThread,
} from "@/features/threads/views/testing/composed-server";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-settings-snapshot-");
  provider = createScriptedProvider({ extraModelIds: ["faux-project", "faux-other"] });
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

async function putProjectSettings(
  booted: ComposedServer,
  projectId: string,
  patch: Partial<ProjectSettings>,
): Promise<void> {
  const put = await callApi(booted, "PUT", `/projects/${projectId}/settings`, {
    requestId: nextRequestId(),
    settings: { ...(await currentSettings(booted, projectId)), ...patch },
  });
  expect(put.status).toBe(200);
}

function sectionOf(request: CapturedRequest | undefined, name: string): string | undefined {
  for (const message of request?.messages ?? []) {
    const section = message.role === "system" ? message.sections?.[name] : undefined;
    if (typeof section === "string") return section;
  }
  return undefined;
}

describe("project settings snapshot write-through (F53)", { timeout: 30_000 }, () => {
  it("a saved project model reaches run settings and a tag row with no wait", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    await writeThread(booted, rootId, (row) => {
      row.suggestedTags = ["ui"];
    });

    const model = { provider: provider.provider.id, id: "faux-project" };
    await putProjectSettings(booted, project.id, { defaultModel: model });
    // Build runs and the autoComplete watch read `settings(threadId)` synchronously.
    expect(booted.threads.settings(rootId)?.model).toEqual(model);

    const accepted = await callApi(booted, "POST", `/threads/${rootId}/tags/accept`, {
      requestId: nextRequestId(),
      tag: "ui",
    });
    expect(accepted.status).toBe(200);
    expect(ThreadRowResponseSchema.parse(accepted.json).thread.settings.model).toEqual(model);
  });

  it("a project save through the service is visible when it resolves", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    const service = booted.projects.service();
    const own = await currentSettings(booted, project.id);

    const model = { provider: provider.provider.id, id: "faux-other" };
    const saved = await service.putProjectSettings(project.id, { ...own, defaultModel: model });
    expect(saved.kind).toBe("ok");
    expect(booted.threads.settings(rootId)?.model).toEqual(model);
  });

  it("a saved build cap and project limit reach status and the scheduler with no wait", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const global = await callApi(booted, "GET", "/settings");
    const put = await callApi(booted, "PUT", "/settings", {
      requestId: nextRequestId(),
      settings: { ...GlobalSettingsResponseSchema.parse(global.json).settings, buildCap: 3 },
    });
    expect(put.status).toBe(200);
    const status = await callApi(booted, "GET", `/status?projectId=${project.id}`);
    expect(StatusViewSchema.parse(status.json).buildLimit).toBe(3);

    await putProjectSettings(booted, project.id, { buildLimit: 5 });
    const after = await callApi(booted, "GET", `/status?projectId=${project.id}`);
    expect(StatusViewSchema.parse(after.json).buildLimit).toBe(5);
    await putProjectSettings(booted, project.id, { buildLimit: 1 });
    expect(booted.buildLimits().globalCap).toBe(3);
    expect(booted.buildLimits().projectLimit(project.id)).toBe(1);
  });

  it("saved skill modes reach the next run's skills section", async () => {
    for (const folder of ["keep-me", "drop-me"]) {
      await writeSkill({
        dir: join(dir, "home", ".pi", "agent", "skills"),
        folder,
        description: `Skill ${folder}`,
        body: "BODY\n",
      });
    }
    const booted = await boot();
    const project = await addProject(booted, dir);
    await putProjectSettings(booted, project.id, {
      skills: { "keep-me": "auto", "drop-me": "off" },
    });
    const rootId = await createRoot(booted, project);

    provider.enqueue(answer("ok"));
    const sent = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
      requestId: nextRequestId(),
      text: "hello",
      mode: "discuss",
    });
    expect(sent.status).toBe(202);
    await waitIdle(booted, provider, rootId);
    const section = sectionOf(provider.requests.at(-1), "skills");
    expect(section).toContain("keep-me");
    expect(section).not.toContain("drop-me");
  });
});
