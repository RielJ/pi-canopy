import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MoveNodeArgsSchema,
  RemoveNodeArgsSchema,
  UpdateNodeArgsSchema,
  PROPOSE_THREADS_RESULT_TEXT,
  ProposePlanResultSchema,
  ProposeThreadsArgsSchema,
  SplitThreadsArgsSchema,
  SuggestTagsArgsSchema,
  SuggestTagsResultSchema,
  ProposeThreadsResultSchema,
  WriteSummaryArgsSchema,
  WriteSummaryResultSchema,
  type ProposeThreadsArgs,
} from "../agent-tools";
import { RECOMMENDED_PLAN_BRANCHES } from "../plan";

const args = {
  threads: [
    { title: "Schema", brief: "Design the schema.", mode: "discuss" },
    { title: "API", brief: "Build the API.", mode: "build", owns: ["server/api"] },
  ],
} satisfies ProposeThreadsArgs;

describe("ProposeThreadsArgsSchema", () => {
  it("parses proposals", () => {
    expect(ProposeThreadsArgsSchema.parse(args)).toEqual(args);
  });

  it("takes after: planIds this tree waits for (multi-tree Grow FR-W1)", () => {
    expect(ProposeThreadsArgsSchema.parse({ ...args, after: [" p1 "] }).after).toEqual(["p1"]);
    expect(ProposeThreadsArgsSchema.safeParse({ ...args, after: [] }).success).toBe(false);
  });

  it("refuses dependsOnTitles: order comes from nesting (thread-structure FR-P1)", () => {
    const withDeps = {
      threads: [
        { title: "A", brief: "a", mode: "discuss" },
        { title: "B", brief: "b", mode: "discuss", dependsOnTitles: ["A"] },
      ],
    };
    expect(ProposeThreadsArgsSchema.safeParse(withDeps).success).toBe(false);
    expect(SplitThreadsArgsSchema.parse(withDeps)).toEqual(withDeps);
    expect(
      SplitThreadsArgsSchema.safeParse({
        threads: [{ title: "a", brief: "b", mode: "discuss", x: 1 }],
      }).success,
    ).toBe(false);
  });

  it("takes dependsOn on build nodes only, naming nodes of the same call", () => {
    const node = (title: string, extra: object = {}) => ({
      title,
      brief: title,
      mode: "build",
      owns: [title],
      ...extra,
    });
    const fanIn = { threads: [node("a"), node("b"), node("c", { dependsOn: ["b1", "b2"] })] };
    expect(ProposeThreadsArgsSchema.parse(fanIn).threads[2]?.dependsOn).toEqual(["b1", "b2"]);
    const unknown = ProposeThreadsArgsSchema.safeParse({
      threads: [node("a", { dependsOn: ["zz"] })],
    });
    expect(unknown.success ? "" : unknown.error.issues[0]?.message).toBe(
      'dependsOn "zz" is not a node in this call',
    );
    const onDiscuss = ProposeThreadsArgsSchema.safeParse({
      threads: [node("a"), { title: "d", brief: "d", mode: "discuss", dependsOn: ["b1"] }],
    });
    expect(onDiscuss.success).toBe(false);
    // split_threads orders siblings by dependsOnTitles and has no dependsOn.
    expect(
      SplitThreadsArgsSchema.safeParse({ threads: [node("a", { dependsOn: [] })] }).success,
    ).toBe(false);
  });

  it("trims text", () => {
    const parsed = ProposeThreadsArgsSchema.parse({
      threads: [{ title: "  A ", brief: " b ", mode: "discuss" }],
    });
    expect(parsed.threads[0]).toEqual({ title: "A", brief: "b", mode: "discuss" });
  });

  it.each([
    ["no threads", { threads: [] }],
    ["an empty title", { threads: [{ title: " ", brief: "b", mode: "discuss" }] }],
    ["an empty brief", { threads: [{ title: "a", brief: "", mode: "discuss" }] }],
    ["an unknown mode", { threads: [{ title: "a", brief: "b", mode: "plan" }] }],
    ["an unknown field", { threads: [{ title: "a", brief: "b", mode: "discuss", x: 1 }] }],
    ["an extra top-level field", { ...args, groupId: "g1" }],
    [
      "duplicate titles",
      {
        threads: [
          { title: "a", brief: "b", mode: "discuss" },
          { title: "a", brief: "c", mode: "build" },
        ],
      },
    ],
  ])("rejects %s", (_name, input) => {
    expect(ProposeThreadsArgsSchema.safeParse(input).success).toBe(false);
  });

  it("accepts more threads than the recommended plan size", () => {
    const threads = Array.from({ length: RECOMMENDED_PLAN_BRANCHES + 4 }, (_, i) => ({
      title: `t${i}`,
      brief: "b",
      mode: "discuss",
    }));
    expect(ProposeThreadsArgsSchema.safeParse({ threads }).success).toBe(true);
  });

  it("converts to the JSON Schema the model is offered", () => {
    const json = z.toJSONSchema(ProposeThreadsArgsSchema, { io: "input" });
    // No maxItems: the model must not read the recommended size as a hard limit.
    expect(json.properties?.threads).not.toHaveProperty("maxItems");
    expect(json).toMatchObject({
      type: "object",
      required: ["threads"],
      additionalProperties: false,
      properties: {
        threads: {
          type: "array",
          minItems: 1,
          items: {
            required: ["title", "brief", "mode"],
            properties: {
              mode: { enum: ["discuss", "build"] },
              parent: {},
            },
          },
        },
      },
    });
  });

  it("does not offer the parent title the server sets (F48)", () => {
    const json = JSON.stringify(z.toJSONSchema(ProposeThreadsArgsSchema, { io: "input" }));
    expect(json).not.toContain("Set by the server");
    const parent = { kind: "thread", threadId: "t", title: "x" };
    const withTitle = { threads: [{ title: "A", brief: "a", mode: "discuss", parent }] };
    expect(ProposeThreadsArgsSchema.safeParse(withTitle).success).toBe(false);
  });
});

