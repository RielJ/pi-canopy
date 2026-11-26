/**
 * The `skills` section (loop factory FR-S3) on a real server and Harness with the scripted faux
 * provider: enabled skills only, and one snapshot per run.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { createRunsFeature, type RunsFeature } from "@/features/runs/feature";
import { callApi } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { createSkillsFeature } from "./feature";
import { renderSkillsSection, SKILLS_SECTION_KEY } from "./section";
import { writeSkill } from "./testing/skill-files";

let dir: string;
let home: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-skills-section-");
  home = join(dir, "home");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

type Booted = {
  server: CanopyServer;
  threads: ThreadsFeature;
  runs: RunsFeature;
  token: string;
};

async function boot(): Promise<Booted> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.provider.id,
    defaultModel: "faux-1",
  });
  const skills = createSkillsFeature({
    homeDir: home,
    switches: () => ({
      skills: { "turned-off": "off", "turned-on": "auto", local: "auto", late: "auto" },
    }),
  });
  const threads = createThreadsFeature({ needsYouMode: () => "ask_user" });
  const runs = createRunsFeature({
    threads,
    cavemanMode: "off",
    participants: { skills, features: [] },
  });
  server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 7420 }),
    features: [modelsFeature, threads, runs, skills],
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider.provider],
  });
  const { token } = await pair(server);
  return { server, threads, runs, token };
}

async function createRoot(booted: Booted, message?: string): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: `root-${Math.random()}`,
    title: "Root",
    repoPath: repo.path,
    ...(message === undefined ? {} : { message }),
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function waitIdle(booted: Booted, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(
    thread.conversationId,
    BACKGROUND_CONTEXT,
  );
  await conversation?.waitForIdle(BACKGROUND_CONTEXT);
}

/** The `skills` section text in effect for a request: the newest patch that names it. */
function skillsSection(messages: readonly Message[]): string | undefined {
  return messages
    .flatMap((m) => (m.role === "system" && m.sections !== undefined ? [m.sections] : []))
    .flatMap((patch) => patch[SKILLS_SECTION_KEY] ?? [])
    .at(-1);
}

function names(section: string | undefined): string[] {
  return [...(section ?? "").matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1] ?? "");
}

describe("skills section (FR-S3)", () => {
  it("renders pi's format and nothing for no visible skills", () => {
    expect(renderSkillsSection([])).toBeUndefined();
  });

  it("lists auto skills, omits manual and off ones, and stays fixed for the whole run", async () => {
    const globalDir = join(home, ".pi", "agent", "skills");
    const on = await writeSkill({ dir: globalDir, folder: "turned-on", description: "On" });
    await writeSkill({ dir: globalDir, folder: "turned-off", description: "Off" });
    // No mode: manual, so it loads as a pick or a `/skill:` ref but is not listed.
    await writeSkill({ dir: globalDir, folder: "by-hand", description: "Manual" });
    const local = await writeSkill({
      dir: join(repo.path, ".agents", "skills"),
      folder: "local",
      description: "Project skill",
    });
    const booted = await boot();

    // Run 1: a tool round, so two requests. A skill appears on disk between them.
    provider.enqueue(async () => {
      await writeSkill({ dir: globalDir, folder: "late", description: "Added mid-run" });
      return callTools(toolCall("ls", { path: "." }));
    }, answer("done"));
    const res = await callApi(booted, "POST", "/roots", {
      requestId: "r1",
      title: "Root",
      repoPath: repo.path,
      message: "Hello",
    });
    expect(res.status).toBe(201);
    const rootId = CreateRootResponseSchema.parse(res.json).root.id;
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    const thread = booted.threads.projection().thread(rootId);
    if (thread === undefined) throw new Error(`no thread ${rootId}`);
    const conversation = await booted.server.harness.conversation(
      thread.conversationId,
      BACKGROUND_CONTEXT,
    );
    await conversation?.waitForIdle(BACKGROUND_CONTEXT);

    const [first, second] = provider.requests;
    const firstText = skillsSection(first?.messages ?? []);
    expect(names(firstText).toSorted()).toEqual(["local", "turned-on"]);
    expect(firstText).toContain(`<location>${on}</location>`);
    expect(firstText).toContain(`<location>${local}</location>`);
    expect(firstText).toContain("Use the read tool to load a skill's file");
    expect(skillsSection(second?.messages ?? [])).toBe(firstText);

    // Run 2 takes a new snapshot and sees the skill added during run 1.
    provider.enqueue(answer("again"));
    const sent = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
      requestId: "r2",
      text: "Next",
    });
    expect(sent.status).toBeLessThan(300);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3));
    expect(names(skillsSection(provider.requests[2]?.messages ?? [])).toSorted()).toEqual([
      "late",
      "local",
      "turned-on",
    ]);
  });

  it("takes a new snapshot after an aborted run (F15)", async () => {
    const globalDir = join(home, ".pi", "agent", "skills");
    await writeSkill({ dir: globalDir, folder: "turned-on", description: "On" });
    const booted = await boot();
    const threadId = await createRoot(booted);

    // Run 1 is stopped while its request is in flight; Durable runs no `afterRun` for it.
    provider.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return answer("too late");
    });
    await booted.runs.send(threadId, { mode: "discuss", requestId: "a1", text: "go" });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    expect(names(skillsSection(provider.requests[0]?.messages ?? []))).toEqual(["turned-on"]);
    expect(await booted.runs.stop(threadId)).toEqual({ kind: "accepted" });
    await waitIdle(booted, threadId);

    await writeSkill({ dir: globalDir, folder: "late", description: "Added after the abort" });
    provider.enqueue(answer("again"));
    await booted.runs.send(threadId, { mode: "discuss", requestId: "a2", text: "next" });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    expect(names(skillsSection(provider.requests[1]?.messages ?? [])).toSorted()).toEqual([
      "late",
      "turned-on",
    ]);
  });
});
