/** Nodes record decisions and find those of the rest of their tree. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { MAX_LISTED } from "../decision-tools";

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture();
  calls = 0;
});
afterEach(() => fx.close());

const call = (threadId: string, name: string, input: JsonObject, callId = `c${(calls += 1)}`) =>
  callTool(fx, { threadId, name, input, callId });
const record = (threadId: string, decision: string, more: JsonObject = {}, callId?: string) =>
  call(threadId, "record_decision", { decision, reason: "Shorter.", ...more }, callId);
const list = async (threadId = fx.headId, input: JsonObject = {}) =>
  (await call(threadId, "list_decisions", input)).text;

/** Two children of the head, side by side. */
async function siblings(): Promise<[string, string]> {
  await call(fx.headId, "propose_children", {
    children: ["One", "Two"].map((title) => ({
      title,
      brief: `Do ${title}.`,
      mode: "build",
      independent: true,
    })),
  });
  const ids = ["One", "Two"].map(
    (title) =>
      fx.records.listThreads({ treeId: fx.headId }).find((each) => each.title === title)?.id,
  );
  const [one, two] = ids;
  if (one === undefined || two === undefined) throw new Error("no children");
  // Only the brief: a child whose first turn ended already may have canopy's reminder as well.
  await vi.waitFor(() => {
    expect(messagesTo(fx, one)[0]).toBe("Do One.");
    expect(messagesTo(fx, two)[0]).toBe("Do Two.");
  });
  return [one, two];
}

it("shows a node what its sibling decided, by whom and why", async () => {
  const [one, two] = await siblings();
  expect(await list(two)).toBe("No decisions yet.");
  expect(await record(one, "Dates are\n ISO 8601.")).toEqual({
    kind: "ok",
    text: "Recorded as decision 1.",
  });
  const label = fx.records.getThread(one)?.label;
  const line = `1. Dates are ISO 8601. (${label} "One") Why: Shorter.`;
  expect(await list(two)).toBe(line);
  expect(await list()).toBe(line);

  fx.records.updateThread({ id: one, patch: { lifecycle: "dropped" } });
  expect(await list(two)).toContain(`(${label} "One", dropped)`);
});

it("tells a node once what applies to it, with its brief and then with its next message", async () => {
  const post = async (threadId: string, key: string) => {
    fx.nodes.outbox.post({ key, threadId, text: `text ${key}` });
    await fx.nodes.outbox.flush(fx.headId);
  };
  const decisionsIn = (threadId: string) =>
    messagesTo(fx, threadId)
      .join("\n")
      .match(/^- \d+\. [^(]+/gm);
  const [one, two] = await siblings();
  await record(fx.headId, "Use tabs.");
  await record(one, "Mine alone.");
  await record(one, "Dates are ISO 8601.", { wholeTree: true });
  await post(two, "report:1");
  await vi.waitFor(() =>
    expect(decisionsIn(two)).toEqual(["- 1. Use tabs. ", "- 3. Dates are ISO 8601. "]),
  );

  // One that replaces what it was told reaches it too, though its author is beside it.
  await record(one, "Use spaces.", { replaces: 1 });
  await post(two, "report:2");
  await vi.waitFor(() => expect(decisionsIn(two)?.slice(2)).toEqual(["- 4. Use spaces. "]));
  expect(messagesTo(fx, two).join("\n")).toContain("In place of 1.");

  await call(fx.headId, "propose_children", {
    children: [{ title: "Three", brief: "Do Three.", mode: "build", independent: true }],
  });
  const three = fx.records.listThreads({ treeId: fx.headId }).find((t) => t.title === "Three")?.id;
  if (three === undefined) throw new Error("no child");
  await vi.waitFor(() => expect(messagesTo(fx, three)[0]).toMatch(/Do Three\.$/));
  // Decision 1 would have applied to it, so what took its place does.
  expect(decisionsIn(three)).toEqual(["- 3. Dates are ISO 8601. ", "- 4. Use spaces. "]);

  // The author of a replaced one follows it too, until it hears.
  await record(two, "Dates are numbers.", { replaces: 3 });
  await post(one, "report:3");
  await vi.waitFor(() => expect(decisionsIn(one)?.at(-1)).toBe("- 5. Dates are numbers. "));
});

it("records a call that is sent again once", async () => {
  await record(fx.headId, "Ports start at 7000.", {}, "same");
  await record(fx.headId, "Ports start at 7000.", {}, "same");
  expect((await list()).split("\n")).toHaveLength(1);
});

it("lists a replaced decision no more, and refuses to replace it twice", async () => {
  await record(fx.headId, "Use tabs.");
  expect((await record(fx.headId, "Use spaces.", { replaces: 1 })).text).toBe(
    "Recorded as decision 2, in place of 1.",
  );
  const listed = await list();
  expect(listed).toContain("2. Use spaces.");
  expect(listed).not.toContain("tabs");
  expect(await record(fx.headId, "Use both.", { replaces: 1 })).toEqual({
    kind: "error",
    text: "Decision 1 was already replaced by 2.",
  });
  expect(await record(fx.headId, "Use both.", { replaces: 9 })).toEqual({
    kind: "error",
    text: "This tree has no decision 9.",
  });
  expect(await list()).toBe(listed);
});

it("finds decisions by words, and says how many it left out", async () => {
  for (let at = 1; at <= MAX_LISTED + 2; at += 1) await record(fx.headId, `Rule number ${at}.`);
  const lines = (await list()).split("\n");
  expect(lines[0]).toBe("2 older ones are not shown: use `query`.");
  expect(lines).toHaveLength(MAX_LISTED + 1);
  expect(await list(fx.headId, { query: "RULE 52" })).toMatch(/^52\. Rule number 52\./);
  expect(await list(fx.headId, { query: "colour" })).toBe("No decisions match.");
});

it("does not show or replace another tree's decisions", async () => {
  await record(fx.headId, "Dates are ISO 8601.");
  const repo = fx.records.getTree(fx.headId)?.repo;
  if (repo === undefined) throw new Error("no tree");
  fx.records.createTree({
    tree: { harness: "pi", projectId: null, repo, title: "Other" },
    head: { id: "t-other", title: "Other", mode: "discuss" },
  });
  expect(await list("t-other")).toBe("No decisions yet.");
  expect(await record("t-other", "Dates are numbers.", { replaces: 1 })).toEqual({
    kind: "error",
    text: "This tree has no decision 1.",
  });
});
