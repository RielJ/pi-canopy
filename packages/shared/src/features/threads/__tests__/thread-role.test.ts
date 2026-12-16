import { describe, expect, it } from "vitest";
import {
  agentRole,
  isHeadLed,
  threadRoleById,
  type RoleDoc,
  type ThreadRole,
} from "../thread-role";

type Row = RoleDoc & { readonly id: string };

function head(id: string, extra: Partial<RoleDoc> = {}): Row {
  return { id, kind: "head", mode: "discuss", rootId: id, parentId: null, ...extra };
}
function node(id: string, parent: Row, extra: Partial<RoleDoc> = {}): Row {
  return {
    id,
    kind: "fork",
    mode: "discuss",
    rootId: parent.rootId,
    parentId: parent.id,
    ...extra,
  };
}

/** One fixture tree per creation path (tree-roles audit A). */
function fixture(): Row[] {
  const improve = head("improve", { system: "improve", projectId: "p" });
  const driver = node("driver", improve, { kind: "side_quest" });
  const driverFork = node("driver-fork", driver);
  const driverQuest = node("driver-quest", driver, { kind: "side_quest" });
  const legacyImprove = head("improve-legacy", { system: "improve" });
  const legacyDriver = node("driver-no-project", legacyImprove, { kind: "side_quest" });

  const feature = head("feature", { lead: "head", featureOf: "driver", featureBranch: "f" });
  const planned = node("planned", feature, { kind: "side_quest", planId: "plan-1" });
  const plannedDeep = node("planned-deep", planned, { kind: "side_quest", planId: "plan-2" });
  const manualFork = node("manual-fork", feature);
  const plannedUnderHelper = node("planned-under-helper", manualFork, { planId: "plan-3" });
  const build = node("build", feature, { kind: "side_quest", planId: "plan-1", mode: "build" });
  const discussUnderBuild = node("discuss-under-build", build, { planId: "plan-4" });
  const buildUnderSub = node("build-under-sub", planned, { mode: "build", planId: "plan-2" });

  const driverLed = head("driver-led", { featureOf: "driver", featureBranch: "g" });
  const driverLedNode = node("driver-led-node", driverLed, { planId: "plan-5" });

  const plain = head("plain", { projectId: "p" });
  const plainFork = node("plain-fork", plain);
  const plainPlanned = node("plain-planned", plain, { planId: "plan-6" });
  const plainBuild = node("plain-build", plain, { mode: "build" });
  const plainBuildRoot = head("plain-build-root", { mode: "build" });
  const orphan = node("orphan", head("missing-root"));

  return [
    improve,
    driver,
    driverFork,
    driverQuest,
    legacyImprove,
    legacyDriver,
    feature,
    planned,
    plannedDeep,
    manualFork,
    plannedUnderHelper,
    build,
    discussUnderBuild,
    buildUnderSub,
    driverLed,
    driverLedNode,
    plain,
    plainFork,
    plainPlanned,
    plainBuild,
    plainBuildRoot,
    orphan,
  ];
}

describe("threadRole (tree-roles FR-RL1)", () => {
  const rows = new Map(fixture().map((row) => [row.id, row]));
  const lookup = (id: string): RoleDoc | undefined => rows.get(id);

  it.each<[string, ThreadRole]>([
    ["improve", "improve_head"],
    ["driver", "driver"],
    // FR-T10: a fork or side quest of a driver is not a second driver.
    ["driver-fork", "plain_discuss"],
    ["driver-quest", "plain_discuss"],
    ["driver-no-project", "plain_discuss"],
    ["feature", "feature_head"],
    ["planned", "sub_head"],
    ["planned-deep", "sub_head"],
    // Manual forks of the HEAD help; they do not lead an area.
    ["manual-fork", "helper"],
    ["planned-under-helper", "helper"],
    ["build", "feature_build"],
    // D8: a Discuss node under a Build node is a helper, not a sub-head.
    ["discuss-under-build", "helper"],
    ["build-under-sub", "feature_build"],
    // FR-R7: a driver-led feature root reads as HEAD-led.
    ["driver-led", "feature_head"],
    ["driver-led-node", "sub_head"],
    ["plain", "plain_root"],
    ["plain-fork", "plain_discuss"],
    ["plain-planned", "plain_discuss"],
    ["plain-build", "plain_build"],
    ["plain-build-root", "plain_root"],
    ["orphan", "plain_discuss"],
  ])("%s is %s", (id, role) => {
    expect(threadRoleById(id, lookup)).toBe(role);
  });

  it("follows the current mode (FR-RL2)", () => {
    const planned = rows.get("planned")!;
    expect(
      threadRoleById("planned", (id) =>
        id === "planned" ? { ...planned, mode: "build" } : lookup(id),
      ),
    ).toBe("feature_build");
  });

  it("returns undefined for an unknown thread", () => {
    expect(threadRoleById("nope", lookup)).toBeUndefined();
  });

  it("stops on a parent cycle", () => {
    const a: Row = { ...node("a", rows.get("feature")!, { planId: "x" }), parentId: "b" };
    const b: Row = { ...node("b", rows.get("feature")!, { planId: "x" }), parentId: "a" };
    const cyclic = new Map([...rows, ["a", a], ["b", b]]);
    expect(threadRoleById("a", (id) => cyclic.get(id))).toBe("helper");
  });

  it("isHeadLed is false for a non-root row", () => {
    expect(isHeadLed({ kind: "fork", lead: "head" })).toBe(false);
  });
});

describe("agentRole (tree-roles FR-DE1, FR-DE10)", () => {
  const repo = { path: "/repo", baseBranch: "main", baseSha: "a".repeat(40) };
  const edits = (doc: Row, rows: readonly Row[]) =>
    agentRole(doc, (id) => rows.find((row) => row.id === id)).edits;

  it("offers edits to Discuss nodes of a plain or HEAD-led tree with a repository", () => {
    const plain = head("p", { repo });
    const fork = node("f", plain);
    const led = head("h", { repo, lead: "head", featureBranch: "canopy/feat-x" });
    const sub = node("s", led, { planId: "plan" });
    const helper = node("x", led);
    for (const [doc, rows] of [
      [plain, [plain]],
      [fork, [plain, fork]],
      [led, [led]],
      [sub, [led, sub]],
      [helper, [led, helper]],
    ] as const) {
      expect({ id: doc.id, edits: edits(doc, rows) }).toEqual({ id: doc.id, edits: true });
    }
  });

  it("offers none to Build nodes, Improve-tree nodes, chained roots, or a tree with no repository", () => {
    const improve = head("i", { system: "improve", repo });
    const driver = node("d", improve, { kind: "side_quest", projectId: "p1" });
    const driverFork = node("df", driver);
    const plain = head("p", { repo });
    const build = node("b", plain, { mode: "build" });
    const bare = head("n");
    const bareFork = node("nf", bare);
    // FR-R2a: a chained root is never promoted, so its edits would have no feature branch.
    const chained = head("c", { repo, chain: { firstId: "c", index: 0, length: 2 } });
    const chainedFork = node("cf", chained);
    for (const [doc, rows] of [
      [improve, [improve]],
      [driver, [improve, driver]],
      [driverFork, [improve, driver, driverFork]],
      [build, [plain, build]],
      [bare, [bare]],
      [bareFork, [bare, bareFork]],
      [chained, [chained]],
      [chainedFork, [chained, chainedFork]],
    ] as const) {
      expect({ id: doc.id, edits: edits(doc, rows) }).toEqual({ id: doc.id, edits: false });
    }
  });
});
