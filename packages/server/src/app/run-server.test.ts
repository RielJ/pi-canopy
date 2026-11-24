/**
 * The live server's composition (`composeFeatures`, loop factory LF.12) booted through
 * `createServer` with a scripted provider: the Improve driver's section and plan check (FR-I3,
 * FR-I4), extension stamping on launch (FR-E8), and feature roots (FR-M1, FR-M2).
 */
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  ListPlansResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { ProjectSettingsSchema } from "@pi-canopy/shared/projects/settings";
import { PROPOSE_THREADS_RESULT_TEXT } from "@pi-canopy/shared/threads/agent-tools";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { createServer, type CanopyServer } from "@/app/create-server";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { harnessThreadWriter } from "@/features/feature-roots/merge/feature";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import type { TestRepo } from "@/features/threads/testing";
import {
  answer,
  callTools,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { composeFeatures } from "./run-server";

const ctx = BACKGROUND_CONTEXT;
const EXTENSION_FIXTURES = join(import.meta.dirname, "..", "features", "extensions", "testing");

type Booted = {
  readonly server: CanopyServer;
  readonly token: string;
} & Omit<ReturnType<typeof composeFeatures>, "features">;

let dir: string;
let home: string;
let provider: ScriptedProvider;
const open: Booted[] = [];
let requests = 0;
const nextRequestId = () => RequestIdSchema.parse(`wire-req-${(requests += 1)}`);

beforeEach(async () => {
  dir = await tempDir("pi-canopy-wire-");
  home = join(dir, "home");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<Booted> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.provider.id,
    defaultModel: "faux-1",
  });
  const { features, ...composed } = composeFeatures({ homeDir: home });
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
  const { token } = await pair(server);
  const booted = { server, token, ...composed };
  open.push(booted);
  return booted;
}

async function addProject(
  booted: Booted,
  extensions: Record<string, boolean> = {},
): Promise<{ id: string; repo: TestRepo }> {
  const service = booted.projects.service();
  const { project, repo } = await createTestProject({ projects: service, path: join(dir, "repo") });
  const settings = ProjectSettingsSchema.parse({
    name: project.name,
    baseBranch: project.baseBranch,
    extensions,
  });
  expect((await service.putProjectSettings(project.id, settings)).kind).toBe("ok");
  return { id: project.id, repo };
}

function thread(booted: Booted, threadId: string) {
  const found = booted.threads.projection().thread(threadId);
  if (found === undefined) throw new Error(`no thread ${threadId}`);
  return found;
}

async function waitIdle(booted: Booted, threadId: string): Promise<void> {
  const conversation = await booted.server.harness.conversation(
    thread(booted, threadId).conversationId,
    ctx,
  );
  await conversation?.waitForIdle(ctx);
}

async function startDriver(booted: Booted, projectId: string): Promise<string> {
  const res = await callApi(booted, "POST", `/projects/${projectId}/improve`, {
    requestId: nextRequestId(),
    text: "Improve the login flow",
  });
  expect(res.status).toBe(201);
  const { threadId } = CreatedThreadResponseSchema.parse(res.json);
  await waitIdle(booted, threadId);
  return threadId;
}

async function createRoot(booted: Booted, project: { id: string; repo: TestRepo }) {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Plain root",
    repoPath: project.repo.path,
    projectId: project.id,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function sendDiscuss(booted: Booted, threadId: string, text: string): Promise<void> {
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text,
    mode: "discuss",
  });
  expect(res.status).toBe(202);
  await waitIdle(booted, threadId);
}

function sectionOf(request: CapturedRequest, name: string): string | undefined {
  for (const message of request.messages) {
    const section = message.role === "system" ? message.sections?.[name] : undefined;
    if (typeof section === "string") return section;
  }
  return undefined;
}

const proposal = (extra: Record<string, unknown> = {}) =>
  callTools(
    toolCall("propose_threads", {
      threads: [{ title: "Node A", brief: "Build node A.", mode: "build", ...extra }],
    }),
  );

