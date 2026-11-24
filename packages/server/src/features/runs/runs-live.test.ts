/**
 * M1.6 live smoke: one real discuss turn on Anthropic through the full server (auth, models,
 * threads, runs) with the user's pi credentials. Skipped unless `PI_CANOPY_LIVE=1`, so `pnpm test`
 * stays offline. Prints usage numbers only; never prints credentials.
 *
 * Budget: one short turn. The test fails if the turn read more than `PROMPT_TOKEN_CAP` prompt
 * tokens or wrote more than `OUTPUT_TOKEN_CAP`.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { ModelRef } from "@earendil-works/pi-durable";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { createServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { pair } from "@/app/testing";
import { defaultModelsPaths } from "@/features/models/paths";
import { createThreadsFeature } from "@/features/threads/feature";
import { createRunsFeature, NO_RUN_PARTICIPANTS } from "./feature";
import { callApi } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const LIVE = process.env["PI_CANOPY_LIVE"] === "1";
const ctx = BACKGROUND_CONTEXT;
const ANTHROPIC = { provider: "anthropic", modelId: "claude-opus-5-5" } satisfies ModelRef;
const PROMPT_TOKEN_CAP = 40_000;
const OUTPUT_TOKEN_CAP = 2_000;

let dir: string;
let repo: TempRepo;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-runs-live-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "The project codename is canopy.\n");
  repo.commit("initial");
});

afterAll(async () => {
  await removeDir(dir);
});

describe.skipIf(!LIVE)("M1.6 live discuss turn", () => {
  it("answers one real Anthropic turn through POST /threads/:id/messages", async () => {
    const threads = createThreadsFeature();
    const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
    const server = await createServer({
      paths,
      modelsPaths: defaultModelsPaths(),
      network: networkConfigFor({ port: 7420 }),
      features: [
        modelsFeature,
        threads,
        createRunsFeature({ threads, cavemanMode: "off", participants: NO_RUN_PARTICIPANTS }),
      ],
      log: pino({ level: "silent" }),
      providers: () => [anthropicProvider()],
    });
    try {
      const { token } = await pair(server);
      const booted = { server, token };
      const created = await callApi(booted, "POST", "/roots", {
        requestId: "live-root",
        title: "Live smoke",
        repoPath: repo.path,
      });
      expect(created.status).toBe(201);
      const threadId = CreateRootResponseSchema.parse(created.json).root.id;
      const thread = threads.projection().thread(threadId);
      const conversation = await server.harness.conversation(thread!.conversationId, ctx);
      await conversation!.configure({ model: ANTHROPIC }, ctx);

      const sent = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
        requestId: "live-1",
        text: "Without calling any tool, reply with exactly one word: the word canopy.",
      });
      expect(sent.status).toBe(202);
      await conversation!.waitForIdle(ctx);

      const list = (await conversation!.entries({ order: "ascending" }, 100, undefined, ctx)).items;
      const assistants = list.flatMap((entry): AssistantMessage[] => {
        const message = entry.model?.[0];
        return message?.role === "assistant" ? [message] : [];
      });
      const last = assistants.at(-1);
      expect(last?.stopReason).toBe("stop");
      const text = (last?.content ?? [])
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      const usage = assistants.reduce(
        (sum, message) => ({
          input: sum.input + message.usage.input,
          cacheRead: sum.cacheRead + message.usage.cacheRead,
          cacheWrite: sum.cacheWrite + message.usage.cacheWrite,
          output: sum.output + message.usage.output,
        }),
        { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      );
      process.stdout.write(
        `[runs-live] ${JSON.stringify({ model: ANTHROPIC, requests: assistants.length, text, usage })}\n`,
      );
      expect(text.toLowerCase()).toContain("canopy");
      expect(usage.input + usage.cacheRead + usage.cacheWrite).toBeLessThan(PROMPT_TOKEN_CAP);
      expect(usage.output).toBeLessThan(OUTPUT_TOKEN_CAP);
      expect(threads.projection().status(threadId)).toEqual({ kind: "idle" });
    } finally {
      await server.close();
    }
  }, 120_000);
});
