/**
 * `/skill:name` in a user message (F26) on a real server and Harness with the scripted faux
 * provider: the model sees the skill's block, the stored message keeps the short reference, the
 * expansion is byte-stable within a run, and the send reports names that will not load.
 */
import { mkdir, writeFile } from "node:fs/promises";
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
import { createSkillsFeature, type SkillsFeature } from "./feature";
import { NO_SEND_SKILLS } from "./send-skills";
import { writeSkill } from "./testing/skill-files";

const TIMEOUT = { timeout: 30_000 };

let dir: string;
let home: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-skill-refs-");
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
  skills: SkillsFeature;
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
    switches: () => ({ skills: { "switched-off": false } }),
  });
  const threads = createThreadsFeature({ needsYouMode: () => "ask_user" });
  const runs = createRunsFeature({
    threads,
    cavemanMode: "off",
    skillsExtension: skills.extension,
    skillsRunEnded: skills.runEnded,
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
  return { server, threads, runs, skills, token };
}

async function createRoot(booted: Booted): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: "root",
    title: "Root",
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

function userTexts(messages: readonly Message[]): string[] {
  return messages.flatMap((m) => {
    if (m.role !== "user") return [];
    if (typeof m.content === "string") return [m.content];
    return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

const SENT = "/skill:tdd please, and /skill:tdd again; /skill:nope stays text";

describe("/skill:name in a message (F26)", () => {
  it(
    "inlines the skill once for the model, keeps the stored text, and stays byte-stable in a run",
    TIMEOUT,
    async () => {
      const globalDir = join(home, ".pi", "agent", "skills");
      const tddPath = await writeSkill({
        dir: globalDir,
        folder: "tdd",
        description: "Test first",
        body: "TDD BODY\n",
      });
      const booted = await boot();
      const threadId = await createRoot(booted);

      // Run 1: a tool round, so two requests carry the same `/skill:` message. SKILL.md changes
      // after the first request; the run keeps the snapshot it read.
      const v2 = "---\nname: tdd\ndescription: Test first\n---\n\nTDD BODY V2\n";
      provider.enqueue(async () => {
        await writeFile(tddPath, v2);
        return callTools(toolCall("ls", { path: "." }));
      }, answer("done"));
      await booted.runs.send(threadId, { mode: "discuss", requestId: "s1", text: SENT });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(2));

      const [first, second] = provider.requests.map((r) => userTexts(r.messages));
      const seen = first?.[0] ?? "";
      expect(count(seen, "TDD BODY")).toBe(1);
      expect(count(seen, '<skill name="tdd"')).toBe(1);
      expect(seen).toContain(`location="${tddPath}"`);
      expect(seen.endsWith(`\n\n${SENT}`)).toBe(true);
      // Byte-stable within the run: the earlier message expands to the same bytes.
      expect(second?.[0]).toBe(seen);

      // Stored as sent: the transcript keeps the short reference.
      const thread = booted.threads.projection().thread(threadId);
      if (thread === undefined) throw new Error(`no thread ${threadId}`);
      const conversation = await booted.server.harness.conversation(
        thread.conversationId,
        BACKGROUND_CONTEXT,
      );
      if (conversation === undefined) throw new Error("no conversation");
      await conversation.waitForIdle(BACKGROUND_CONTEXT);
      const page = await conversation.entries(
        { order: "ascending" },
        100,
        undefined,
        BACKGROUND_CONTEXT,
      );
      const stored = page.items.flatMap((entry) => {
        const message = entry.model?.[0];
        return message === undefined ? [] : userTexts([message]);
      });
      expect(stored).toEqual([SENT]);

      expect(seen).not.toContain("V2");

      // A later run expands the old message from its own snapshot: SKILL.md changed in between,
      // so that message's bytes change once (one prompt-cache miss from there).
      provider.enqueue(answer("again"));
      await booted.runs.send(threadId, { mode: "discuss", requestId: "s2", text: "next" });
      await vi.waitFor(() => expect(provider.requests).toHaveLength(3));
      const third = userTexts(provider.requests[2]?.messages ?? []);
      expect(third[0]).toContain("TDD BODY V2");
      expect(third[1]).toBe("next");
    },
  );

  it("reports a name that will not load as missing or switched off", TIMEOUT, async () => {
    const globalDir = join(home, ".pi", "agent", "skills");
    await writeSkill({ dir: globalDir, folder: "tdd", description: "Test first" });
    await writeSkill({ dir: globalDir, folder: "switched-off", description: "Off" });
    const booted = await boot();
    const threadId = await createRoot(booted);
    const doc = booted.threads.projection().thread(threadId)?.doc;
    if (doc === undefined) throw new Error(`no thread ${threadId}`);

    const sent = await booted.skills.skillsAtSend({
      threadId,
      thread: doc,
      root: doc,
      text: "/skill:tdd /skill:nope /skill:switched-off /skill:nope",
    });
    expect(sent).toEqual({
      prefix: undefined,
      missing: [
        { name: "nope", reason: "missing" },
        { name: "switched-off", reason: "switched_off" },
      ],
    });
    expect(
      await booted.skills.skillsAtSend({ threadId, thread: doc, root: doc, text: "no refs" }),
    ).toBe(NO_SEND_SKILLS);
  });
});
