import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MAX_PROPOSED_THREADS,
  ProposeThreadsArgsSchema,
  ProposeThreadsResultSchema,
  WriteSummaryArgsSchema,
  WriteSummaryResultSchema,
  type ProposeThreadsArgs,
} from "./agent-tools";

const args = {
  threads: [
    { title: "Schema", brief: "Design the schema.", mode: "discuss" },
    { title: "API", brief: "Build the API.", mode: "build", dependsOnTitles: ["Schema"] },
  ],
} satisfies ProposeThreadsArgs;

describe("ProposeThreadsArgsSchema", () => {
  it("parses proposals with and without dependsOnTitles", () => {
    expect(ProposeThreadsArgsSchema.parse(args)).toEqual(args);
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
    [
      "too many threads",
      {
        threads: Array.from({ length: MAX_PROPOSED_THREADS + 1 }, (_, i) => ({
          title: `t${i}`,
          brief: "b",
          mode: "discuss",
        })),
      },
    ],
  ])("rejects %s", (_name, input) => {
    expect(ProposeThreadsArgsSchema.safeParse(input).success).toBe(false);
  });

  it("converts to the JSON Schema the model is offered", () => {
    const json = z.toJSONSchema(ProposeThreadsArgsSchema, { io: "input" });
    expect(json).toMatchObject({
      type: "object",
      required: ["threads"],
      additionalProperties: false,
      properties: {
        threads: {
          type: "array",
          minItems: 1,
          maxItems: MAX_PROPOSED_THREADS,
          items: {
            required: ["title", "brief", "mode"],
            properties: {
              mode: { enum: ["discuss", "build"] },
              dependsOnTitles: { type: "array" },
            },
          },
        },
      },
    });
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
