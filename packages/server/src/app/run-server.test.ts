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
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  PULLED_SUMMARY_ENTRY_KIND,
  PulledSummaryEntryDataSchema,
} from "@pi-canopy/shared/threads/transcript-entries";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { createServer, type CanopyServer } from "@/app/create-server";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { harnessThreadWriter } from "@/features/feature-roots/merge/feature";
import { DriverWakeMarks } from "@/features/improve/driver/driver-wake";
import { HANDOFF } from "@/features/improve/driver/testing/driver-server";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import { isSupervised } from "@/features/restart/feature";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { writeSkill } from "@/features/skills/testing/skill-files";
import { ThreadDocs } from "@/features/threads/thread-docs";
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
  const { features, ...composed } = composeFeatures({ homeDir: home, modelTitles: false });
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
      threads: [
        {
          title: "Node A",
          brief: "Build node A.",
          mode: "build",
          owns: ["node-a"],
          accept: ["pnpm test"],
          ...extra,
        },
      ],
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

describe(
  "driver launch_plan and delete in the live server (AC-I2, AC-I3)",
  { timeout: 30_000 },
  () => {
    it("launches the approved plan into one feature root and refuses deleting a busy driver", async () => {
      const booted = await boot();
      const project = await addProject(booted);
      provider.enqueue(proposal(), answer("Shall I launch?"));
      const driverId = await startDriver(booted, project.id);
      const listed = await callApi(booted, "GET", `/threads/${driverId}/plans`);
      const [plan] = ListPlansResponseSchema.parse(listed.json).plans;
      expect(plan?.state).toBe("pending");

      // Node requests wait here, so the node stays running while the delete is tried.
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let nodeRequests = 0;
      const route = async (request: CapturedRequest) => {
        if (sectionOf(request, "feature_driver") !== undefined) return answer("Launched.");
        nodeRequests += 1;
        await held;
        return answer("done");
      };
      provider.enqueue(
        callTools(toolCall("launch_plan", { planId: plan!.id, brief: HANDOFF })),
        route,
        route,
        route,
      );
      try {
        await sendDiscuss(booted, driverId, "go");
        expect(toolResultTexts(provider.requests.at(-1)!).join("\n")).not.toContain("approved");

        const featureRootId = thread(booted, driverId).doc.featureRootId;
        expect(featureRootId).toBeDefined();
        const roots = booted.threads
          .projection()
          .threads()
          .filter((t) => t.doc.featureBranch !== undefined && t.doc.kind === "head");
        expect(roots.map((t) => t.id)).toEqual([featureRootId]);
        expect(roots[0]?.doc.featureBranch).toMatch(/^canopy\/feat-/);

        await vi.waitFor(() => expect(nodeRequests).toBe(1), { timeout: 10_000 });
        const refused = await callApi(booted, "DELETE", `/threads/${driverId}`, {
          requestId: nextRequestId(),
          confirm: thread(booted, driverId).doc.title,
        });
        expect(refused.status).toBe(409);
        expect(refused.json).toMatchObject({ error: { code: "project_busy" } });
      } finally {
        release();
      }
    });
  },
);

describe("picked skills in the live server (FR-S5)", { timeout: 30_000 }, () => {
  it("puts a run-first skill's block at the start of the thread's first request", async () => {
    await writeSkill({
      dir: join(home, ".pi", "agent", "skills"),
      folder: "run-me",
      description: "Run first",
      body: "RUN FIRST BODY\n",
    });
    const booted = await boot();
    const project = await addProject(booted);
    const rootId = await createRoot(booted, project);
    const row = thread(booted, rootId);
    await booted.server.harness.commit(async (tx) => {
      const doc = await tx.doc(ThreadDocs, rootId, row.doc);
      doc.skills = { picked: ["run-me"], runFirst: ["run-me"] };
    }, ctx);
    await vi.waitFor(() => expect(thread(booted, rootId).doc.skills).toBeDefined());

    provider.enqueue(answer("ok"));
    await sendDiscuss(booted, rootId, "Do the task");
    const first = provider.requests.at(-1)!.messages.find((m) => m.role === "user");
    const text =
      typeof first?.content === "string"
        ? first.content
        : (first?.content ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
    expect(text).toMatch(/^<skill name="run-me" /);
    expect(text).toContain("RUN FIRST BODY");
    expect(text.endsWith("Do the task")).toBe(true);
  });
});

describe("feature roots in the live server (FR-M1, FR-M2)", { timeout: 30_000 }, () => {
  const FEATURE = "canopy/feat-login";

  /** A root of the project whose doc names `FEATURE`, and a build branch of it. */
  async function featureNode(booted: Booted, project: { id: string; repo: TestRepo }) {
    const rootId = await createRoot(booted, project);
    const projection = booted.threads.projection();
    await harnessThreadWriter(booted.server.harness, projection)(rootId, (row) => {
      row.featureOf = "driver";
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

  // The conflict is recorded, and the Done node shows Needs you (FR-M2, criterion 5).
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
        // The wrapped runtime source carries the cause (criterion 5).
        expect(booted.threads.projection().runtime(second).needsYou).toBe("merge_conflict");
        expect(booted.threads.projection().status(second)).toEqual({
          kind: "needs_you",
          cause: "merge_conflict",
        });
      },
      { timeout: 10_000 },
    );
    expect(project.repo.git("show", `${FEATURE}:shared.txt`).trim()).toBe("one");
  });
});

