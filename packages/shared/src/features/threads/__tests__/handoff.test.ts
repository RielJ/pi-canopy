import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HANDOFF_PARTS, type HandoffDoc, HandoffDocSchema, renderHandoff } from "../handoff";
import type { PlanBranch } from "../plan";

const DOC = {
  title: "Dark mode",
  goal: "A dark theme for every page.",
  acceptanceBar: "Contrast passes AA in both themes.",
  constraints: "No new dependencies.",
  decisions: [{ decision: "Use CSS variables.", reason: "The theme switches without a reload." }],
  escalation: "The HEAD picks colours; scope changes go to the user.",
} satisfies HandoffDoc;

function branch(over: Partial<PlanBranch> & Pick<PlanBranch, "key" | "title">): PlanBranch {
  return { brief: `${over.title} brief\nmore`, mode: "build", dependsOn: [], tags: [], ...over };
}

const BRANCHES: PlanBranch[] = [
  branch({ key: "ui", title: "UI area", mode: "discuss" }),
  branch({
    key: "tokens",
    title: "Tokens",
    parent: { kind: "branch", key: "ui" },
    owns: ["web/src/theme"],
  }),
  branch({
    key: "pages",
    title: "Pages",
    parent: { kind: "branch", key: "tokens" },
    owns: ["web/src/pages"],
  }),
  branch({
    key: "docs",
    title: "Docs",
    owns: ["docs"],
    dependsOn: [{ kind: "branch", key: "pages" }],
  }),
];

/** The parse error text; "" when the doc parses. */
function problem(input: unknown): string {
  const result = HandoffDocSchema.safeParse(input);
  return result.success ? "" : z.prettifyError(result.error);
}

describe("HandoffDocSchema (FR-H1)", () => {
  it("parses a full doc", () => {
    expect(HandoffDocSchema.parse(DOC)).toEqual(DOC);
  });

  it.each([
    ["goal", HANDOFF_PARTS.goal],
    ["acceptanceBar", HANDOFF_PARTS.acceptanceBar],
    ["constraints", HANDOFF_PARTS.constraints],
    ["decisions", HANDOFF_PARTS.decisions],
    ["escalation", HANDOFF_PARTS.escalation],
  ] as const)("rejects a doc without %s and names the part", (key, name) => {
    const { [key]: _, ...missing } = DOC;
    expect(problem(missing)).toContain(`missing its ${name} part`);
  });

  it("rejects an empty part and names it", () => {
    expect(problem({ ...DOC, acceptanceBar: "  " })).toContain("Acceptance bar part is empty");
  });

  it("rejects unknown keys", () => {
    expect(HandoffDocSchema.safeParse({ ...DOC, extra: 1 }).success).toBe(false);
  });
});

describe("renderHandoff", () => {
  const text = renderHandoff({ handoff: DOC, branches: BRANCHES });

  it("writes the seven parts in FR-H1 order", () => {
    const headings = text.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toEqual(Object.values(HANDOFF_PARTS).map((name) => `## ${name}`));
    expect(text.startsWith("# Dark mode\n")).toBe(true);
  });

  it("nests the node tree and names mode, owns and dependsOn", () => {
    expect(text).toContain("- **UI area** (discuss): UI area brief");
    expect(text).toContain("  - **Tokens** (build; owns web/src/theme): Tokens brief");
    expect(text).toContain("    - **Pages** (build; owns web/src/pages): Pages brief");
    expect(text).toContain("- **Docs** (build; owns docs; depends on Pages): Docs brief");
  });

  it("orders runs by dependsOn and Build parents", () => {
    const order = text.split("## Run order\n\n")[1]?.split("\n\n")[0];
    expect(order).toBe("1. UI area, Tokens\n2. Pages\n3. Docs");
  });

  it("lists decisions with their reasons, or None", () => {
    expect(text).toContain("- Use CSS variables. Reason: The theme switches without a reload.");
    const none = renderHandoff({ handoff: { ...DOC, decisions: [] }, branches: BRANCHES });
    expect(none).toContain("## Decisions\n\nNone.");
  });
});
