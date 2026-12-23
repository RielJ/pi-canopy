import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeHarness, FAKE_MODELS } from "@/features/harness/fake/fake-harness";
import {
  callTool,
  createNodeFixture,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { findModel } from "../child-settings";

const [first, second] = FAKE_MODELS;
if (first === undefined || second === undefined) throw new Error("the fake needs two models");

const SCOUT = {
  name: "scout",
  description: "Finds things",
  instructions: "You scout.",
  model: second.id,
  skills: ["tdd"],
};

let fx: NodeFixture;
afterEach(() => fx.close());

const open = async (off: { agentProfiles?: string } = {}) => {
  fx = await createNodeFixture(new FakeHarness({ agentProfiles: [SCOUT], off }), {
    skillsAt: async () => [
      { name: "tdd", path: "/skills/tdd/SKILL.md" },
      { name: "design", path: "/skills/design/SKILL.md" },
    ],
  });
};

const propose = (child: Record<string, string | string[]>, callId = "p1") =>
  callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId,
    input: { children: [{ title: "A", brief: "Do A.", mode: "discuss", ...child }] },
  });

/** What the child's session started with. */
async function startOfA() {
  const child = fx.records.listThreads({ treeId: fx.headId }).find(({ title }) => title === "A");
  if (child === undefined) throw new Error("no child");
  const session = await fx.nodes.sessions.ensureSession(child.id);
  if (!session.ok) throw new Error(session.error.message);
  return fx.started.mock.calls.at(-1)?.[0];
}

describe("what a proposed child runs with", () => {
  it("starts with its profile's instructions, model and skills", async () => {
    await open();
    expect(await propose({ profile: "scout" })).toMatchObject({ kind: "ok" });
    const start = await startOfA();
    expect(start?.model).toEqual({ provider: second.provider, id: second.id });
    expect(start?.systemPrompt).toContain("You scout.");
    expect(start?.systemPrompt).toContain("- tdd: /skills/tdd/SKILL.md");
  });

  it("takes the call's own model and skills over the profile's", async () => {
    await open();
    await propose({ profile: "scout", model: first.id, skills: ["design"] });
    const start = await startOfA();
    expect(start?.model).toEqual({ provider: first.provider, id: first.id });
    expect(start?.systemPrompt).toContain("- design:");
    expect(start?.systemPrompt).not.toContain("- tdd:");
  });

  it("refuses an unknown profile, model or skill with the valid names, and adds nothing", async () => {
    await open();
    const refusals = [
      await propose({ profile: "nobody" }, "p1"),
      await propose({ model: "gpt-0" }, "p2"),
      await propose({ skills: ["tdd", "nope"] }, "p3"),
    ];
    expect(refusals).toEqual([
      { kind: "error", text: '"A": no profile "nobody". Valid: scout.' },
      { kind: "error", text: expect.stringContaining(`${second.provider}/${second.id}`) },
      { kind: "error", text: '"A": no skill "nope". Valid: tdd, design.' },
    ]);
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(1);
  });

  it("has no profile field on a harness without agent definitions", async () => {
    await open({ agentProfiles: "Off in this run." });
    expect(await propose({ profile: "scout" })).toMatchObject({
      kind: "error",
      text: expect.stringContaining("profile"),
    });
    expect(await propose({ skills: ["tdd"] }, "p2")).toMatchObject({ kind: "ok" });
  });

  it("runs a repeated call once", async () => {
    await open();
    const both = await Promise.all([propose({ profile: "scout" }), propose({ profile: "scout" })]);
    expect(both[0]).toEqual(both[1]);
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(2);
  });
});

describe("findModel", () => {
  const option = (provider: string, id: string) => ({
    provider,
    id,
    name: id,
    shortName: id,
    thinkingLevels: [],
  });
  const list = {
    models: [
      option("other", "claude-opus-9"),
      option("anthropic", "claude-opus-4-20250514"),
      option("anthropic", "claude-opus-5-6"),
      option("anthropic", "claude-opus-5"),
    ],
    defaultModel: { provider: "anthropic", id: "claude-opus-5" },
  };

  it.each([
    ["opus", "anthropic/claude-opus-5-6"],
    ["claude-opus-5", "anthropic/claude-opus-5"],
    ["other/claude-opus-9", "other/claude-opus-9"],
    ["sonnet", undefined],
  ])("%s", async (text, expected) => {
    await open();
    const found = findModel(list, text);
    expect(found === undefined ? undefined : join(found.provider, found.id)).toBe(expected);
  });
});
