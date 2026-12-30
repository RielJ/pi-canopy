import { afterEach, beforeEach, expect, it } from "vitest";
import { createBuildFixture, type RouteFixture } from "../../__tests__/route-testing";

let fixture: RouteFixture;
beforeEach(async () => {
  fixture = await createBuildFixture();
});
afterEach(() => fixture.close());

const statusOf = async (id: string) => (await fixture.readModel.header(id))?.status.kind;

it("names the nodes a node is stuck with", async () => {
  const { child, readModel, records, headId } = fixture;
  child("a");
  child("b", { dependsOn: ["a"] });
  child("c");
  records.updateThread({ id: "a", patch: { dependsOn: ["b"] } });
  const nodes = await readModel.treeNodes(headId);
  const stuck = nodes?.flatMap(({ id, stuckWith }) => (stuckWith ? [[id, stuckWith]] : []));
  expect(stuck).toEqual([
    ["a", ["b"]],
    ["b", ["a"]],
  ]);
});

it("shows a draft canopy starts later as waiting, and one the user must start as idle", async () => {
  const { child, records, headId } = fixture;
  child("first", { lifecycle: "active" });
  child("second", { dependsOn: ["first"] });
  child("users", { brief: null });
  child("users-blocked", { brief: null, dependsOn: ["first"] });
  child("quest", { kind: "side_quest" });

  expect(await statusOf("second")).toBe("waiting_on_sibling");
  expect(await statusOf("users-blocked")).toBe("waiting_on_sibling");
  expect(await statusOf("users")).toBe("idle");
  expect(await statusOf("quest")).toBe("idle");

  // Nothing in a closed tree starts.
  records.updateTree({
    id: headId,
    patch: { closed: { outcome: "abandoned", reason: null, at: 1 } },
  });
  expect(await statusOf("second")).toBe("idle");
});
