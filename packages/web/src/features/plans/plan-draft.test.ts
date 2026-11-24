import { pendingPlan } from "@/mocks/plans-mock";
import { describe, expect, it } from "vitest";
import {
  checkDraft,
  draftFromBranches,
  isDirty,
  newBranch,
  removeBranch,
  splitTags,
  toggleDependency,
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

  it("rejects an empty plan", () => {
    expect(checkDraft([]).ok).toBe(false);
  });
});