describe("the Improve driver in the live server (FR-I3, FR-I4)", { timeout: 30_000 }, () => {
  it("gives a driver the feature_driver section and a plain root none", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    provider.enqueue(answer("ok"), answer("ok"));
    await startDriver(booted, project.id);
    const driverRequests = provider.requests.length;
    expect(provider.requests.some((r) => sectionOf(r, "feature_driver") !== undefined)).toBe(true);

    const rootId = await createRoot(booted, project);
    await sendDiscuss(booted, rootId, "hello");
    const later = provider.requests.slice(driverRequests);
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((r) => sectionOf(r, "feature_driver") === undefined)).toBe(true);
  });

  it("refuses a driver plan naming an unknown skill and does not check a plain root", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    provider.enqueue(proposal({ skills: ["no-such-skill"] }), answer("noted"));
    await startDriver(booted, project.id);
    const refused = toolResultTexts(provider.requests.at(-1)!).join("\n");
    expect(refused).toContain("Node A");
    expect(refused).toContain("no-such-skill");
    expect(refused).not.toContain(PROPOSE_THREADS_RESULT_TEXT);

    const rootId = await createRoot(booted, project);
    provider.enqueue(proposal({ skills: ["no-such-skill"] }), answer("noted"));
    await sendDiscuss(booted, rootId, "split it");
    expect(toolResultTexts(provider.requests.at(-1)!).join("\n")).toContain(
      PROPOSE_THREADS_RESULT_TEXT,
    );
  });

  it("stamps the project's enabled extension on a launched driver node (FR-E8)", async () => {
    const target = join(home, ".pi", "agent", "extensions");
    await mkdir(target, { recursive: true });
    await copyFile(
      join(EXTENSION_FIXTURES, "fixtures", "supported.js"),
      join(target, "supported.js"),
    );
    const booted = await boot();
    const project = await addProject(booted, { "global:supported": true });
    provider.enqueue(proposal(), answer("proposed"));
    const driverId = await startDriver(booted, project.id);

    const listed = await callApi(booted, "GET", `/threads/${driverId}/plans`);
    expect(listed.status).toBe(200);
    const [plan] = ListPlansResponseSchema.parse(listed.json).plans;
    const launched = await callApi(booted, "POST", `/plans/${plan!.id}/launch`, {
      requestId: nextRequestId(),
    });
    expect(launched.status).toBe(200);
    await vi.waitFor(
      () => {
        const node = booted.threads
          .projection()
          .threads()
          .find((t) => t.doc.title === "Node A");
        expect(node?.doc.extensions).toContain("global:supported");
      },
      { timeout: 10_000 },
    );
  });
});