describe("driver auto-wake in the live server (FR-I8, FR-I10, AC-I4)", { timeout: 30_000 }, () => {
  /** The user-message texts of a captured request, as one string. */
  function userText(request: CapturedRequest): string {
    return request.messages
      .flatMap((message) => {
        if (message.role !== "user") return [];
        if (typeof message.content === "string") return [message.content];
        return message.content.flatMap((item) => (item.type === "text" ? [item.text] : []));
      })
      .join("\n");
  }

  /** Driver requests made after `from` whose context holds a node event. */
  function wakeRequests(from: number): CapturedRequest[] {
    return provider.requests.slice(from).filter((r) => userText(r).includes("[Feature node"));
  }

  /** A driver with a feature root of `project`, and a writer for thread rows. */
  async function featureDriver(booted: Booted, project: { id: string; repo: TestRepo }) {
    provider.enqueue(answer("Let us plan."));
    const driverId = await startDriver(booted, project.id);
    const rootId = await createRoot(booted, project);
    const write = harnessThreadWriter(booted.server.harness, booted.threads.projection());
    await write(rootId, (row) => {
      row.featureOf = driverId;
      row.featureBranch = "canopy/feat-wake";
    });
    await write(driverId, (row) => {
      row.featureRootId = rootId;
      row.waves = 1;
    });
    await booted.server.harness.commit(async (tx) => {
      await tx.appendEntry(thread(booted, rootId).conversationId, {
        kind: "canopy.test.message",
        model: [{ role: "user", content: "plan", timestamp: 1 }],
      });
    }, ctx);
    return { driverId, rootId, write };
  }

  async function addNode(booted: Booted, rootId: string, title: string): Promise<string> {
    const res = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
      requestId: nextRequestId(),
      title,
      brief: "Build it.",
      mode: "discuss",
    });
    expect(res.status).toBe(201);
    return CreatedThreadResponseSchema.parse(res.json).threadId;
  }

  /** The node's events posted into the driver's transcript. */
  async function postedFor(booted: Booted, driverId: string, nodeId: string) {
    const page = await booted.server.harness.commit(
      (tx) => tx.scanEntries({ conversationId: thread(booted, driverId).conversationId }, 500),
      ctx,
    );
    return page.items.filter(
      (entry) =>
        entry.kind === PULLED_SUMMARY_ENTRY_KIND &&
        PulledSummaryEntryDataSchema.parse(entry.data).fromThreadId === nodeId,
    );
  }

  async function settle(booted: Booted, driverId: string): Promise<void> {
    await vi.waitFor(
      async () => {
        await booted.driverWake()?.idle();
        expect(provider.pending()).toBe(0);
        expect(booted.threads.projection().runtime(driverId).run).not.toBe("active");
        await booted.driverWake()?.idle();
      },
      { timeout: 10_000 },
    );
    await waitIdle(booted, driverId);
  }

  const done = (summary: string) => (row: ThreadDoc) => {
    row.lifecycle = "completed";
    row.summary = summary;
  };

  it("posts a Done node's summary into its driver and wakes it once", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const { driverId, rootId, write } = await featureDriver(booted, project);
    const nodeId = await addNode(booted, rootId, "Node A");
    const from = provider.requests.length;

    provider.enqueue(answer("Node A is in."));
    await write(nodeId, done("Added the login form."));
    await settle(booted, driverId);

    const woke = wakeRequests(from);
    expect(woke).toHaveLength(1);
    expect(userText(woke[0]!)).toContain("Added the login form.");
    expect(await postedFor(booted, driverId, nodeId)).toHaveLength(1);
    expect(booted.driverWake()?.isDriverAwake(driverId)).toBe(false);
  });

  it("batches events that arrive while the driver runs into one more turn", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const { driverId, rootId, write } = await featureDriver(booted, project);
    const [a, b, c] = [
      await addNode(booted, rootId, "Node A"),
      await addNode(booted, rootId, "Node B"),
      await addNode(booted, rootId, "Node C"),
    ];
    const from = provider.requests.length;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return answer("A is in.");
    }, answer("B and C are in."));
    await write(a, done("A done."));
    await vi.waitFor(() => expect(provider.requests.length).toBe(from + 1), { timeout: 10_000 });
    await write(b, done("B done."));
    await write(c, done("C done."));
    // Both entries are admitted; they wait in the driver's inbox for its next boundary.
    const marks = (id: string) => booted.server.harness.snapshot(DriverWakeMarks, id, ctx);
    await vi
      .waitFor(
        async () => {
          expect((await marks(b))?.posted).toBe("done:-");
          expect((await marks(c))?.posted).toBe("done:-");
        },
        { timeout: 10_000 },
      )
      .finally(release);
    await settle(booted, driverId);

    const woke = wakeRequests(from);
    expect(woke).toHaveLength(2);
    expect(userText(woke[1]!)).toContain("B done.");
    expect(userText(woke[1]!)).toContain("C done.");
    expect(await postedFor(booted, driverId, b)).toHaveLength(1);
    expect(await postedFor(booted, driverId, c)).toHaveLength(1);
  });

  it("stops waking at the wave cap and a user message turns it back on (FR-I10)", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const { driverId, rootId, write } = await featureDriver(booted, project);
    const cap = (await booted.projects.service().settings(project.id))!.driverWaveCap;
    await write(driverId, (row) => {
      row.waves = cap;
    });
    const [a, b] = [
      await addNode(booted, rootId, "Node A"),
      await addNode(booted, rootId, "Node B"),
    ];
    const from = provider.requests.length;

    await write(a, done("A done."));
    await vi.waitFor(
      async () => {
        await booted.driverWake()?.idle();
        expect(await postedFor(booted, driverId, a)).toHaveLength(1);
        expect(thread(booted, driverId).doc.autoWake).toBe(false);
      },
      { timeout: 10_000 },
    );
    await booted.driverWake()?.idle();
    expect(provider.requests.length).toBe(from);

    provider.enqueue(answer("Go on."));
    await sendDiscuss(booted, driverId, "Carry on");
    await vi.waitFor(() => expect(thread(booted, driverId).doc.autoWake).toBe(true), {
      timeout: 10_000,
    });
    expect(thread(booted, driverId).doc.waves).toBe(0);

    const before = provider.requests.length;
    provider.enqueue(answer("B is in."));
    await write(b, done("B done."));
    await settle(booted, driverId);
    expect(wakeRequests(before).map((r) => userText(r).includes("B done."))).toEqual([true]);
  });

  it("does not post an event twice when a restart cuts off its wake", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const { driverId, rootId, write } = await featureDriver(booted, project);
    const nodeId = await addNode(booted, rootId, "Node A");
    // autoWake off: the entry and `pending` are written, the wake turn is not started.
    await write(driverId, (row) => {
      row.autoWake = false;
    });
    await write(nodeId, done("A done."));
    await vi.waitFor(
      async () => {
        await booted.driverWake()?.idle();
        expect(await postedFor(booted, driverId, nodeId)).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
    await write(driverId, (row) => {
      row.autoWake = true;
    });
    await booted.driverWake()?.idle();
    const from = provider.requests.length;
    await booted.server.close();
    open.splice(open.indexOf(booted), 1);

    provider.enqueue(answer("A is in."));
    const second = await boot();
    await second.threads.projection().ready();
    await settle(second, driverId);
    expect(wakeRequests(from)).toHaveLength(1);
    expect(await postedFor(second, driverId, nodeId)).toHaveLength(1);
  });
});

