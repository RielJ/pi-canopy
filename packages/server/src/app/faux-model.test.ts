/**
 * The `just start-faux` model on the real server (same feature list as `main.ts`): Complete must
 * finish a branch, since the faux model is how the verify-pi-canopy journey drives the app.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AcceptanceServer,
  api,
  bootAcceptanceServer,
  createRepo,
  createRoot,
  nextRequestId,
  pairOverHttp,
} from "./acceptance/acceptance-server";
import { createFauxModel, FAUX_SUMMARY_PREFIX } from "./faux-model";

let dir: string;
let booted: AcceptanceServer;
let cookie: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-faux-model-"));
  booted = await bootAcceptanceServer({
    dir,
    provider: createFauxModel({ tokensPerSecond: 100_000 }),
  });
  cookie = await pairOverHttp(booted);
});

afterEach(async () => {
  await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

async function waitIdle(threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(
    thread.conversationId,
    BACKGROUND_CONTEXT,
  );
  await conversation?.waitForIdle(BACKGROUND_CONTEXT);
}

/** A root that answered "start", and one fork of it that answered `message`. */
async function branch(message: string): Promise<string> {
  const repoPath = await createRepo(join(dir, "repo"));
  const rootId = await createRoot({ booted, cookie, repoPath, message: "start" });
  await vi.waitFor(() => expect(booted.threads.projection().thread(rootId)).toBeDefined());
  await waitIdle(rootId);
  const fork = await api(booted, cookie, "POST", `/threads/${rootId}/fork`, {
    requestId: nextRequestId("fork"),
    title: "Option A",
  });
  expect(fork.status).toBe(201);
  const branchId = CreatedThreadResponseSchema.parse(fork.json).threadId;
  const sent = await api(booted, cookie, "POST", `/threads/${branchId}/messages`, {
    requestId: nextRequestId("msg"),
    text: message,
  });
  expect(sent.status).toBe(202);
  await waitIdle(branchId);
  return branchId;
}

describe("faux model (just start-faux)", () => {
  it("answers the completion turn with write_summary, so Complete makes the branch Done", async () => {
    const branchId = await branch("pick option A");
    const res = await api(booted, cookie, "POST", `/threads/${branchId}/complete`, {
      requestId: nextRequestId("complete"),
    });
    expect(res).toEqual({ status: 200, json: { ok: true } });
    await vi.waitFor(
      () =>
        expect(booted.threads.projection().thread(branchId)?.doc).toMatchObject({
          lifecycle: "completed",
          summary: `${FAUX_SUMMARY_PREFIX} Last topic: "pick option A".`,
        }),
      { timeout: 5_000 },
    );
  }, 20_000);
});
