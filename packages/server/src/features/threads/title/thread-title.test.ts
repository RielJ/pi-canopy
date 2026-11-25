/**
 * Model-written titles (slice composer-unify-C). Real server and Harness on temp SQLite with a
 * stubbed title generator, plus the production generator against the scripted faux provider.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { answer, createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { createThreadsFeature, type ThreadsFeature } from "../feature";
import { createTestRepo, type TestRepo } from "../testing";
import {
  cleanTitle,
  createModelTitleGenerator,
  type GenerateTitle,
  MODEL_TITLE_MAX,
  TITLE_SYSTEM_PROMPT,
  TITLE_TEXT_MAX,
} from "./model-title";

type Deferred = {
  readonly promise: Promise<string>;
  resolve(reply: string): void;
  reject(error: Error): void;
};

function deferred(): Deferred {
  let resolve: (reply: string) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const MODEL = { provider: "faux", id: "faux-1" };
const MESSAGE = "please refactor the session store so that it\nuses sqlite";
const PLACEHOLDER = "please refactor the session store so that it";

let dir: string;
let repo: TestRepo;
let server: CanopyServer | undefined;
let threads: ThreadsFeature;
let token: string;
/** One deferred reply per title request, in request order. */
let replies: Deferred[];
let calls: Parameters<GenerateTitle>[0][];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-title-")));
  repo = await createTestRepo(join(dir, "repo"));
  replies = [];
  calls = [];
  const generate: GenerateTitle = (input) => {
    calls.push(input);
    const reply = deferred();
    replies.push(reply);
    return reply.promise;
  };
  threads = createThreadsFeature({ titleGenerator: () => generate });
  server = await bootTestServer({ dir, features: [modelsFeature, threads] });
  ({ token } = await pair(server));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown) {
  if (server === undefined) throw new Error("not booted");
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as unknown };
}

/** `POST /roots` without a title; resolves while the title request is still pending. */
async function createUntitledRoot(requestId = "r1", status = 201): Promise<string> {
  const res = await call("POST", "/roots", {
    requestId,
    repoPath: repo.path,
    message: MESSAGE,
    settings: { model: MODEL },
  });
  expect(res.status).toBe(status);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

const titleOf = (threadId: string) => threads.projection().thread(threadId)?.doc.title;

/** Settles the title request and waits for the namer to finish. */
async function settle(threadId: string, outcome: { reply: string } | { error: Error }) {
  const pending = replies.at(-1);
  if (pending === undefined) throw new Error("no title request");
  if ("reply" in outcome) pending.resolve(outcome.reply);
  else pending.reject(outcome.error);
  // The namer's continuation was registered first, so it has queued its rename on the update queue
  // by the time this await returns. A no-op PATCH on the same queue then waits for that rename.
  await pending.promise.catch(() => undefined);
  const flushed = await call("PATCH", `/threads/${threadId}`, {
    requestId: `flush-${threadId}`,
    archived: false,
  });
  expect(flushed.status).toBe(200);
}

describe("model-written titles on POST /roots", () => {
  it("answers before the title call resolves, then renames to the cleaned reply", async () => {
    const rootId = await createUntitledRoot();
    // The response came back while the stubbed model call is still pending.
    expect(replies).toHaveLength(1);
    expect(calls).toEqual([{ model: MODEL, text: MESSAGE }]);
    expect(titleOf(rootId)).toBe(PLACEHOLDER);

    await settle(rootId, { reply: '  "Refactor the session store."  \n' });
    expect(titleOf(rootId)).toBe("Refactor the session store");
  });

  it("keeps a rename the user made before the reply landed", async () => {
    const rootId = await createUntitledRoot();
    const renamed = await call("PATCH", `/threads/${rootId}`, {
      requestId: "rename",
      title: "My own name",
    });
    expect(renamed.status).toBe(200);
    await settle(rootId, { reply: "Refactor the session store" });
    expect(titleOf(rootId)).toBe("My own name");
  });

  it("keeps the placeholder when the model fails or replies with nothing", async () => {
    const failed = await createUntitledRoot("r-fail");
    await settle(failed, { error: new Error("provider down") });
    expect(titleOf(failed)).toBe(PLACEHOLDER);

    const empty = await createUntitledRoot("r-empty");
    await settle(empty, { reply: ' \n "" ' });
    expect(titleOf(empty)).toBe(PLACEHOLDER);
  });

  it("asks nothing for a root created with a title, or for a retried request", async () => {
    const res = await call("POST", "/roots", {
      requestId: "titled",
      title: "Given",
      repoPath: repo.path,
      message: MESSAGE,
      settings: { model: MODEL },
    });
    expect(res.status).toBe(201);
    expect(calls).toEqual([]);

    const first = await createUntitledRoot("again");
    // A replay answers 200 with the same root and asks for no second title.
    expect(await createUntitledRoot("again", 200)).toBe(first);
    expect(calls).toHaveLength(1);
  });
});

describe("cleanTitle", () => {
  it("trims, strips quotes and a trailing period, and caps the length", () => {
    expect(cleanTitle("“Fix the login flow.”")).toBe("Fix the login flow");
    expect(cleanTitle("\n\n  'Plan the move'  \nextra line")).toBe("Plan the move");
    expect(cleanTitle("Ordne die Dateien...")).toBe("Ordne die Dateien");
    expect(cleanTitle("   ")).toBeUndefined();
    expect(cleanTitle('""')).toBeUndefined();
    expect(Array.from(cleanTitle("é".repeat(200)) ?? "")).toHaveLength(MODEL_TITLE_MAX);
  });
});

describe("createModelTitleGenerator", () => {
  it("sends the prompt and the message cut to the limit, and returns the reply text", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(answer("Session store refactor"));
    const generate = createModelTitleGenerator(provider.models);
    const long = "x".repeat(TITLE_TEXT_MAX + 500);
    await expect(generate({ model: MODEL, text: long })).resolves.toBe("Session store refactor");
    const [request] = provider.requests;
    const texts = JSON.stringify(request?.messages);
    expect(texts).toContain(TITLE_SYSTEM_PROMPT);
    expect(texts).toContain("x".repeat(TITLE_TEXT_MAX));
    expect(texts).not.toContain("x".repeat(TITLE_TEXT_MAX + 1));
  });

  it("rejects on a model error and on an unknown model", async () => {
    const provider = createScriptedProvider();
    const generate = createModelTitleGenerator(provider.models);
    // Nothing queued: the scripted provider answers with an error.
    await expect(generate({ model: MODEL, text: "hi" })).rejects.toThrow(/./);
    await expect(generate({ model: { provider: "faux", id: "nope" }, text: "hi" })).rejects.toThrow(
      "no model faux/nope",
    );
  });
});
