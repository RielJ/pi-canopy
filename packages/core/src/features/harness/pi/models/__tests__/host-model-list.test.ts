import type { ModelOption } from "@pi-canopy/shared/settings/models";
import { expect, it } from "vitest";
import { createDeferred } from "@/lib/deferred";
import { HostModelList } from "../host-model-list";

const model = (id: string): ModelOption => ({
  provider: "acme",
  id,
  name: id,
  shortName: id,
  thinkingLevels: [],
});

/** A list over a scripted host: `answers` are taken in order, one per read. */
function listOver(
  answers: Array<Promise<readonly ModelOption[]> | Error>,
  times: { waitMs?: number; refreshMs?: number } = {},
) {
  const state = { inputs: "a", reads: 0 };
  const list = new HostModelList({
    read: async () => {
      const answer = answers[state.reads++];
      if (answer === undefined) throw new Error("no more answers");
      if (answer instanceof Error) throw answer;
      return answer;
    },
    inputs: async () => state.inputs,
    log: { warn: () => {} },
    ...times,
  });
  const ids = async () => (await list.get())?.models.map(({ id }) => id);
  return { state, list, ids };
}

it("asks the host once while nothing changed", async () => {
  const { state, ids } = listOver([Promise.resolve([model("m1")])]);
  expect(await Promise.all([ids(), ids()])).toEqual([["m1"], ["m1"]]);
  expect(await ids()).toEqual(["m1"]);
  expect(state.reads).toBe(1);
});

it("waits for a new list when the inputs changed", async () => {
  const { state, ids } = listOver([Promise.resolve([model("m1")]), Promise.resolve([model("m2")])]);
  await ids();
  state.inputs = "b";
  expect(await ids()).toEqual(["m2"]);
});

it("returns an old list at once and refreshes it behind the call", async () => {
  const second = createDeferred<readonly ModelOption[]>();
  const { ids } = listOver([Promise.resolve([model("m1")]), second.promise], { refreshMs: 0 });
  await ids();
  expect(await ids()).toEqual(["m1"]);
  second.resolve([model("m2")]);
  await expect.poll(ids).toEqual(["m2"]);
});

it("stops waiting for a slow host, and has its answer later", async () => {
  const slow = createDeferred<readonly ModelOption[]>();
  const { state, ids } = listOver([slow.promise], { waitMs: 10 });
  expect(await ids()).toBeUndefined();
  slow.resolve([model("m1")]);
  await expect.poll(ids).toEqual(["m1"]);
  expect(state.reads).toBe(1);
});

it("keeps the last good list when the host fails, marked as not current", async () => {
  const { state, list } = listOver([Promise.resolve([model("m1")]), new Error("host gone")]);
  await list.get();
  state.inputs = "b";
  expect(await list.get()).toEqual({ models: [model("m1")], isCurrent: false });
});