describe(
  "install routes in the live server (install spec FR-1, FR-29)",
  { timeout: 30_000 },
  () => {
    it("answers the restart status, and refuses a restart when not supervised", async () => {
      const booted = await boot();
      const status = await callApi(booted, "GET", "/server/restart");
      expect(status.status).toBe(200);
      expect(status.json).toEqual({ runningThreads: [], supervised: isSupervised() });
      // Under a supervised run (`just server`) a POST would really restart; only the refusal is safe.
      if (isSupervised()) return;
      const restart = await callApi(booted, "POST", "/server/restart", {
        requestId: nextRequestId(),
      });
      expect(restart.status).toBe(409);
    });

    it("validates a skill search before any outbound call", async () => {
      const booted = await boot();
      const res = await callApi(booted, "GET", "/catalog/skills?q=a");
      expect(res.status).toBe(400);
    });
  },
);

describe("install routes need a known project (install spec FR-7)", { timeout: 30_000 }, () => {
  it("answers 404 for a preview into an unknown project", async () => {
    const booted = await boot();
    const res = await callApi(booted, "POST", "/installs/preview", {
      requestId: nextRequestId(),
      kind: "skill",
      source: "owner/repo",
      target: { scope: "project", projectId: "no-such-project" },
    });
    expect(res.status).toBe(404);
  });
});
