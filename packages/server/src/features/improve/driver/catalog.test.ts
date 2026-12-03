import type { PlanBranch } from "@pi-canopy/shared/threads/plan";
import { describe, expect, it } from "vitest";
import { checkDriverPlan, type DriverCatalog, driverCatalog, readDriverCatalog } from "./catalog";
import { renderDriverSection } from "./driver";

const catalog: DriverCatalog = {
  skills: [{ name: "tdd", description: "Test first" }],
  extensions: [{ id: "global:lint" }],
};

function node(overrides: Partial<PlanBranch> = {}): PlanBranch {
  return {
    key: "b1",
    title: "API",
    brief: "b",
    mode: "build",
    dependsOn: [],
    tags: [],
    ...overrides,
  };
}

describe("checkDriverPlan (FR-I4)", () => {
  const featureThreads = new Set(["t-1"]);

  it("accepts enabled skills and extensions and live feature parents", () => {
    const branches = [
      node({ skills: ["tdd"], runFirst: ["tdd"], extensions: ["global:lint"] }),
      node({ key: "b2", title: "UI", parent: { kind: "thread", threadId: "t-1" } }),
    ];
    expect(checkDriverPlan({ branches, catalog, featureThreads })).toBeNull();
  });

  it("rejects an unknown skill, naming the node (AC-I1)", () => {
    expect(
      checkDriverPlan({ branches: [node({ skills: ["nope"] })], catalog, featureThreads }),
    ).toBe('"API": skill "nope" is not enabled for this project');
  });

  it("rejects an unknown extension", () => {
    expect(
      checkDriverPlan({ branches: [node({ extensions: ["x:y"] })], catalog, featureThreads }),
    ).toBe('"API": extension "x:y" is not enabled for this project');
  });

  it("rejects a parent or dependency outside the feature root", () => {
    const parent = node({ parent: { kind: "thread", threadId: "t-9" } });
    expect(checkDriverPlan({ branches: [parent], catalog, featureThreads })).toBe(
      '"API": parent "t-9" is a thread id. A plan launches its own tree: name a key from this plan, and use after: [<plan id>] to wait for another tree',
    );
    const dep = node({ dependsOn: [{ kind: "thread", threadId: "t-9" }] });
    expect(checkDriverPlan({ branches: [dep], catalog, featureThreads })).toBe(
      '"API": dependency "t-9" is a thread id. A plan launches its own tree: name a key from this plan, and use after: [<plan id>] to wait for another tree',
    );
  });
});

describe("driverCatalog", () => {
  it("keeps only skills and extensions enabled for the project", () => {
    const skill = (name: string, enabled: boolean) => ({
      name,
      description: `about ${name}`,
      enabled,
    });
    const result = driverCatalog({
      skills: [skill("tdd", true), skill("off", false), skill("project-off", true)],
      extensions: [
        { id: "global:a", description: "Guards pushes." },
        { id: "global:b" },
        { id: "global:c" },
      ],
      settings: {
        isSkillEnabled: (name) => name !== "project-off",
        isExtensionEnabled: (id) => id !== "global:b",
      },
    });
    expect(result).toEqual({
      skills: [{ name: "tdd", description: "about tdd" }],
      extensions: [{ id: "global:a", description: "Guards pushes." }, { id: "global:c" }],
    });
  });

  it("shows an extension's description in the driver section when it has one (F5)", () => {
    const section = renderDriverSection({
      skills: [],
      extensions: [{ id: "global:a", description: "Guards pushes." }, { id: "global:c" }],
    });
    expect(section).toContain("- global:a: Guards pushes.");
    expect(section).toMatch(/^- global:c$/m);
  });

  it("tells the driver to write the feature brief on launch_plan (F3)", () => {
    const section = renderDriverSection({ skills: [], extensions: [] });
    expect(section).toContain("pass launch_plan a brief");
    expect(section).toContain("the handoff doc");
  });

  it("tells the driver how to split work into nodes (thread-structure FR-I1)", () => {
    const section = renderDriverSection({ skills: [], extensions: [] });
    expect(section).toContain("A node is one reviewable change");
    expect(section).toContain("own different paths");
    expect(section).toContain("A discuss node under a build node waits for it");
    expect(section).toContain("never write a brief that starts at once and tells the node to wait");
    expect(section).toContain("group the nodes\n  of each area under a discuss sub-head");
  });

  it("tells a driver whose feature a HEAD leads that the HEAD has it now, launched from anywhere", () => {
    expect(renderDriverSection({ skills: [], extensions: [] })).not.toContain("leads it now");
    const section = renderDriverSection({ skills: [], extensions: [] }, { headIds: ["1874"] });
    expect(section).toContain("Your plan launched. Its HEAD (thread:1874) leads it now");
    // FR-L4: the HEAD marks its tree done, so propose_complete refuses and the text drops it.
    expect(section).not.toContain("propose_complete");
    // Multi-tree Grow FR-T2: new work is a new tree, so drafting stays.
    expect(section).toContain("propose_threads");
    expect(section).toContain("reply({ askId, answer })");
  });

  it("tells the driver one tree per feature, after between trees, and one yes for several cards", () => {
    const section = renderDriverSection({ skills: [], extensions: [] });
    expect(section).toContain("One tree per feature");
    expect(section).toContain("pass after: [<that plan's id>]");
    expect(section).toContain("One yes can cover several cards");
    const two = renderDriverSection({ skills: [], extensions: [] }, { headIds: ["3", "5"] });
    expect(two).toContain("Their HEADs (thread:3, thread:5) lead them now");
  });

  it("tells the driver to file the bugs and questions it finds as tasks (tracker FR-I3)", () => {
    const section = renderDriverSection({ skills: [], extensions: [] });
    expect(section).toContain("search_tasks");
    expect(section).toContain("file_task");
    expect(section).toMatch(/bug.*question|question.*bug/s);
  });
});

describe("readDriverCatalog", () => {
  const settings = {
    isSkillEnabled: (name: string) => name !== "off",
    isExtensionEnabled: (id: string) => id !== "global:off",
  };

  it("reads the project's skills and extensions through the injected readers", async () => {
    const seenPaths: string[] = [];
    const result = await readDriverCatalog({
      projects: {
        get: (id) => (id === "p-1" ? { path: "/repo" } : undefined),
        settings: async () => settings,
      },
      skillCatalog: async () => ({
        skills: [
          { name: "tdd", description: "Test first", enabled: true },
          { name: "off", description: "Disabled", enabled: true },
        ],
      }),
      detectExtensions: async (projectPath) => {
        seenPaths.push(projectPath);
        return [{ id: "global:lint" }, { id: "global:off" }];
      },
      projectId: "p-1",
    });
    expect(result).toEqual({
      skills: [{ name: "tdd", description: "Test first" }],
      extensions: [{ id: "global:lint" }],
    });
    expect(seenPaths).toEqual(["/repo"]);
  });

  it("has nothing for an unknown project", async () => {
    const result = await readDriverCatalog({
      projects: { get: () => undefined, settings: async () => undefined },
      skillCatalog: async () => ({ skills: [] }),
      detectExtensions: async () => [{ id: "global:lint" }],
      projectId: "missing",
    });
    expect(result).toEqual({ skills: [], extensions: [] });
  });
});