describe("ProposeThreadsArgsSchema tags", () => {
  it("normalises optional branch tags", () => {
    const parsed = ProposeThreadsArgsSchema.parse({
      threads: [{ title: "a", brief: "b", mode: "discuss", tags: ["Auth Flow", "auth-flow"] }],
    });
    expect(parsed.threads[0]?.tags).toEqual(["auth-flow"]);
  });

  it("rejects an invalid tag", () => {
    const input = { threads: [{ title: "a", brief: "b", mode: "discuss", tags: ["no/slash"] }] };
    expect(ProposeThreadsArgsSchema.safeParse(input).success).toBe(false);
  });

  it("offers tags as a string array in the JSON Schema", () => {
    const json = z.toJSONSchema(ProposeThreadsArgsSchema, { io: "input" });
    expect(json).toMatchObject({
      properties: {
        threads: { items: { properties: { tags: { type: "array", items: { type: "string" } } } } },
      },
    });
  });
});

describe("ProposePlanResultSchema", () => {
  it("parses the plan id and branch keys", () => {
    const result = { planId: "p1", branches: [{ key: "b1", title: "Schema" }] };
    expect(ProposePlanResultSchema.parse(result)).toEqual(result);
  });

  it("rejects an empty plan and a bad key", () => {
    expect(ProposePlanResultSchema.safeParse({ planId: "p1", branches: [] }).success).toBe(false);
    expect(
      ProposePlanResultSchema.safeParse({ planId: "p1", branches: [{ key: "B 1", title: "x" }] })
        .success,
    ).toBe(false);
  });

  it("has the W12.1 tool-result text", () => {
    expect(PROPOSE_THREADS_RESULT_TEXT).toBe(
      "Plan shown to the user. Branches are created only if they press Launch.",
    );
  });
});

