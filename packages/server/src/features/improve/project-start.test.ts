/**
 * LF.10 Improve per project (FR-I1, FR-I2): real server and Harness on temp SQLite, the scripted
 * faux provider, and two temp git repositories registered as projects.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import type { EnabledExtensions } from "@/features/feature-roots/launch/feature-launch";
import type { ProjectsFeature } from "@/features/projects/feature";
import {
  createScopedThreads,
  createTestProject,
} from "@/features/projects/testing/create-test-project";
import { createRunsFeature, NO_RUN_PARTICIPANTS } from "@/features/runs/feature";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import type { ThreadsFeature } from "@/features/threads/feature";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { createDriverProposeCheck, renderDriverSection } from "./driver/driver";
import type { GenerateTitle } from "@/features/threads/title/model-title";
import { createImproveFeature } from "./feature";
import { firstLineTitle } from "@/features/threads/first-line-title";
import { isDriver } from "./start";

const StartResponseSchema = CreatedThreadResponseSchema.extend({ rootId: z.string() });

type Booted = {
  server: CanopyServer;
  threads: ThreadsFeature;
  projects: ProjectsFeature;
  token: string;
};

let dir: string;
let provider: ScriptedProvider;
const open: Booted[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-project-improve-");
  await mkdir(join(dir, "data"), { recursive: true });
  // No `improve.repoPath`: the project route must not need it.
  await writeJson(join(dir, "config", "config.json"), {});
  provider = createScriptedProvider({ extraModelIds: ["faux-2"] });
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(
  enabledExtensions?: EnabledExtensions,
  generateTitle?: GenerateTitle,
): Promise<Booted> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.provider.id,
    defaultModel: "faux-1",
  });
  const { threads, projects } = createScopedThreads(
    generateTitle === undefined ? {} : { titleGenerator: () => generateTitle },
  );
  const runs = createRunsFeature({
    threads,
    cavemanMode: "off",
    participants: NO_RUN_PARTICIPANTS,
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
    features: [
      modelsFeature,
      threads,
      projects,
      runs,
      createImproveFeature({
        threads,
        runs,
        projects,
        ...(enabledExtensions === undefined ? {} : { enabledExtensions }),
      }),
    ],
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider.provider],
  });
  const { token } = await pair(server);
  const booted = { server, threads, projects, token };
  open.push(booted);
  return booted;
}

async function start(booted: Booted, projectId: string, body: object, status = 201) {
  const res = await callApi(booted, "POST", `/projects/${projectId}/improve`, body);
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.json)}`);
  return StartResponseSchema.parse(res.json);
}

describe("firstLineTitle", () => {
  it("keeps the first line, cut to 80 characters", () => {
    expect(firstLineTitle("  Fix the toolbar  \nmore detail")).toBe("Fix the toolbar");
    expect(firstLineTitle("x".repeat(100))).toBe("x".repeat(80));
  });

  it("leaves out /skill: references, unless the line is nothing else", () => {
    expect(firstLineTitle("/skill:design Polish the header")).toBe("Polish the header");
    expect(firstLineTitle("Polish the header /skill:design /skill:shadcn")).toBe(
      "Polish the header",
    );
    expect(firstLineTitle("/skill:design")).toBe("/skill:design");
  });
});

describe("the removed W13 routes (F6)", () => {
  it("boots with an old improve.repoPath key and serves no /improve route", async () => {
    await writeJson(join(dir, "config", "config.json"), { improve: { repoPath: dir } });
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    expect((await callApi(booted, "GET", "/improve")).status).toBe(404);
    expect((await callApi(booted, "PUT", "/improve/config", { repoPath: dir })).status).toBe(404);
    const old = await callApi(booted, "POST", "/improve", { requestId: "o-1", text: "Hi" });
    expect(old.status).toBe(404);
    expect(booted.threads.projection().threads()).toEqual([]);

    const started = await start(booted, project.id, { requestId: "s-1", text: "Dark mode" });
    expect(booted.threads.projection().thread(started.threadId)?.doc.mode).toBe("discuss");
  }, 30_000);
});

describe("POST /projects/:id/improve", () => {
  it("fixes the driver's skills and extensions when it is created (F4, FR-E8)", async () => {
    provider.enqueue(answer("noted"));
    const switches = new Map<string, string[]>();
    const booted = await boot(async (projectId) => switches.get(projectId) ?? []);
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    switches.set(project.id, ["lint-guard", "notify"]);
    const started = await start(booted, project.id, { requestId: "e-1", text: "Dark mode" });
    switches.set(project.id, ["other"]);

    const driver = booted.threads.projection().thread(started.threadId)?.doc;
    expect(driver?.skills).toEqual({ picked: [], runFirst: [] });
    expect(driver?.extensions).toEqual(["lint-guard", "notify"]);
  }, 30_000);

  it("two concurrent first Starts in a project make one root", async () => {
    provider.enqueue(answer("a"), answer("b"));
    const booted = await boot();
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    const [a, b] = await Promise.all([
      start(booted, project.id, { requestId: "c-1", text: "One" }),
      start(booted, project.id, { requestId: "c-2", text: "Two" }),
    ]);
    expect(a.rootId).toBe(b.rootId);
    expect(a.threadId).not.toBe(b.threadId);
  }, 30_000);

  it("creates a Discuss driver in each project's own Improve root (AC-I1)", async () => {
    provider.enqueue(answer("noted"), answer("noted"), answer("noted"));
    const booted = await boot();
    const service = booted.projects.service();
    const a = await createTestProject({ projects: service, path: join(dir, "a") });
    const b = await createTestProject({ projects: service, path: join(dir, "b") });

    const first = await start(booted, a.project.id, { requestId: "s-1", text: "Add dark mode" });
    const second = await start(booted, a.project.id, { requestId: "s-2", text: "Fix login" });
    const other = await start(booted, b.project.id, { requestId: "s-3", text: "Add search" });

    const projection = booted.threads.projection();
    expect(second.rootId).toBe(first.rootId);
    expect(other.rootId).not.toBe(first.rootId);
    const rootA = projection.thread(first.rootId)?.doc;
    expect(rootA).toMatchObject({
      kind: "head",
      system: "improve",
      projectId: a.project.id,
      repo: { path: a.project.path, baseBranch: a.project.baseBranch },
    });
    expect(projection.thread(other.rootId)?.doc.projectId).toBe(b.project.id);
    const driver = projection.thread(first.threadId)?.doc;
    expect(driver).toMatchObject({ rootId: first.rootId, mode: "discuss", title: "Add dark mode" });
    expect(isDriver(projection, first.threadId)).toBe(true);
    expect(isDriver(projection, first.rootId)).toBe(false);
  }, 30_000);

  it("checks a driver's propose_threads against its project (AC-I1, FR-I3)", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    const started = await start(booted, project.id, { requestId: "s-1", text: "Dark mode" });
    const catalog = {
      skills: [{ name: "tdd", description: "Test first" }],
      extensions: [{ id: "global:lint" }],
    };
    const asked: string[] = [];
    const check = createDriverProposeCheck({
      projection: () => booted.threads.projection(),
      catalog: async (projectId) => {
        asked.push(projectId);
        return catalog;
      },
    });
    const node = { key: "b1", title: "API", brief: "b", mode: "build" as const, dependsOn: [] };
    const unknown = [{ ...node, tags: [], skills: ["nope"] }];
    expect(await check({ callerId: started.threadId, branches: unknown })).toBe(
      '"API": skill "nope" is not enabled for this project',
    );
    expect(asked).toEqual([project.id]);
    const known = [{ ...node, tags: [], skills: ["tdd"], extensions: ["global:lint"] }];
    expect(await check({ callerId: started.threadId, branches: known })).toBeNull();
    // Not a driver: the Improve root HEAD itself.
    expect(await check({ callerId: started.rootId, branches: unknown })).toBeNull();

    const section = renderDriverSection(catalog);
    expect(section).toContain("- tdd: Test first");
    expect(section).toContain("- global:lint");
    expect(section).toContain("Never launch without approval");
    // The discussion comes first: answer in prose, then ask back; ask before drafting a plan.
    expect(section).toContain("answer the user's question in your first sentence");
    expect(section).toContain("write one line saying what you are checking");
    expect(section).toContain("Ask open questions in prose");
    expect(section).toContain("Want me to draft the plan?");
  }, 30_000);

  it("is idempotent per requestId", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    const body = { requestId: "s-1", text: "Add dark mode" };
    const first = await start(booted, project.id, body);
    const retry = await start(booted, project.id, body, 200);
    expect(retry).toEqual(first);
  }, 30_000);

  it("puts the picked settings on the driver before its first turn", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    const model = { provider: provider.model.provider, id: "faux-2" };
    const body = {
      requestId: "p-1",
      text: "Add dark mode",
      settings: { model, thinkingLevel: "low" },
    };
    const started = await start(booted, project.id, body);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    expect(provider.requests[0]?.modelId).toBe("faux-2");
    const driver = booted.threads.projection().thread(started.threadId)?.doc;
    expect(driver?.settings).toEqual({ model, thinkingLevel: "low" });

    // A later change is not undone by a retried Start.
    const patched = await callApi(booted, "PATCH", `/threads/${started.threadId}`, {
      requestId: "p-2",
      settings: { thinkingLevel: "high" },
    });
    expect(patched.status).toBe(200);
    expect(booted.threads.settings(started.threadId)?.thinkingLevel).toBe("high");
    expect(await start(booted, project.id, body, 200)).toEqual(started);
    expect(booted.threads.settings(started.threadId)?.thinkingLevel).toBe("high");
  }, 30_000);

  it("titles a new driver with its own model, once per Start", async () => {
    const calls: Parameters<GenerateTitle>[0][] = [];
    const booted = await boot(undefined, async (input) => {
      calls.push(input);
      return "Dark mode for the app.";
    });
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    provider.enqueue(answer("on it"));
    const model = { provider: provider.model.provider, id: "faux-2" };
    const body = { requestId: "t-1", text: "Add dark mode\nto every page", settings: { model } };
    const started = await start(booted, project.id, body);
    await vi.waitFor(() =>
      expect(booted.threads.projection().thread(started.threadId)?.doc.title).toBe(
        "Dark mode for the app",
      ),
    );
    expect(calls).toEqual([{ model, text: "Add dark mode\nto every page" }]);
    // The Improve root keeps its fixed title.
    expect(booted.threads.projection().thread(started.rootId)?.doc.title).toBe("Improve");

    expect(await start(booted, project.id, body, 200)).toEqual(started);
    expect(calls).toHaveLength(1);
  }, 30_000);

  it("is 404 for an unknown project and 400 for empty text", async () => {
    const booted = await boot();
    const { project } = await createTestProject({
      projects: booted.projects.service(),
      path: join(dir, "a"),
    });
    const missing = await callApi(booted, "POST", "/projects/nope/improve", {
      requestId: "s-1",
      text: "x",
    });
    expect(missing.status).toBe(404);
    const empty = await callApi(booted, "POST", `/projects/${project.id}/improve`, {
      requestId: "s-2",
      text: "  ",
    });
    expect(empty.status).toBe(400);
  }, 30_000);
});
