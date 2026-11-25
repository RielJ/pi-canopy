/**
 * `POST /threads/:id/outside-reads` on a real server and Harness with the scripted faux provider:
 * Allow stores the grant and continues the run, Deny stores nothing, a replayed Allow is a no-op.
 */
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import {
  CreateRootResponseSchema,
  OUTSIDE_READ_REQUEST_KIND,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "../testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "../tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let home: string;
let extDir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let booted: RunsServer | undefined;
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-outside-route-");
  await mkdir(join(dir, "data"), { recursive: true });
  home = join(dir, "home");
  await mkdir(join(home, "ext"), { recursive: true });
  await writeFile(join(home, "ext", "a.ts"), "export const outside = 1;\n");
  extDir = await realpath(join(home, "ext"));
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  await booted?.server.close();
  booted = undefined;
  await removeDir(dir);
});

function nextRequestId(): string {
  requestCount += 1;
  return `outside-req-${requestCount}`;
}

async function setup(): Promise<{ server: RunsServer; threadId: string }> {
  const server = await bootRunsServer({
    dir,
    provider: provider.provider,
    runs: { outsideReads: { home } },
  });
  booted = server;
  const res = await callApi(server, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Outside root",
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  return { server, threadId: CreateRootResponseSchema.parse(res.json).root.id };
}

async function waitIdle(server: RunsServer, threadId: string): Promise<void> {
  const thread = server.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await server.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

async function toolResults(server: RunsServer, threadId: string): Promise<ToolResultMessage[]> {
  const thread = server.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await server.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  const page = await conversation.entries({ order: "ascending" }, 500, undefined, ctx);
  return page.items.flatMap((entry: EntryRecord) => {
    const message = entry.model?.[0];
    return message?.role === "toolResult" ? [message] : [];
  });
}

function requestUserTexts(messages: readonly Message[]): string[] {
  return messages.flatMap((m) =>
    m.role === "user" && typeof m.content === "string" ? [m.content] : [],
  );
}

function decide(server: RunsServer, threadId: string, body: Record<string, unknown>) {
  return callApi(server, "POST", `/threads/${threadId}/outside-reads`, body);
}

/** Start a run whose first tool call asks to read `~/ext/a.ts`; it ends waiting for the user. */
async function askToRead(server: RunsServer, threadId: string): Promise<void> {
  provider.enqueue(callTools(toolCall("read", { path: "~/ext/a.ts" }, "c-ask")));
  const sent = await callApi(server, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text: "read my extension",
  });
  expect(sent.status).toBe(202);
  await waitIdle(server, threadId);
}

describe("POST /threads/:id/outside-reads", () => {
  it("an ungranted outside read ends the run and shows Needs you", async () => {
    const { server, threadId } = await setup();
    await askToRead(server, threadId);
    const [result] = await toolResults(server, threadId);
    expect(result?.details).toEqual({
      kind: OUTSIDE_READ_REQUEST_KIND,
      path: "~/ext/a.ts",
      dir: extDir,
    });
    expect(provider.requests).toHaveLength(1);
    expect(server.threads.projection().status(threadId)).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
  });

  it("allow stores the grant, sends the message, and the next read succeeds", async () => {
    const { server, threadId } = await setup();
    await askToRead(server, threadId);

    provider.enqueue(callTools(toolCall("read", { path: "~/ext/a.ts" }, "c-read")), answer("ok"));
    const allowed = await decide(server, threadId, {
      requestId: nextRequestId(),
      dir: extDir,
      decision: "allow",
    });
    expect(allowed.status).toBe(202);
    await waitIdle(server, threadId);

    const doc = server.threads.projection().thread(threadId)?.doc;
    expect(doc?.outsideReadGrants?.map((g) => g.dir)).toEqual([extDir]);
    expect(requestUserTexts(provider.requests[1]!.messages)).toContain(
      `Allowed reading ${extDir}.`,
    );
    const results = await toolResults(server, threadId);
    expect(results[1]?.isError).toBe(false);
    expect(results[1]?.content).toEqual([
      { type: "text", text: expect.stringContaining("export const outside = 1;") },
    ]);
    expect(server.threads.projection().status(threadId)).toEqual({ kind: "idle" });
  });

  it("deny stores no grant and sends the denial", async () => {
    const { server, threadId } = await setup();
    await askToRead(server, threadId);

    provider.enqueue(answer("understood"));
    const denied = await decide(server, threadId, {
      requestId: nextRequestId(),
      dir: extDir,
      decision: "deny",
    });
    expect(denied.status).toBe(202);
    await waitIdle(server, threadId);

    expect(server.threads.projection().thread(threadId)?.doc.outsideReadGrants).toBeUndefined();
    expect(requestUserTexts(provider.requests[1]!.messages)).toContain(`Denied reading ${extDir}.`);
  });

  it("a repeated allow keeps one grant and sends the message once", async () => {
    const { server, threadId } = await setup();
    await askToRead(server, threadId);

    provider.enqueue(answer("ok"));
    const body = { requestId: nextRequestId(), dir: extDir, decision: "allow" };
    expect((await decide(server, threadId, body)).status).toBe(202);
    await waitIdle(server, threadId);
    expect((await decide(server, threadId, body)).status).toBe(202);
    await waitIdle(server, threadId);
    // A second Allow of the same folder with a new requestId adds no row either.
    provider.enqueue(answer("ok again"));
    const again = { requestId: nextRequestId(), dir: join(home, "ext"), decision: "allow" };
    expect((await decide(server, threadId, again)).status).toBe(202);
    await waitIdle(server, threadId);

    const doc = server.threads.projection().thread(threadId)?.doc;
    expect(doc?.outsideReadGrants?.map((g) => g.dir)).toEqual([extDir]);
    // The replay sent nothing: one request for the ask, one per distinct requestId.
    expect(provider.requests).toHaveLength(3);
  });

  it("rejects a relative dir and answers 404 for an unknown thread", async () => {
    const { server, threadId } = await setup();
    const relative = await decide(server, threadId, {
      requestId: nextRequestId(),
      dir: "ext",
      decision: "allow",
    });
    expect(relative.status).toBe(400);
    const missing = await decide(server, "999999", {
      requestId: nextRequestId(),
      dir: extDir,
      decision: "allow",
    });
    expect(missing.status).toBe(404);
  });
});
