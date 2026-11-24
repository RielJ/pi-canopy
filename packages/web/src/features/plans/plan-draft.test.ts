import { pendingPlan, planBranch } from "@/mocks/plans-mock";
import { describe, expect, it } from "vitest";
import {
  checkDraft,
  draftFromBranches,
  isDirty,
  newBranch,
  removeBranch,
  splitTags,
  toggleDependency,
  toInput,
} from "./plan-draft";

const { branches } = pendingPlan();

describe("plan draft", () => {
  it("round-trips the plan's branches as an unchanged, valid draft", () => {
    const drafts = draftFromBranches(branches);
    expect(isDirty(drafts, branches)).toBe(false);
    expect(checkDraft(drafts)).toMatchObject({ ok: true });
  });

  it("is dirty after an edit", () => {
    const drafts = draftFromBranches(branches);
    drafts[0] = { ...drafts[0]!, title: "Renamed" };
    expect(isDirty(drafts, branches)).toBe(true);
  });

  it("splits tags on commas and spaces", () => {
    expect(splitTags("web, ui  api,")).toEqual(["web", "ui", "api"]);
  });

  it("picks an unused key for a new branch", () => {
    const drafts = draftFromBranches(branches);
    const keys = drafts.map((draft) => draft.key);
    expect(keys).not.toContain(newBranch(drafts).key);
  });

  it("drops dependencies on a removed branch", () => {
    const drafts = removeBranch(draftFromBranches(branches), "b1");
    expect(drafts.map((draft) => draft.key)).toEqual(["b2", "b3"]);
    expect(drafts[1]!.dependsOn).toEqual([{ kind: "thread", threadId: "thread-2" }]);
  });

  it("toggles a dependency on and off", () => {
    const [first] = draftFromBranches(branches);
    const dep = { kind: "branch", key: "b2" } as const;
    const on = toggleDependency(first!, dep, true);
    expect(on.dependsOn).toContainEqual(dep);
    expect(toggleDependency(on, dep, false).dependsOn).not.toContainEqual(dep);
  });

  it("names the branch and field of each error", () => {
    const drafts = draftFromBranches(branches);
    drafts[1] = { ...drafts[1]!, title: "  " };
    const check = checkDraft(drafts);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.errors.some((error) => error.startsWith("Branch 2 title:"))).toBe(true);
  });

  it("rejects a dependency cycle", () => {
    let drafts = draftFromBranches(branches);
    drafts = drafts.map((draft) =>
      draft.key === "b1" ? toggleDependency(draft, { kind: "branch", key: "b3" }, true) : draft,
    );
    const check = checkDraft(drafts);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.errors.join("\n")).toMatch(/cycle/);
  });

  describe("F52: fields Edit plan has no control for", () => {
    const carrying = [
      planBranch({
        key: "b1",
        parent: { kind: "thread", threadId: "thread-2", title: "Auth refactor" },
        skills: ["tdd"],
        runFirst: ["tdd"],
        extensions: ["npm:pi-lens"],
      }),
      planBranch({ key: "b2", parent: { kind: "branch", key: "b1" }, skills: ["design"] }),
      planBranch({ key: "b3" }),
    ];

    it("sends them back unchanged, and leaves out the ones a branch did not have", () => {
      const input = toInput(draftFromBranches(carrying));
      expect(input).toEqual(carrying);
      expect(Object.keys(input[2]!)).not.toContain("parent");
    });

    it("drops a removed branch's fields and moves its child under the removed branch's parent", () => {
      const input = toInput(removeBranch(draftFromBranches(carrying), "b1"));
      expect(input.map((branch) => branch.key)).toEqual(["b2", "b3"]);
      expect(input[0]).toMatchObject({
        parent: { kind: "thread", threadId: "thread-2", title: "Auth refactor" },
        skills: ["design"],
      });
      expect(input[0]).not.toHaveProperty("runFirst");
      expect(input[0]).not.toHaveProperty("extensions");
      expect(checkDraft(removeBranch(draftFromBranches(carrying), "b1")).ok).toBe(true);
    });

    it("moves the child under HEAD when the removed branch had no parent", () => {
      const drafts = removeBranch(
        draftFromBranches([planBranch({ key: "b1" }), carrying[1]!]),
        "b1",
      );
      expect(toInput(drafts)[0]?.parent).toEqual({ kind: "head" });
    });

    it("gives an added branch none of them", () => {
      const drafts = draftFromBranches(carrying);
      const [added] = toInput([newBranch(drafts)]);
      expect(added).not.toHaveProperty("parent");
      expect(added).not.toHaveProperty("skills");
      expect(added).not.toHaveProperty("runFirst");
      expect(added).not.toHaveProperty("extensions");
    });
  });

  it("rejects an empty plan", () => {
    expect(checkDraft([]).ok).toBe(false);
  });
});
