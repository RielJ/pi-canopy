import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Conversation, createRegistry, type Harness } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { fakeProjection, fakeThread } from "@/features/threads/views/testing";
import { createPiHeadMail } from "./pi-head-mail";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let harness: Harness;
let driver: Conversation;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-head-mail-"));
  const provider = createScriptedProvider();
  const opened = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry: createRegistry() },
    context: ctx,
  });
  harness = opened.harness;
  harness.resume();
  driver = await harness.root(ctx, { agent: { model: provider.model } });
});

afterEach(async () => {
  await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

function mailer(threads = [fakeThread(String(driver.id))]) {
  return createPiHeadMail({
    harness,
    projection: fakeProjection(threads),
    running: () => false,
    now: () => 7,
    context: ctx,
  });
}

const mail = {
  from: { id: "pt_search", title: "Search" },
  text: "Feature ready.",
  requestId: "pi-head-mail:a",
};

describe("createPiHeadMail", () => {
  it("writes the HEAD's message into an idle driver without starting a turn", async () => {
    const send = mailer();

    expect(await send({ ...mail, driverId: String(driver.id) })).toBe("delivered");
    // A replay writes nothing new.
    expect(await send({ ...mail, driverId: String(driver.id) })).toBe("delivered");

    const messages = (await driver.context(ctx)).messages;
    expect(messages).toEqual([
      expect.objectContaining({
        role: "user",
        content:
          '[Message from "Search" (pt_search), HEAD of a tree you launched]\n\nFeature ready.',
      }),
    ]);
  });

  it("reports a deleted or unknown driver as gone", async () => {
    const deleted = fakeThread(String(driver.id), { deletedAt: 3 });

    expect(await mailer([deleted])({ ...mail, driverId: String(driver.id) })).toBe("gone");
    expect(await mailer()({ ...mail, driverId: "999" })).toBe("gone");
  });
});
