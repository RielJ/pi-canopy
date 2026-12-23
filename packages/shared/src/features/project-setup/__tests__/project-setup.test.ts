import { describe, expect, it } from "vitest";
import { ProjectSetupViewSchema, PutProjectSetupRequestSchema } from "../project-setup";

const view = {
  phase: "setup",
  defaultHarness: "pi",
  steps: [
    { owner: "core", step: "harness", status: "done" },
    { owner: "harness", step: "pi:skills", title: "Skills", status: "skipped" },
    { owner: "core", step: "checks", status: "todo" },
    { owner: "core", step: "worktree", status: "todo" },
  ],
  detected: [
    { field: "test", value: "just test", source: "justfile:8" },
    { field: "copyFile", value: ".env.local", source: ".gitignore" },
  ],
  checks: { test: "just test" },
  worktree: { install: "pnpm install --frozen-lockfile", copyFiles: [] },
  proposals: [
    {
      id: "ck-lint",
      step: "checks",
      field: "lint",
      title: "Lint with just check",
      from: "pnpm run lint",
      to: "just check",
      why: "It ran once and passed in 41 s.",
      status: "pending",
    },
  ],
};

describe("ProjectSetupViewSchema", () => {
  it("parses core and harness steps, detected values and a proposal", () => {
    const parsed = ProjectSetupViewSchema.parse(view);
    expect(parsed.steps).toHaveLength(4);
    expect(parsed.proposals[0]?.status).toBe("pending");
  });

  it("rejects a skipped harness-picker step and a harness step without a title", () => {
    const skipped = { ...view, steps: [{ owner: "core", step: "harness", status: "skipped" }] };
    expect(ProjectSetupViewSchema.safeParse(skipped).success).toBe(false);
    const untitled = { ...view, steps: [{ owner: "harness", step: "pi:skills", status: "todo" }] };
    expect(ProjectSetupViewSchema.safeParse(untitled).success).toBe(false);
  });
});

describe("PutProjectSetupRequestSchema", () => {
  it("parses Finish later and a proposal decision", () => {
    const body = {
      requestId: "r1",
      phase: "paused",
      proposals: [{ id: "ck-lint", decision: "accept" }],
    };
    expect(PutProjectSetupRequestSchema.parse(body).phase).toBe("paused");
  });

  it("rejects a body that changes nothing and a skipped harness step", () => {
    expect(PutProjectSetupRequestSchema.safeParse({ requestId: "r1" }).success).toBe(false);
    const skip = { requestId: "r1", steps: [{ step: "harness", status: "skipped" }] };
    expect(PutProjectSetupRequestSchema.safeParse(skip).success).toBe(false);
  });
});
