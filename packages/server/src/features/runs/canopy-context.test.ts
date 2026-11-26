/**
 * `canopy_context` text (FR-19): short ids on every named thread (W12.5), dependencies, and the
 * Improve line (W13.7). The section wiring is covered by `runs.test.ts` and `propose-runs.test.ts`.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, describe, expect, it } from "vitest";
import { createChangedFiles, improveContext, renderCanopyContext } from "./canopy-context";

function doc(overrides: Partial<ThreadDoc> = {}): ThreadDoc {
  return {
    kind: "head",
    title: "Root",
    rootId: "root-0001",
    parentId: null,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...overrides,
  };
}

const SHORT: Record<string, string> = {
  "root-0001": "root",
  "fork-aaaa": "fork-a",
  "dep-bbbb": "dep-",
  "sib-cccc": "sib-",
};
const shortId = (id: string): string => SHORT[id] ?? id;

const repo = { path: "/repo", baseBranch: "main", baseSha: "abc123" };
const root = { id: "root-0001", doc: doc({ repo }) };
const fork = {
  id: "fork-aaaa",
  doc: doc({ kind: "fork", title: "Fork", parentId: "root-0001", dependsOn: ["dep-bbbb"] }),
};

describe("renderCanopyContext short ids (W12.5)", () => {
  it("names the thread, root, lineage, dependencies and siblings with thread:<short id>", () => {
    const text = renderCanopyContext({
      thread: fork,
      lineage: [root],
      dependencies: [{ id: "dep-bbbb", doc: doc({ title: "Dep", lifecycle: "completed" }) }],
      siblings: [{ id: "sib-cccc", title: "Sib", status: "Active", summary: null }],
      shortId,
    });
    expect(text).toContain('You are working in a pi-canopy thread: "Fork" (thread:fork-a).');
    expect(text).toContain(
      'Root: "Root" (thread:root), repository /repo, base branch main at abc123.',
    );
    expect(text).toContain('Lineage: "Root" (thread:root) > "Fork" (thread:fork-a).');
    expect(text).toContain('Depends on: "Dep" (thread:dep-, Done).');
    expect(text).toContain('Fork-group siblings:\n- "Sib" (thread:sib-, Active)');
    expect(text).toContain("thread:<short id>");
  });

  it("is byte-identical for the same input", () => {
    const input = { thread: fork, lineage: [root], siblings: [], shortId };
    expect(renderCanopyContext(input)).toBe(renderCanopyContext(input));
  });

  it("hands a Done build blocker's branch, changed files and summary to its waiter (FR-W1)", () => {
    const build = { branch: "canopy/dep", worktree: "/wt", startSha: "s0", headSha: "h1" };
    const files = Array.from({ length: 42 }, (_, i) => `f${String(i).padStart(2, "0")}.ts`);
    const text = renderCanopyContext({
      thread: fork,
      lineage: [root],
      dependencies: [
        {
          id: "dep-bbbb",
          doc: doc({ title: "Dep", lifecycle: "completed", build, summary: "Added the API." }),
          changedFiles: files,
        },
        { id: "act-dddd", doc: doc({ title: "Busy", lifecycle: "active", build }) },
      ],
      siblings: [],
      shortId,
    });
    expect(text).toContain(
      [
        'Handoff from "Dep":',
        "- Branch: canopy/dep at h1.",
        `- Changed files: ${files.slice(0, 40).join(", ")}, and 2 more.`,
        "- Summary: Added the API.",
      ].join("\n"),
    );
    expect(text).not.toContain('Handoff from "Busy"');
  });

  it("lists changed files with git once per commit pair (FR-W1)", async () => {
    const calls: string[][] = [];
    const changed = createChangedFiles(async (_cwd, args) => {
      calls.push([...args]);
      return { kind: "ok", stdout: "b.ts\0a.ts\0" };
    });
    const input = { repoPath: "/repo", from: "s0", to: "h1" };
    expect(await changed(input)).toEqual(["a.ts", "b.ts"]);
    expect(await changed(input)).toEqual(["a.ts", "b.ts"]);
    expect(calls).toEqual([["diff", "--name-only", "-z", "s0", "h1", "--"]]);
  });

  it("has no Depends on line without dependencies, and no Improve line by default", () => {
    const text = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId });
    expect(text).not.toContain("Depends on:");
    expect(text).not.toContain("Improve:");
  });

  it("tells a discuss run on a built thread that the worktree is unseen and Build continues it", () => {
    const build = { branch: "pi-canopy/x", worktree: "/wt", startSha: "s0" };
    const text = renderCanopyContext({
      thread: { id: "root-0001", doc: doc({ repo, mode: "build", build }) },
      lineage: [],
      siblings: [],
      shortId,
    });
    expect(text).toContain("see the build branch at its latest commit");
    expect(text).toContain("Uncommitted changes in the build worktree are not visible.");
    expect(text).toContain("send their message with Build, not Send");
  });

  it("tells a launched feature's HEAD and children that they read and run the feature branch", () => {
    const head = {
      id: "root-0001",
      doc: doc({ repo, featureOf: "driver", featureBranch: "canopy/stale" }),
    };
    const forHead = renderCanopyContext({ thread: head, lineage: [], siblings: [], shortId });
    const forChild = renderCanopyContext({ thread: fork, lineage: [head], siblings: [], shortId });
    for (const text of [forHead, forChild]) {
      expect(text).toContain("see the feature branch canopy/stale at its latest commit");
      expect(text).not.toContain("the repository at the base commit");
      // HEAD verifies the merged work itself instead of proposing a verification thread.
      expect(text).toContain("run also runs the repository's own check scripts");
    }
    const unlaunched = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId });
    expect(unlaunched).toContain("see the repository at the base commit");
  });

  it("tells discuss threads how outside reads work, and build threads nothing about them", () => {
    const discuss = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId });
    expect(discuss).toContain("pass a path starting with / or ~/");
    expect(discuss).toContain("approves each folder once");
    expect(discuss).toContain("Secret paths");
    const build = renderCanopyContext({
      thread: root,
      lineage: [],
      siblings: [],
      shortId,
      tools: "build",
    });
    expect(build).not.toContain("~/");
  });

  it("tells every mode to end a turn with an answer line and one heading per topic (FR-31)", () => {
    for (const tools of ["discuss", "build"] as const) {
      const text = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId, tools });
      expect(text).toContain("Start that final reply with one line that answers the question");
      expect(text).toContain("give each topic its own ## heading named for the topic");
    }
  });

  it("tells build threads to run only the tests for their change, once", () => {
    const build = renderCanopyContext({
      thread: root,
      lineage: [],
      siblings: [],
      shortId,
      tools: "build",
    });
    expect(build).toContain("Run only the tests that cover what you changed");
    expect(build).toContain("Never rerun passing tests to look for flakiness");
    const discuss = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId });
    expect(discuss).not.toContain("flakiness");
  });
});

describe("Improve driver context (FR-I2)", () => {
  const improveRoot = { id: "root-0001", doc: doc({ repo, system: "improve", title: "Improve" }) };
  const driver = {
    id: "fork-aaaa",
    doc: doc({ kind: "side_quest", title: "Dark mode", parentId: "root-0001" }),
  };

  it("names no Lineage, Improve root or siblings, and says it is not launched", () => {
    const text = renderCanopyContext({
      thread: driver,
      lineage: [improveRoot],
      siblings: [{ id: "sib-cccc", title: "Sib", status: "Active", summary: null }],
      shortId,
      improve: { agentsPath: null },
      driver: { featureRoot: undefined },
    });
    expect(text).not.toContain("Lineage:");
    expect(text).not.toContain('"Improve"');
    expect(text).not.toContain("Fork-group siblings");
    expect(text).toContain(
      "This is an Improve discussion on repository /repo, base branch main at abc123.",
    );
    expect(text).toContain("Not launched yet");
  });

  it("names the feature root after Launch", () => {
    const featureRoot = { id: "dep-bbbb", doc: doc({ title: "Dark mode feature" }) };
    const text = renderCanopyContext({
      thread: driver,
      lineage: [improveRoot],
      siblings: [],
      shortId,
      driver: { featureRoot },
    });
    expect(text).toContain('Feature root: "Dark mode feature" (thread:dep-).');
    expect(text).not.toContain("Not launched yet");
  });
});

describe("feature bar for sub-heads (thread-structure FR-H3)", () => {
  const handoff = { goal: "A dark theme.", acceptanceBar: "AA contrast in both themes." };
  const ledRoot = { id: "root-0001", doc: doc({ repo, lead: "head", handoff }) };
  const subHead = {
    id: "fork-aaaa",
    doc: doc({ kind: "fork", title: "UI area", parentId: "root-0001", brief: "The UI area." }),
  };
  const render = (thread: typeof subHead, lineage: (typeof ledRoot)[]): string =>
    renderCanopyContext({ thread, lineage, siblings: [], shortId });

  it("gives a head-led Discuss node the goal and acceptance bar next to its brief", () => {
    const text = render(subHead, [ledRoot]);
    expect(text).toContain("Brief: The UI area.");
    expect(text).toContain("Feature goal: A dark theme.");
    expect(text).toContain("Feature acceptance bar: AA contrast in both themes.");
  });

  it("gives nothing to build nodes, the HEAD, or driver-led features", () => {
    const build = { ...subHead, doc: { ...subHead.doc, mode: "build" as const } };
    const driverLed = { id: "root-0001", doc: doc({ repo, handoff }) };
    for (const text of [
      render(build, [ledRoot]),
      render(ledRoot, []),
      render(subHead, [driverLed]),
    ]) {
      expect(text).not.toContain("Feature goal:");
    }
  });
});

describe("question routing lines (thread-structure FR-E1, FR-E2)", () => {
  const ledRoot = { id: "root-0001", doc: doc({ repo, lead: "head" }) };
  const subHead = {
    id: "fork-aaaa",
    doc: doc({ kind: "fork", title: "UI area", parentId: "root-0001", mode: "discuss" }),
  };
  const leaf = {
    id: "fork-bbbb",
    doc: doc({
      kind: "fork",
      title: "Tokens",
      parentId: "fork-aaaa",
      mode: "build",
      askUser: ["the brand palette"],
    }),
  };
  const render = (thread: typeof leaf, lineage: (typeof ledRoot)[]): string =>
    renderCanopyContext({ thread, lineage, siblings: [], shortId });

  it("tells a node to route questions to its parent, and its plan's user topics", () => {
    const text = render(leaf, [ledRoot, subHead]);
    expect(text).toContain("call ask_user with for: parent");
    expect(text).toContain("Ask the user (for: user) about: the brand palette.");
    expect(text).not.toContain("answer_child");
    expect(text).not.toContain("reopen_child");
  });

  it("tells a sub-head to answer children and pass up; the HEAD passes to the user", () => {
    expect(render(subHead, [ledRoot])).toContain("ask your parent with ask_user (for: parent)");
    const head = render(ledRoot, []);
    expect(head).toContain("answer it with answer_child");
    expect(head).toContain("call reopen_child with a tag");
    expect(head).toContain("ask the user with ask_user");
    expect(head).not.toContain("for: parent");
  });

  it("tells only the HEAD that it marks the feature done (FR-L4)", () => {
    expect(render(ledRoot, [])).toContain("call mark_feature_done with the feature summary");
    expect(render(subHead, [ledRoot])).not.toContain("mark_feature_done");
  });

  it("says nothing in a driver-led feature", () => {
    const driverLed = { id: "root-0001", doc: doc({ repo }) };
    const text = render(leaf, [driverLed, subHead]);
    expect(text).not.toContain("for: parent");
    expect(text).not.toContain("for: user");
  });
});

describe("Improve root context (W13.7)", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("is undefined for a root that is not the Improve root", async () => {
    expect(await improveContext(doc({ repo }))).toBeUndefined();
  });

  it("names AGENTS.md when the repository has one", async () => {
    dir = await mkdtemp(join(tmpdir(), "canopy-improve-"));
    await writeFile(join(dir, "AGENTS.md"), "# rules\n");
    const improve = await improveContext(doc({ system: "improve", repo: { ...repo, path: dir } }));
    expect(improve).toEqual({ agentsPath: join(dir, "AGENTS.md") });
    const text = renderCanopyContext({
      thread: root,
      lineage: [],
      siblings: [],
      ...(improve === undefined ? {} : { improve }),
    });
    expect(text).toContain(
      `Improve: this repository is pi-canopy's own source code. Follow the project's rules in ${join(dir, "AGENTS.md")}.`,
    );
  });

  it("omits the rules path when the repository has no AGENTS.md", async () => {
    dir = await mkdtemp(join(tmpdir(), "canopy-improve-"));
    const improve = await improveContext(doc({ system: "improve", repo: { ...repo, path: dir } }));
    expect(improve).toEqual({ agentsPath: null });
    const text = renderCanopyContext({
      thread: root,
      lineage: [],
      siblings: [],
      ...(improve === undefined ? {} : { improve }),
    });
    expect(text).toContain("Improve: this repository is pi-canopy's own source code.\n");
  });
});