describe("feature roots in the live server (FR-M1, FR-M2)", { timeout: 30_000 }, () => {
  const FEATURE = "canopy/feat-login";

  /** A root of the project whose doc names `FEATURE`, and a build branch of it. */
  async function featureNode(booted: Booted, project: { id: string; repo: TestRepo }) {
    const rootId = await createRoot(booted, project);
    const projection = booted.threads.projection();
    await harnessThreadWriter(booted.server.harness, projection)(rootId, (row) => {
      row.featureBranch = FEATURE;
    });
    return { rootId, nodeId: await addBuildBranch(booted, rootId, "Node") };
  }

  async function addBuildBranch(booted: Booted, rootId: string, title: string): Promise<string> {
    await booted.server.harness.commit(async (tx) => {
      await tx.appendEntry(thread(booted, rootId).conversationId, {
        kind: "canopy.test.message",
        model: [{ role: "user", content: "plan", timestamp: 1 }],
      });
    }, ctx);
    const res = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
      requestId: nextRequestId(),
      title,
      brief: "Build it.",
      mode: "build",
    });
    expect(res.status).toBe(201);
    return CreatedThreadResponseSchema.parse(res.json).threadId;
  }

  async function build(booted: Booted, threadId: string, file: string, content: string) {
    // The agent commits its own work; the build records the branch head (FR-25).
    const commit = `git add ${file} && git -c user.name=Agent -c user.email=agent@example.com commit --no-gpg-sign -q -m 'Add ${file}'`;
    provider.enqueue(
      callTools(toolCall("write", { path: file, content })),
      callTools(toolCall("bash", { command: commit })),
      answer("done"),
    );
    const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
      requestId: nextRequestId(),
      text: `write ${file}`,
      mode: "build",
    });
    expect(res.status).toBe(202);
    // The build result commit lands after the run ends (FR-25).
    await vi.waitFor(() => expect(thread(booted, threadId).doc.build?.headSha).toBeDefined(), {
      timeout: 10_000,
    });
    return thread(booted, threadId).doc.build!;
  }

  async function complete(booted: Booted, threadId: string): Promise<void> {
    const projection = booted.threads.projection();
    await harnessThreadWriter(booted.server.harness, projection)(threadId, (row) => {
      row.lifecycle = "completed";
    });
  }

  it("starts a node's worktree from the feature branch, cut from base when missing", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const mainSha = project.repo.git("rev-parse", "main");
    const { nodeId } = await featureNode(booted, project);
    const built = await build(booted, nodeId, "a.txt", "a\n");
    expect(project.repo.git("rev-parse", FEATURE)).toBe(mainSha);
    expect(built.startSha).toBe(mainSha);

    // An existing feature branch ahead of main: the next node starts at its tip.
    project.repo.git("branch", "-f", FEATURE, built.branch);
    const tip = project.repo.git("rev-parse", FEATURE);
    expect(tip).not.toBe(mainSha);
    const { rootId } = { rootId: thread(booted, nodeId).doc.rootId };
    const second = await addBuildBranch(booted, rootId, "Second");
    expect((await build(booted, second, "b.txt", "b\n")).startSha).toBe(tip);
  });

  it("integrates a Done node into the feature branch and serves merge-feature", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const { rootId, nodeId } = await featureNode(booted, project);
    await build(booted, nodeId, "a.txt", "a\n");
    await complete(booted, nodeId);
    await vi.waitFor(
      async () => {
        await booted.featureMerge.idle();
        expect(project.repo.git("show", `${FEATURE}:a.txt`).trim()).toBe("a");
      },
      { timeout: 10_000 },
    );

    const merged = await callApi(booted, "POST", `/roots/${rootId}/merge-feature`, {
      requestId: nextRequestId(),
    });
    expect(merged.status).not.toBe(404);
    expect(merged.status).toBeLessThan(500);
  });

  // The conflict is recorded and the runtime carries `merge_conflict`, but `done` outranks
  // `needs_you` in THREAD_STATUS_PRECEDENCE, so the visible status stays Done (reported to
  // lf-feature-merge's owner). This test pins the recorded conflict.
  it("records an integration conflict and leaves the feature branch at the first node", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const { rootId, nodeId } = await featureNode(booted, project);
    const second = await addBuildBranch(booted, rootId, "Second");
    await build(booted, nodeId, "shared.txt", "one\n");
    await build(booted, second, "shared.txt", "two\n");
    await complete(booted, nodeId);
    await vi.waitFor(
      async () => {
        await booted.featureMerge.idle();
        expect(project.repo.git("show", `${FEATURE}:shared.txt`).trim()).toBe("one");
      },
      { timeout: 10_000 },
    );
    await complete(booted, second);
    await vi.waitFor(
      async () => {
        await booted.featureMerge.idle();
        expect(booted.featureMerge.integrationConflict(second)?.files).toEqual(["shared.txt"]);
      },
      { timeout: 10_000 },
    );
    expect(project.repo.git("show", `${FEATURE}:shared.txt`).trim()).toBe("one");
  });
});
