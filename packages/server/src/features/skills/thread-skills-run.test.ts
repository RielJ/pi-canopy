/**
 * Picked skills reaching a thread (loop factory FR-S4, FR-S5, AC-S1) on a real server and Harness
 * with the scripted faux provider: the `thread_skills` section, the run-first prefix, and the
 * `skill_missing` notice (FR-S7).
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { ThreadSkills } from "@pi-canopy/shared/threads/thread-doc";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { createRunsFeature } from "@/features/runs/feature";
import { createMessageService, type MessageService } from "@/features/runs/messages";
import { callApi } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { createSkillsFeature, type SkillsFeature } from "./feature";
import { prefixUserInput, skillMissingText } from "./send-skills";
import { writeSkill } from "./testing/skill-files";
import { THREAD_SKILLS_SECTION_KEY } from "./thread-skills";

const TIMEOUT = { timeout: 30_000 };

let dir: string;
let home: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-thread-skills-");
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
  skills: SkillsFeature;
  token: string;
  /** A message service wired with the skills feature's `skillsAtSend`. */
  messages: MessageService;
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
    switches: () => ({ skills: { "switched-off": false } }),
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
  const messages = createMessageService({
    harness: server.harness,
    projection: threads.projection(),
    models: server.models,
    log: pino({ level: "silent" }),
    context: BACKGROUND_CONTEXT,
    threadDefaults: () => ({}),
    settings: (threadId) => threads.settings(threadId),
    skillsAtSend: skills.skillsAtSend,
  });
  return { server, threads, skills, token, messages };
}

/** A root with no first message, its doc given `skills`. */
async function rootWithSkills(booted: Booted, picked: ThreadSkills): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: "root",
    title: "Root",
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  const thread = booted.threads.projection().thread(rootId);
  if (thread === undefined) throw new Error(`no thread ${rootId}`);
  await booted.server.harness.commit(async (tx) => {
    const row = await tx.doc(ThreadDocs, rootId, thread.doc);
    row.skills = { picked: [...picked.picked], runFirst: [...picked.runFirst] };
  }, BACKGROUND_CONTEXT);
  await vi.waitFor(() =>
    expect(booted.threads.projection().thread(rootId)?.doc.skills).toBeDefined(),
  );
  return rootId;
}

/** The section text in effect for a request: the newest patch that names it. */
function sectionOf(messages: readonly Message[], key: string): string | undefined {
  return messages
    .flatMap((m) => (m.role === "system" && m.sections !== undefined ? [m.sections] : []))
    .flatMap((patch) => patch[key] ?? [])
    .at(-1);
}

