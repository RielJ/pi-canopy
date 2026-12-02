/**
 * pi extensions in real runs (loop factory LF.8): the Settings list (AC-E2), a run calling an
 * enabled extension's tool (AC-E1), `runEnded` after an aborted run, and the missing-path refusal.
 */
import { copyFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import {
  CreateRootResponseSchema,
  ListExtensionsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { ProjectSettingsSchema } from "@pi-canopy/shared/projects/settings";
import { CANOPY_NOTICE_KIND } from "@pi-canopy/shared/threads/transcript-entries";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { createServer, type CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import type { ProjectsFeature } from "@/features/projects/feature";
import {
  createScopedThreads,
  createTestProject,
} from "@/features/projects/testing/create-test-project";
import { createRunsFeature, NO_RUN_PARTICIPANTS, type RunsFeature } from "@/features/runs/feature";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import type { ThreadsFeature } from "@/features/threads/feature";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { readLiveProjectPaths } from "./catalog";
import { createExtensionsFeature } from "./feature";

const FIXTURES = join(import.meta.dirname, "testing", "fixtures");
const LIFECYCLE_FIXTURE = join(import.meta.dirname, "instances", "fixtures", "lifecycle.js");

/** What the lifecycle fixture recorded on `globalThis.__lifecycleEvents`. */
const lifecycleEvents = (): string[] =>
  z.array(z.string()).parse(Reflect.get(globalThis, "__lifecycleEvents") ?? []);
const ctx = BACKGROUND_CONTEXT;

type Booted = {
  readonly server: CanopyServer;
  readonly token: string;
  readonly threads: ThreadsFeature;
  readonly projects: ProjectsFeature;
  readonly runs: RunsFeature;
  readonly runEnded: ReturnType<typeof vi.fn<(threadId: string) => void>>;
};

let dir: string;
let home: string;
let provider: ScriptedProvider;
const open: Booted[] = [];
let requests = 0;
const nextRequestId = () => RequestIdSchema.parse(`ext-req-${(requests += 1)}`);

beforeEach(async () => {
  dir = await tempDir("pi-canopy-ext-");
  home = join(dir, "home");
  provider = createScriptedProvider();
});

afterEach(async () => {
  vi.useRealTimers();
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

/** A global extension, so it is in the dispatcher's catalog from the first boot. */
async function installGlobal(fixture: string): Promise<void> {
  const target = join(home, ".pi", "agent", "extensions");
  await mkdir(target, { recursive: true });
  await copyFile(join(FIXTURES, fixture), join(target, fixture));
}

async function boot(): Promise<Booted> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.provider.id,
    defaultModel: "faux-1",
  });
  const { threads, projects } = createScopedThreads();
  const extensions = createExtensionsFeature({
    projects,
    threads,
    homeDir: home,
  });
  const runEnded = vi.fn<(threadId: string) => void>();
  const runs = createRunsFeature({
    threads,
    cavemanMode: "off",
    participants: NO_RUN_PARTICIPANTS,
    projects,
    piExtensions: {
      async dispatcher(input) {
        const real = await extensions.dispatcher(input);
        return {
          ...real,
          runEnded: (threadId) => {
            runEnded(threadId);
            real.runEnded(threadId);
          },
        };
      },
    },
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
    features: [modelsFeature, threads, projects, extensions, runs],
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider.provider],
  });
  const { token } = await pair(server);
  const booted = { server, token, threads, projects, runs, runEnded };
  open.push(booted);
  return booted;
}

/** Close the server and boot a new one on the same data and config: the catalog is read again. */
async function restart(booted: Booted): Promise<Booted> {
  await booted.server.close();
  open.splice(open.indexOf(booted), 1);
  return boot();
}

async function addProject(
  booted: Booted,
  name: string,
  extensions: Record<string, boolean> = {},
): Promise<{ id: string; path: string }> {
  const service = booted.projects.service();
  const { project } = await createTestProject({ projects: service, path: join(dir, name) });
  const current = await service.settings(project.id);
  if (current === undefined) throw new Error("no settings");
  const settings = ProjectSettingsSchema.parse({
    name: project.name,
    baseBranch: project.baseBranch,
    extensions,
  });
  const put = await service.putProjectSettings(project.id, settings);
  expect(put.kind).toBe("ok");
  return { id: project.id, path: project.path };
}

async function createRoot(booted: Booted, project: { id: string; path: string }): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Extension root",
    repoPath: project.path,
    projectId: project.id,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function waitIdle(booted: Booted, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

describe("GET /projects/:id/extensions", () => {
  it("lists switches, and the recorder's level for enabled ones (AC-E2)", async () => {
    for (const fixture of ["supported.js", "partial.js", "unsupported.js"]) {
      await installGlobal(fixture);
    }
    const booted = await boot();
    const project = await addProject(booted, "repo-a", {
      "global:supported": true,
      "global:partial": true,
      "global:unsupported": true,
    });
    const off = await addProject(booted, "repo-b");

    const res = await callApi(booted, "GET", `/projects/${project.id}/extensions`);
    expect(res.status).toBe(200);
    const listed = ListExtensionsResponseSchema.parse(res.json).extensions;
    expect(
      Object.fromEntries(listed.map((e) => [e.id, { enabled: e.enabled, level: e.level }])),
    ).toEqual({
      "global:supported": { enabled: true, level: "supported" },
      "global:partial": { enabled: true, level: "partial" },
      "global:unsupported": { enabled: true, level: "unsupported" },
    });
    expect(listed.find((e) => e.id === "global:partial")?.skipped.length).toBeGreaterThan(0);

    const offList = ListExtensionsResponseSchema.parse(
      (await callApi(booted, "GET", `/projects/${off.id}/extensions`)).json,
    ).extensions;
    expect(offList.map((e) => [e.id, e.enabled, e.level])).toEqual(
      expect.arrayContaining([
        ["global:supported", false, "unknown"],
        ["global:partial", false, "unknown"],
        ["global:unsupported", false, "unknown"],
      ]),
    );

    expect((await callApi(booted, "GET", "/projects/nope/extensions")).status).toBe(404);
  });

  it("flags an enabled extension the dispatcher did not load: switched on after the server started (F19)", async () => {
    await installGlobal("supported.js");
    const first = await boot();
    const project = await addProject(first, "repo-late", { "global:supported": true });
    const off = await addProject(first, "repo-late-off");
    // `supported` is on in a project, so the next start loads it; `lifecycle` is switched on later.
    const booted = await restart(first);
    const target = join(home, ".pi", "agent", "extensions");
    await copyFile(LIFECYCLE_FIXTURE, join(target, "lifecycle.js"));
    const put = await booted.projects.service().putProjectSettings(
      project.id,
      ProjectSettingsSchema.parse({
        name: "repo-late",
        baseBranch: "main",
        extensions: { "global:supported": true, "global:lifecycle": true },
      }),
    );
    expect(put.kind).toBe("ok");

    const listed = ListExtensionsResponseSchema.parse(
      (await callApi(booted, "GET", `/projects/${project.id}/extensions`)).json,
    ).extensions;
    expect(Object.fromEntries(listed.map((e) => [e.id, e.toolsNeedRestart]))).toEqual({
      "global:supported": undefined,
      "global:lifecycle": true,
    });

    const offList = ListExtensionsResponseSchema.parse(
      (await callApi(booted, "GET", `/projects/${off.id}/extensions`)).json,
    ).extensions;
    expect(offList.every((e) => e.toolsNeedRestart === undefined)).toBe(true);
  });
});

describe("runs with pi extensions", () => {
  it("an enabled extension's tool and guard run; a thread with it off gets 'not available' (AC-E1)", async () => {
    await installGlobal("supported.js");
    const first = await boot();
    const on = await addProject(first, "repo-on", { "global:supported": true });
    const off = await addProject(first, "repo-off");
    const booted = await restart(first);

    const onThread = await createRoot(booted, on);
    provider.enqueue(
      callTools(
        toolCall("fixture_count", { text: "hi" }, "c-1"),
        toolCall("fixture_count", { text: "forbidden" }, "c-2"),
      ),
      answer("done"),
    );
    const sent = await booted.runs.send(onThread, {
      mode: "discuss",
      requestId: nextRequestId(),
      text: "count",
    });
    expect(sent).toEqual({ kind: "accepted" });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    await waitIdle(booted, onThread);
    const [counted, blocked] = toolResultTexts(provider.requests[1]!);
    expect(counted).toBe("count=1 text=hi");
    expect(blocked).toContain("fixture says no");
    // FR-E8: the set is stamped on the row at the first run.
    await vi.waitFor(() =>
      expect(booted.threads.projection().thread(onThread)?.doc.extensions).toEqual([
        "global:supported",
      ]),
    );

    const offThread = await createRoot(booted, off);
    provider.enqueue(callTools(toolCall("fixture_count", { text: "hi" }, "c-3")), answer("ok"));
    await booted.runs.send(offThread, {
      mode: "discuss",
      requestId: nextRequestId(),
      text: "count",
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(4));
    await waitIdle(booted, offThread);
    // The dispatcher refuses, or Pi Durable does once FR-T5 has hidden the tool (I23).
    expect(toolResultTexts(provider.requests[3]!)).toEqual([
      expect.stringContaining("Tool fixture_count is not available"),
    ]);
    await vi.waitFor(() =>
      expect(booted.threads.projection().thread(offThread)?.doc.extensions).toEqual([]),
    );
    expect(provider.requests[1]!.toolNames).toContain("fixture_count");
    // FR-T5: after its first run the thread is never offered a tool it did not enable.
    provider.enqueue(answer("ok"));
    await booted.runs.send(offThread, {
      mode: "discuss",
      requestId: nextRequestId(),
      text: "again",
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(5));
    await waitIdle(booted, offThread);
    expect(provider.requests[4]!.toolNames).not.toContain("fixture_count");
  });

  it("runs a discuss thread's extensions in its scratch worktree, the commit its read tools see", async () => {
    await installGlobal("cwd.js");
    const first = await boot();
    const project = await addProject(first, "repo-cwd", { "global:cwd": true });
    const booted = await restart(first);

    const root = await createRoot(booted, project);
    provider.enqueue(callTools(toolCall("fixture_cwd", {}, "c-1")), answer("done"));
    await booted.runs.send(root, { mode: "discuss", requestId: nextRequestId(), text: "where" });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    await waitIdle(booted, root);
    const [cwd] = toolResultTexts(provider.requests[1]!);
    // Not the user's checkout, which may be on another branch or hold uncommitted work.
    expect(cwd).not.toBe(project.path);
    expect(cwd).toBe(join(dir, "data", "scratch", root, root));
  });

  it("sends no tool of a disabled extension, and keeps canopy's own tools (read once)", async () => {
    for (const fixture of ["supported.js", "partial.js", "shadow.js"]) {
      await installGlobal(fixture);
    }
    const first = await boot();
    // `supported` and `shadow` are on in one project; `partial` is on nowhere.
    const project = await addProject(first, "repo-tools", {
      "global:supported": true,
      "global:shadow": true,
    });
    const off = await addProject(first, "repo-tools-off");
    const booted = await restart(first);

    // A thread in a project with none of them switched on sees none of their tools.
    for (const target of [project, off]) {
      const threadId = await createRoot(booted, target);
      provider.enqueue(answer("ok"));
      await booted.runs.send(threadId, {
        mode: "discuss",
        requestId: nextRequestId(),
        text: "hi",
      });
      await vi.waitFor(() => expect(provider.pending()).toBe(0));
      await waitIdle(booted, threadId);
    }
    expect(provider.requests).toHaveLength(2);
    for (const request of provider.requests) {
      expect(request.toolNames).not.toContain("fixture_partial");
      expect(request.toolNames.filter((name) => name === "read")).toHaveLength(1);
    }
    // FR-T5 from the first request on: only the project that switched them on gets their tools.
    expect(provider.requests[0]!.toolNames).toEqual(
      expect.arrayContaining(["fixture_count", "web_search"]),
    );
    expect(provider.requests[1]!.toolNames).not.toContain("fixture_count");
    expect(provider.requests[1]!.toolNames).not.toContain("web_search");
  });

  it("posts a canopy.notice when an extension's hook throws (FR-E10)", async () => {
    await installGlobal("throws.js");
    const first = await boot();
    const project = await addProject(first, "repo-throws", { "global:throws": true });
    const booted = await restart(first);
    const threadId = await createRoot(booted, project);
    provider.enqueue(callTools(toolCall("read", { path: "README.md" }, "r-1")), answer("ok"));
    await booted.runs.send(threadId, { mode: "discuss", requestId: nextRequestId(), text: "go" });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    await waitIdle(booted, threadId);
    const thread = booted.threads.projection().thread(threadId);
    const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
    await vi.waitFor(async () => {
      const list = await conversation!.entries({ order: "ascending" }, 500, undefined, ctx);
      expect(list.items.filter((e) => e.kind === CANOPY_NOTICE_KIND).map((e) => e.data)).toEqual([
        {
          cause: "extension_failed",
          extensionId: "global:throws",
          text: expect.stringContaining("fixture hook failed"),
        },
      ]);
    });
  });

  it("lists live project paths for the next start's catalog", async () => {
    const booted = await boot();
    const project = await addProject(booted, "repo-catalog");
    await booted.server.close();
    open.splice(open.indexOf(booted), 1);
    const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
    expect(await readLiveProjectPaths({ harnessDb: paths.harnessDb, context: ctx })).toEqual([
      project.path,
    ]);
  });

  it("calls runEnded after an aborted run and the idle timer then shuts the instance down", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    Reflect.set(globalThis, "__lifecycleEvents", []);
    const target = join(home, ".pi", "agent", "extensions");
    await mkdir(target, { recursive: true });
    await copyFile(LIFECYCLE_FIXTURE, join(target, "lifecycle.js"));
    const first = await boot();
    const project = await addProject(first, "repo-abort", { "global:lifecycle": true });
    const booted = await restart(first);
    const threadId = await createRoot(booted, project);
    provider.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return answer("too late");
    });
    await booted.runs.send(threadId, { mode: "discuss", requestId: nextRequestId(), text: "go" });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    expect(await booted.runs.stop(threadId)).toEqual({ kind: "accepted" });
    await vi.waitFor(() => expect(booted.runEnded).toHaveBeenCalledWith(threadId));
    expect(lifecycleEvents()).toEqual(["start count=0"]);

    // F25: the abort armed the ten-minute idle timer.
    await vi.advanceTimersByTimeAsync(599_000);
    expect(lifecycleEvents()).toEqual(["start count=0"]);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() =>
      expect(lifecycleEvents()).toEqual(["start count=0", "shutdown count=0"]),
    );
  });

  it("refuses runs.send while the project's folder is missing", async () => {
    const booted = await boot();
    const project = await addProject(booted, "repo-gone");
    const threadId = await createRoot(booted, project);
    await rename(project.path, `${project.path}-moved`);
    const result = await booted.runs.send(threadId, {
      mode: "discuss",
      requestId: nextRequestId(),
      text: "hello",
    });
    expect(result.kind).toBe("conflict");
    expect(provider.requests).toHaveLength(0);
  });
});
