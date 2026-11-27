/** Spec §3: a row under an archived thread names its nearest archived ancestor. */
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "./testing";
import { listTracker } from "./tracker";
import { listThreads } from "./views";

// Root 1 is archived; 2 sits under it; 3 under 2 is archived too; 4 under 3.
const projection = fakeProjection([
  fakeThread("1", { kind: "head", rootId: "1", parentId: null, title: "Root", archived: true }),
  fakeThread("2", { rootId: "1", parentId: "1" }),
  fakeThread("3", { rootId: "1", parentId: "2", title: "Inner", archived: true }),
  fakeThread("4", { rootId: "1", parentId: "3" }),
  fakeThread("9", { kind: "head", rootId: "9", parentId: null }),
]);
const global = () => defaultRunSettingsView();

const ancestors = (rows: readonly { id: string; archivedAncestor?: unknown }[]) =>
  Object.fromEntries(rows.map((row) => [row.id, row.archivedAncestor ?? null]));

describe("archivedAncestor", () => {
  it("is the nearest archived thread strictly above, on threads and tracker rows", () => {
    const expected = {
      "1": null,
      "2": { id: "1", title: "Root" },
      "3": { id: "1", title: "Root" },
      "4": { id: "3", title: "Inner" },
      "9": null,
    };
    expect(ancestors(listThreads(projection, { archived: true }, global))).toEqual(expected);
    expect(ancestors(listTracker(projection, { archived: true }))).toEqual(expected);
  });
});