describe("suggest_tags schemas", () => {
  it("normalises and dedupes suggested tags", () => {
    expect(SuggestTagsArgsSchema.parse({ tags: ["UI", " ui ", "Data Model"] })).toEqual({
      tags: ["ui", "data-model"],
    });
  });

  it.each([
    ["no tags", { tags: [] }],
    ["an invalid tag", { tags: ["ok", "-bad"] }],
    ["more than 8 tags", { tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }],
    ["an extra field", { tags: ["ok"], threadId: "t1" }],
  ])("rejects %s", (_name, input) => {
    expect(SuggestTagsArgsSchema.safeParse(input).success).toBe(false);
  });

  it("converts to JSON Schema", () => {
    expect(z.toJSONSchema(SuggestTagsArgsSchema, { io: "input" })).toMatchObject({
      type: "object",
      required: ["tags"],
      properties: { tags: { type: "array", items: { type: "string" } } },
    });
  });

  it("parses a result", () => {
    const result = { added: ["ui"], skipped: ["api"], suggestedTags: ["ui"] };
    expect(SuggestTagsResultSchema.parse(result)).toEqual(result);
    expect(SuggestTagsResultSchema.safeParse({ ...result, added: ["UI"] }).success).toBe(false);
  });
});

describe("ProposeThreadsResultSchema", () => {
  it("parses created ids in call order", () => {
    const result = {
      forkGroupId: "g1",
      threads: [
        { threadId: "t1", title: "Schema" },
        { threadId: "t2", title: "API" },
      ],
    };
    expect(ProposeThreadsResultSchema.parse(result)).toEqual(result);
  });

  it("rejects an empty result", () => {
    expect(ProposeThreadsResultSchema.safeParse({ forkGroupId: "g1", threads: [] }).success).toBe(
      false,
    );
  });
});

describe("write_summary schemas", () => {
  it("parses a summary", () => {
    expect(WriteSummaryArgsSchema.parse({ summary: " Done. " })).toEqual({ summary: "Done." });
    expect(WriteSummaryResultSchema.parse({ summary: "Done." })).toEqual({ summary: "Done." });
  });

  it("rejects an empty or missing summary and extra fields", () => {
    expect(WriteSummaryArgsSchema.safeParse({ summary: "  " }).success).toBe(false);
    expect(WriteSummaryArgsSchema.safeParse({}).success).toBe(false);
    expect(WriteSummaryArgsSchema.safeParse({ summary: "a", threadId: "t1" }).success).toBe(false);
  });

  it("converts to JSON Schema", () => {
    expect(z.toJSONSchema(WriteSummaryArgsSchema, { io: "input" })).toMatchObject({
      type: "object",
      required: ["summary"],
      properties: { summary: { type: "string", minLength: 1 } },
    });
  });
});

describe("tree-edit tool args", () => {
  it("update_node needs at least one change", () => {
    expect(UpdateNodeArgsSchema.safeParse({ threadId: "thread:ab12" }).success).toBe(false);
    expect(UpdateNodeArgsSchema.safeParse({ threadId: "ab12", dependsOn: [] }).success).toBe(true);
  });

  it("trims refs and refuses blank ones", () => {
    expect(MoveNodeArgsSchema.parse({ threadId: " ab12 ", parentId: "cd34" }).threadId).toBe(
      "ab12",
    );
    expect(MoveNodeArgsSchema.safeParse({ threadId: " ", parentId: "cd34" }).success).toBe(false);
  });

  it("remove_node needs a reason and nothing else", () => {
    expect(RemoveNodeArgsSchema.safeParse({ threadId: "ab12" }).success).toBe(false);
    expect(
      RemoveNodeArgsSchema.safeParse({ threadId: "ab12", reason: "x", cascade: true }).success,
    ).toBe(false);
  });

  it("offers the model a JSON schema with the refs described", () => {
    const schema = z.toJSONSchema(UpdateNodeArgsSchema, { io: "input" });
    expect(JSON.stringify(schema)).toContain("thread:<id>");
  });
});
