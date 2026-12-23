/** Titles of new trees over HTTP, on a real store and the fake harness's `oneShot`. */
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootTestServer } from "@/app/testing";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import type { OneShotResult } from "@/features/harness/port/one-shot";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createRouteFixture, eventually, type RouteFixture } from "../../__tests__/route-testing";
import { createTreesFeature } from "../../feature";
import { createNameThread } from "../name-thread";
import { cleanTitle, firstLineTitle } from "../thread-title";

let fx: RouteFixture;
afterEach(() => fx?.close());

/** Holds the title call until `answer`. */
function holdOneShot() {
  let resolve: (result: OneShotResult) => void = () => {};
  const reply = new Promise<OneShotResult>((done) => {
    resolve = done;
  });
  const oneShot = vi.spyOn(fx.fake, "oneShot").mockReturnValue(reply);
  return { oneShot, answer: (value: string) => resolve({ ok: true, value }) };
}

async function create(body: Record<string, unknown>): Promise<string> {
  const created = await fx.write("POST", "/roots", { repoPath: fx.repo.path, ...body });
  expect(created.status).toBe(200);
  return CreateTreeResponseSchema.parse(created.json).tree.id;
}

const titles = (id: string) => [fx.thread(id).title, fx.records.getTree(id)?.title];
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("a new tree's title", () => {
  it("is the first line at once, then the model's, on the head and the tree", async () => {
    fx = await createRouteFixture();
    const { oneShot, answer } = holdOneShot();
    const id = await create({ message: "/skill:tdd Fix the login\nIt fails on Safari." });
    expect(titles(id)).toEqual(["Fix the login", "Fix the login"]);
    expect(fx.messages(id)).toHaveLength(1);
    answer('"Login fails on Safari."\n');
    await eventually(() =>
      expect(titles(id)).toEqual(["Login fails on Safari", "Login fails on Safari"]),
    );
    expect(oneShot).toHaveBeenCalledTimes(1);
  });

  it("stays the first line when that was a slash command, which is no message", async () => {
    fx = await createRouteFixture();
    fx.fake.store.commands.add("plan-stop");
    const oneShot = vi.spyOn(fx.fake, "oneShot");
    const id = await create({ message: "/plan-stop all" });
    expect(fx.thread(id).messageCount).toBe(0);
    expect(oneShot).not.toHaveBeenCalled();
  });

  it.each(["My name", "Fix the login"])("keeps %j typed while the call ran", async (title) => {
    fx = await createRouteFixture();
    const { answer } = holdOneShot();
    const id = await create({ message: "Fix the login" });
    expect((await fx.write("PATCH", `/threads/${id}`, { title })).status).toBe(200);
    answer("Model title");
    await settled();
    expect(titles(id)).toEqual([title, title]);
  });

  it("asks nothing for a typed title, and once for a repeated request", async () => {
    fx = await createRouteFixture();
    const oneShot = vi.spyOn(fx.fake, "oneShot");
    await create({ title: "Typed", message: "Fix the login" });
    expect(oneShot).not.toHaveBeenCalled();
    const id = await create({ requestId: "same", message: "Fix the login" });
    expect(await create({ requestId: "same", message: "Fix the login" })).toBe(id);
    expect(oneShot).toHaveBeenCalledTimes(1);
  });

  it("keeps the first line without a small model, and when the call throws", async () => {
    fx = await createRouteFixture({ harness: { smallModel: false } });
    const id = await create({ message: "Fix the login" });
    vi.spyOn(fx.fake, "oneShot").mockRejectedValue(new Error("boom"));
    const other = await create({ message: "Fix the logout" });
    await settled();
    expect(titles(id)).toEqual(["Fix the login", "Fix the login"]);
    expect(titles(other)).toEqual(["Fix the logout", "Fix the logout"]);
  });

  it("logs a call that ran out of time, and keeps the first line", async () => {
    fx = await createRouteFixture();
    vi.spyOn(fx.fake, "oneShot").mockImplementation(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () =>
            resolve({ ok: false, error: { reason: "aborted" } }),
          );
        }),
    );
    const log = pino({ level: "silent" });
    const info = vi.spyOn(log, "info");
    createNameThread({
      records: fx.records,
      registry: createHarnessRegistry([{ harness: fx.fake }]),
      signal: new AbortController().signal,
      log,
      timeoutMs: 10,
    })({ threadId: fx.headId, message: "Fix the login" });
    await eventually(() => expect(info).toHaveBeenCalledTimes(1));
    expect(titles(fx.headId)).toEqual(["Port it", "Port it"]);
  });

  it("does not ask again after a restart that cut the call off", async () => {
    fx = await createRouteFixture();
    holdOneShot();
    const id = await create({ message: "Fix the login" });
    const next = new FakeHarness({ store: fx.fake.store });
    const oneShot = vi.spyOn(next, "oneShot");
    const trees = createTreesFeature({
      registry: createHarnessRegistry([{ harness: next }]),
      harness: "pi",
    });
    const server = await bootTestServer({ dir: fx.dir, features: [trees] });
    await settled();
    expect(oneShot).not.toHaveBeenCalled();
    expect(trees.parts().records.getThread(id)?.title).toBe("Fix the login");
    await server.close();
  });
});

describe("title text", () => {
  it("cuts the first line to 80 characters and keeps a line that is only a skill", () => {
    expect(firstLineTitle(`\n${"a".repeat(90)}\nb`)).toBe("a".repeat(80));
    expect(firstLineTitle("/skill:tdd")).toBe("/skill:tdd");
  });

  it("reads the first line of a reply and drops an empty one", () => {
    expect(cleanTitle("\n“Port the parser.”\nmore")).toBe("Port the parser");
    expect(cleanTitle(' "" ')).toBeUndefined();
  });
});