function userTexts(messages: readonly Message[]): string[] {
  return messages.flatMap((m) => {
    if (m.role !== "user") return [];
    if (typeof m.content === "string") return [m.content];
    return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

describe("prefixUserInput", () => {
  it("prefixes a string, the first text part, or adds a text part", () => {
    expect(prefixUserInput("P", "hello")).toBe("P\n\nhello");
    const image = { type: "image" as const, data: "x", mimeType: "image/png" };
    expect(prefixUserInput("P", [image, { type: "text", text: "hi" }])).toEqual([
      image,
      { type: "text", text: "P\n\nhi" },
    ]);
    expect(prefixUserInput("P", [image])).toEqual([{ type: "text", text: "P" }, image]);
  });
});

describe("picked skills in a thread (FR-S4, FR-S5)", () => {
  it(
    "inlines picks, lists one over budget as REQUIRED, and prefixes only the first turn",
    TIMEOUT,
    async () => {
      const globalDir = join(home, ".pi", "agent", "skills");
      const inlinePath = await writeSkill({
        dir: globalDir,
        folder: "inline-me",
        description: "Inlined",
        body: "INLINE BODY\n",
      });
      const runPath = await writeSkill({
        dir: globalDir,
        folder: "run-me",
        description: "Run first",
        body: "RUN FIRST BODY\n",
      });
      const bigPath = await writeSkill({
        dir: globalDir,
        folder: "big",
        description: "Too big to inline",
        body: `${"x".repeat(25 * 1024)}\n`,
      });
      const offPath = await writeSkill({
        dir: globalDir,
        folder: "switched-off",
        description: "Picked, then switched off",
        body: "OFF BODY\n",
      });
      const booted = await boot();
      const rootId = await rootWithSkills(booted, {
        picked: ["inline-me", "switched-off", "run-me", "big"],
        runFirst: ["run-me"],
      });

      provider.enqueue(answer("one"));
      const first = { requestId: "m1", text: "Do the task" };
      expect(await booted.messages.send(rootId, first)).toEqual({ kind: "accepted" });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(1));

      const request = provider.requests[0]?.messages ?? [];
      const section = sectionOf(request, THREAD_SKILLS_SECTION_KEY) ?? "";
      expect(section).toContain(`<skill name="inline-me" location="${inlinePath}">`);
      expect(section).toContain("INLINE BODY");
      // F18: a pick switched off in settings no longer loads.
      expect(section).not.toContain(`<skill name="switched-off" location="${offPath}">`);
      expect(section).not.toContain("OFF BODY");
      expect(section).toContain(`REQUIRED: read ${bigPath} before you start`);
      expect(section).not.toContain("RUN FIRST BODY");
      const [turnOne] = userTexts(request);
      expect(turnOne).toMatch(
        new RegExp(`^<skill name="run-me" location="${runPath.replaceAll(".", "\\.")}">`),
      );
      expect(turnOne).toContain("RUN FIRST BODY");
      expect(turnOne?.endsWith("</skill>\n\nDo the task")).toBe(true);

      const thread = booted.threads.projection().thread(rootId);
      if (thread === undefined) throw new Error(`no thread ${rootId}`);
      const conversation = await booted.server.harness.conversation(
        thread.conversationId,
        BACKGROUND_CONTEXT,
      );
      await conversation?.waitForIdle(BACKGROUND_CONTEXT);

      // A retried first send adds nothing; the second turn has no prefix.
      expect(await booted.messages.send(rootId, first)).toEqual({ kind: "accepted" });
      provider.enqueue(answer("two"));
      expect(await booted.messages.send(rootId, { requestId: "m2", text: "Next" })).toEqual({
        kind: "accepted",
      });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
      const texts = userTexts(provider.requests[1]?.messages ?? []);
      expect(texts).toHaveLength(2);
      expect(texts[0]).toBe(turnOne);
      expect(texts[1]).toBe("Next");
    },
  );

  it(
    "writes one skill_missing notice for picks gone from disk and runs without them (FR-S7)",
    TIMEOUT,
    async () => {
      const globalDir = join(home, ".pi", "agent", "skills");
      await writeSkill({
        dir: globalDir,
        folder: "present",
        description: "Here",
        body: "PRESENT BODY\n",
      });
      const booted = await boot();
      const rootId = await rootWithSkills(booted, {
        picked: ["present", "gone", "gone-first"],
        runFirst: ["gone-first"],
      });
      const thread = booted.threads.projection().thread(rootId);
      if (thread === undefined) throw new Error(`no thread ${rootId}`);
      const conversation = await booted.server.harness.conversation(
        thread.conversationId,
        BACKGROUND_CONTEXT,
      );
      if (conversation === undefined) throw new Error("no conversation");

      provider.enqueue(answer("one"));
      expect(await booted.messages.send(rootId, { requestId: "m1", text: "Go" })).toEqual({
        kind: "accepted",
      });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
      await conversation.waitForIdle(BACKGROUND_CONTEXT);
      const request = provider.requests[0]?.messages ?? [];
      expect(sectionOf(request, THREAD_SKILLS_SECTION_KEY)).toContain("PRESENT BODY");
      expect(sectionOf(request, THREAD_SKILLS_SECTION_KEY)).not.toContain("gone");
      // The missing run-first skill adds no prefix.
      expect(userTexts(request)).toEqual(["Go"]);

      provider.enqueue(answer("two"));
      await booted.messages.send(rootId, { requestId: "m2", text: "Again" });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
      await conversation.waitForIdle(BACKGROUND_CONTEXT);

      const page = await conversation.entries(
        { order: "ascending" },
        200,
        undefined,
        BACKGROUND_CONTEXT,
      );
      const notices = page.items.filter((entry) => entry.kind === "canopy.notice");
      expect(notices.map((entry) => entry.data)).toEqual([
        {
          cause: "skill_missing",
          text: skillMissingText(["gone", "gone-first"]),
          skills: ["gone", "gone-first"],
        },
      ]);
      // The notice is display only: the model never sees it.
      for (const req of provider.requests) {
        expect(JSON.stringify(req.messages)).not.toContain("missing from disk");
      }
    },
  );

  it(
    "skips a pick switched off in settings and notices it once, apart from missing ones (F18)",
    TIMEOUT,
    async () => {
      const globalDir = join(home, ".pi", "agent", "skills");
      await writeSkill({ dir: globalDir, folder: "on", description: "On", body: "ON BODY\n" });
      await writeSkill({
        dir: globalDir,
        folder: "switched-off",
        description: "Off",
        body: "OFF BODY\n",
      });
      const booted = await boot();
      const rootId = await rootWithSkills(booted, {
        picked: ["on", "switched-off", "gone"],
        runFirst: ["switched-off"],
      });
      const thread = booted.threads.projection().thread(rootId);
      if (thread === undefined) throw new Error(`no thread ${rootId}`);
      const conversation = await booted.server.harness.conversation(
        thread.conversationId,
        BACKGROUND_CONTEXT,
      );
      if (conversation === undefined) throw new Error("no conversation");

      for (const [index, text] of ["Go", "Again"].entries()) {
        provider.enqueue(answer(`reply ${index}`));
        await booted.messages.send(rootId, { requestId: `m${index}`, text });
        await vi.waitFor(() => expect(provider.requests).toHaveLength(index + 1));
        await conversation.waitForIdle(BACKGROUND_CONTEXT);
      }

      const request = provider.requests[0]?.messages ?? [];
      expect(sectionOf(request, THREAD_SKILLS_SECTION_KEY)).toContain("ON BODY");
      expect(JSON.stringify(request)).not.toContain("OFF BODY");
      expect(userTexts(request)).toEqual(["Go"]);

      const page = await conversation.entries(
        { order: "ascending" },
        200,
        undefined,
        BACKGROUND_CONTEXT,
      );
      const notices = page.items.filter((entry) => entry.kind === "canopy.notice");
      // One notice, on the first send only; each kind keeps its own sentence.
      expect(notices.map((entry) => entry.data)).toEqual([
        {
          cause: "skill_missing",
          text: `${skillMissingText(["gone"])} Skill switched-off is switched off in project settings; this thread runs without it.`,
          skills: ["gone", "switched-off"],
        },
      ]);
    },
  );

  it(
    "notices /skill: names that won't load in a thread with no picks, and inlines the rest (F26)",
    TIMEOUT,
    async () => {
      const globalDir = join(home, ".pi", "agent", "skills");
      await writeSkill({ dir: globalDir, folder: "tdd", description: "TDD", body: "TDD BODY\n" });
      await writeSkill({
        dir: globalDir,
        folder: "switched-off",
        description: "Off",
        body: "OFF BODY\n",
      });
      const booted = await boot();
      const rootId = await rootWithSkills(booted, { picked: [], runFirst: [] });
      const thread = booted.threads.projection().thread(rootId);
      if (thread === undefined) throw new Error(`no thread ${rootId}`);
      const conversation = await booted.server.harness.conversation(
        thread.conversationId,
        BACKGROUND_CONTEXT,
      );
      if (conversation === undefined) throw new Error("no conversation");

      const text = "/skill:tdd /skill:nope /skill:switched-off Fix it";
      provider.enqueue(answer("done"));
      expect(await booted.messages.send(rootId, { requestId: "m1", text })).toEqual({
        kind: "accepted",
      });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
      await conversation.waitForIdle(BACKGROUND_CONTEXT);

      const sent = JSON.stringify(provider.requests[0]?.messages ?? []);
      expect(sent).toContain("TDD BODY");
      expect(sent).not.toContain("OFF BODY");
      const page = await conversation.entries(
        { order: "ascending" },
        200,
        undefined,
        BACKGROUND_CONTEXT,
      );
      const notices = page.items.filter((entry) => entry.kind === "canopy.notice");
      expect(notices.map((entry) => entry.data)).toEqual([
        {
          cause: "skill_missing",
          text: `${skillMissingText(["nope"])} Skill switched-off is switched off in project settings; this thread runs without it.`,
          skills: ["nope", "switched-off"],
        },
      ]);
    },
  );
});
