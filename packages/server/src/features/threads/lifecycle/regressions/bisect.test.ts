import { describe, expect, it } from "vitest";
import { type Landing, bisectLandings, lowestCommonParent } from "./bisect";

const landings: Landing[] = [
  { nodeId: "a", sha: "1" },
  { nodeId: "b", sha: "2" },
  { nodeId: "c", sha: "3" },
];

/** `fails` that fails at `bad` and records every sha it was asked about. */
function failsAt(bad: ReadonlySet<string>, flakyOnce?: string) {
  const asked: string[] = [];
  let flaked = false;
  const fails = async (sha: string) => {
    asked.push(sha);
    if (sha === flakyOnce && !flaked) {
      flaked = true;
      return true;
    }
    return bad.has(sha);
  };
  return { asked, fails };
}

describe("bisectLandings (U5)", () => {
  it("names the second of 3 landings when it introduced the failure", async () => {
    const probe = failsAt(new Set(["2", "3"]));
    expect(await bisectLandings({ landings, fails: probe.fails })).toEqual({
      kind: "landing",
      landing: { nodeId: "b", sha: "2" },
    });
    // The tip, two probes, and one confirming rerun.
    expect(probe.asked.length).toBeLessThanOrEqual(4);
  });

  it("names the first landing when every landing fails", async () => {
    const probe = failsAt(new Set(["1", "2", "3"]));
    expect(await bisectLandings({ landings, fails: probe.fails })).toMatchObject({
      landing: { nodeId: "a" },
    });
  });

  it("is unclear when the failure shows at no single landing", async () => {
    const probe = failsAt(new Set());
    expect(await bisectLandings({ landings, fails: probe.fails })).toEqual({ kind: "unclear" });
    expect(probe.asked).toEqual(["3"]);
  });

  it("is unclear when the named landing passes on its confirming rerun (flaky)", async () => {
    const probe = failsAt(new Set(["3"]), "2");
    // 3 fails, 2 fails once (flaky), so 2 is found, and its rerun passes.
    expect(await bisectLandings({ landings, fails: probe.fails })).toEqual({ kind: "unclear" });
  });

  it("is unclear with no landings", async () => {
    expect(await bisectLandings({ landings: [], fails: async () => true })).toEqual({
      kind: "unclear",
    });
  });
});

describe("lowestCommonParent (U5)", () => {
  // root > area1 > (x, y); root > area2 > z
  const parents: Record<string, string | null> = {
    root: null,
    area1: "root",
    area2: "root",
    x: "area1",
    y: "area1",
    z: "area2",
  };
  const parentOf = (id: string) => parents[id];

  it("is the shared area of two siblings", () => {
    expect(lowestCommonParent(["x", "y"], parentOf)).toBe("area1");
  });

  it("is the root for nodes in different areas", () => {
    expect(lowestCommonParent(["x", "z"], parentOf)).toBe("root");
  });

  it("is the node itself for one suspect, and undefined for none", () => {
    expect(lowestCommonParent(["x"], parentOf)).toBe("x");
    expect(lowestCommonParent([], parentOf)).toBeUndefined();
  });
});
