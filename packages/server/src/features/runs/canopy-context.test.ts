/**
 * `canopy_context` text (FR-19): short ids on every named thread (W12.5), dependencies, and the
 * Improve line (W13.7). The section wiring is covered by `runs.test.ts` and `propose-runs.test.ts`.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createChangedFiles, createOwnSource, renderCanopyContext } from "./canopy-context";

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
    expect(text).toContain(
      'Thread "Fork" (thread:fork-a). Repository /repo, base branch main at abc123.',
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

  it("hands a Done blocker's note in place of its summary (C3)", () => {
    const text = renderCanopyContext({
      thread: fork,
      lineage: [root],
      dependencies: [
        {
          id: "dep-bbbb",
          doc: doc({ title: "Dep", lifecycle: "completed", summary: "Added the API." }),
          note: {
            summary: "Added the API.",
            filesChanged: ["src/api.ts"],
            filesOutsideOwns: [],
            contracts: [
              { name: "getUser", path: "src/api.ts", signature: "(id) => User", version: 1 },
            ],
            decisions: [{ decision: "REST", reason: "simpler" }],
            gaps: [],
            verify: "pnpm test api",
          },
        },
      ],
      siblings: [],
      shortId,
    });
    expect(text).toContain(
      [
        'Handoff from "Dep":',
        "- Note: Added the API.",
        "  contract getUser (src/api.ts): (id) => User",
        "  decided REST, because simpler",
        "  verify: pnpm test api",
      ].join("\n"),
    );
    expect(text).not.toContain("- Summary:");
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
    expect(text).toContain("see branch pi-canopy/x at its latest commit");
    expect(text).toContain("uncommitted changes in the build worktree are not visible.");
    expect(text).toContain("sends their message with Build, not Send");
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
      expect(text).not.toContain("the base branch main at its latest commit");
      // HEAD verifies the merged work itself instead of proposing a verification thread.
      expect(text).toContain("other commands wait for the user's approval");
    }
    const unlaunched = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId });
    expect(unlaunched).toContain("see the base branch main at its latest commit");
  });

  it("tells a discuss node under a build node that it reads the parent's build branch (FR-P1)", () => {
    const head = {
      id: "root-0001",
      doc: doc({ repo, featureOf: "driver", featureBranch: "canopy/stale" }),
    };
    const build = { branch: "canopy/stale-api", worktree: "/wt", startSha: "s0" };
    const builder = { id: "fork-0002", doc: doc({ mode: "build", build }) };
    const text = renderCanopyContext({
      thread: { id: "fork-0003", doc: doc({}) },
      lineage: [head, builder],
      siblings: [],
      shortId,
    });
    expect(text).toContain(
      "see branch canopy/stale-api of your parent build node at its latest commit",
    );
    expect(text).not.toContain("see the feature branch");
  });

  it("tells discuss threads how outside reads work, and build threads nothing about them", () => {
    const discuss = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId });
    expect(discuss).toContain("A path starting with / or ~/");
    expect(discuss).toContain("the user approves its folder");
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
      expect(text).toContain("whose first line answers the question or states the outcome");
      expect(text).toContain("give each topic its own ## heading named for it");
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
    expect(build).toContain("Run the tests that cover your change");
    expect(build).toContain("shared pi-check ledger");
    expect(build).toContain("pass force: true");
    expect(build).toContain("Never rerun passing tests to look for flakiness");
    const discuss = renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId });
    expect(discuss).not.toContain("flakiness");
  });
  it("tells a Discuss node with edit tools that small fixes are its own (FR-P8)", () => {
    const line = "You may make a small fix directly with write, edit and bash";
    const base = { lineage: [], siblings: [], shortId } as const;
    expect(renderCanopyContext({ ...base, thread: root })).toContain(line);
    expect(renderCanopyContext({ ...base, thread: root, tools: "build" })).not.toContain(line);
    const noRepo = { ...root, doc: { ...root.doc, repo: undefined } };
    expect(renderCanopyContext({ ...base, thread: noRepo })).not.toContain(line);
    const improve = { ...root, doc: { ...root.doc, system: "improve" as const } };
    expect(renderCanopyContext({ ...base, thread: improve })).not.toContain(line);
  });

  it("says finish runs accept commands only to a node whose plan has them (FR-P6)", () => {
    const base = { thread: root, lineage: [], siblings: [], shortId, tools: "build" } as const;
    expect(renderCanopyContext({ ...base, accept: true })).toContain(
      "finish runs your plan's accept commands",
    );
    expect(renderCanopyContext(base)).not.toContain("accept commands");
  });
  it("tells a feature tree's Build node that finish merges the tree branch first (U4a)", () => {
    const head = {
      id: "root-0001",
      doc: doc({ repo, featureOf: "driver", featureBranch: "canopy/feat" }),
    };
    const node = { ...fork, doc: { ...fork.doc, kind: "fork" as const } };
    const inTree = renderCanopyContext({
      thread: node,
      lineage: [head],
      siblings: [],
      shortId,
      tools: "build",
    });
    expect(inTree).toContain("finish first merges the tree branch's latest commit");
    expect(inTree).toContain("call tree_sync");
    // I12: the feature root building in place has no tree branch to merge, and no tree_sync.
    const inPlace = renderCanopyContext({
      thread: head,
      lineage: [],
      siblings: [],
      shortId,
      tools: "build",
    });
    expect(inPlace).not.toContain("tree_sync");
    const plain = renderCanopyContext({
      thread: root,
      lineage: [],
      siblings: [],
      shortId,
      tools: "build",
    });
    expect(plain).not.toContain("merges the tree branch");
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
      ownSource: true,
      driver: { featureRoot: undefined },
    });
    expect(text).not.toContain("Lineage:");
    expect(text).not.toContain('"Improve"');
    expect(text).not.toContain("Fork-group siblings");
    expect(text).toContain(
      'Thread "Dark mode" (thread:fork-a): an Improve discussion on repository /repo, base branch main at its latest commit.',
    );
    // The Improve root's baseSha is from when the project was made; the branch has moved since.
    expect(text).not.toContain("abc123");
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

  it("judges against the brief when a UI-card launch left no handoff doc (tree-roles I11)", () => {
    const cardRoot = { ...ledRoot, doc: { ...ledRoot.doc, handoff: undefined } };
    const head = render(cardRoot, []);
    expect(head).toContain("judge it against its brief");
    expect(head).toContain("once its results meet your brief");
    expect(head).not.toContain("acceptance bar;");
    const barred = render(ledRoot, []);
    expect(barred).toContain("judge it against the acceptance bar");
    expect(barred).toContain("once its results meet the acceptance bar");
  });
});

describe("question routing lines (thread-structure FR-E1, FR-E2)", () => {
  const ledRoot = { id: "root-0001", doc: doc({ repo, lead: "head" }) };
  const subHead = {
    id: "fork-aaaa",
    doc: doc({
      kind: "fork",
      title: "UI area",
      parentId: "root-0001",
      mode: "discuss",
      planId: "plan-1",
    }),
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
    expect(text).toContain("then ask({ to, kind, question })");
    expect(text).toContain('Ask the user (to: "you") about: the brand palette.');
    expect(text).toContain("answer it with reply({ askId, answer })");
    expect(text).not.toContain("answer_child");
    // Tree-roles FR-P7: ask_user is named only to say questions go through ask.
    expect(text).toContain(
      "Use ask for questions to the tree. Use ask_user only for a question the user must answer.",
    );
    expect(text).not.toContain("reopen_child");
    expect(text).not.toContain("list_nodes");
  });

  it("names ask_user only in a HEAD-led tree (tree-roles FR-P7)", () => {
    const plain = { ...root, doc: { ...root.doc, repo: undefined } };
    expect(
      renderCanopyContext({ thread: plain, lineage: [], siblings: [], shortId }),
    ).not.toContain("ask_user");
  });

  it("tells a sub-head to answer children and pass up; the HEAD passes to the user", () => {
    expect(render(subHead, [ledRoot])).toContain('ask your parent (ask with to: "parent") first');
    const head = render(ledRoot, []);
    expect(head).toContain("answer it with reply({ askId, answer })");
    expect(head).toContain("call reopen_child with a tag");
    expect(head).toContain("list_nodes, then remove_node, move_node or update_node");
    // A child that needs files outside its owns gets them; it is not replaced by a new node.
    expect(head).toContain("add them with update_node({ threadId, owns })");
    expect(render(leaf, [ledRoot, subHead])).not.toContain("update_node({ threadId, owns })");
    expect(head).toContain('ask the user (ask with to: "you") first');
    expect(head).not.toContain('to: "parent"');
  });

  it("gives a helper no judging or plan-editing lines (tree-roles I22)", () => {
    const helper = {
      id: "fork-dddd",
      doc: doc({ kind: "fork", title: "Ad hoc", parentId: "root-0001", mode: "discuss" }),
    };
    const text = render(helper, [ledRoot]);
    expect(text).toContain("answer it with reply({ askId, answer })");
    expect(text).not.toContain("reopen_child");
    expect(text).not.toContain("list_nodes");
  });

  it("tells only the HEAD that it marks the feature done (FR-L4)", () => {
    expect(render(ledRoot, [])).toContain("call mark_feature_done with the feature summary");
    expect(render(subHead, [ledRoot])).not.toContain("mark_feature_done");
  });

  it("says nothing in a driver-led feature", () => {
    const driverLed = { id: "root-0001", doc: doc({ repo }) };
    const text = render(leaf, [driverLed, subHead]);
    expect(text).not.toContain("ask({ to");
    expect(text).not.toContain("reply({ askId");
    const roster = [{ id: "fork-cccc", title: "Docs", owns: [] }];
    expect(
      renderCanopyContext({ thread: leaf, lineage: [driverLed, subHead], siblings: [], roster }),
    ).not.toContain("Tree roster");
  });

  it("shows a HEAD its driver and the driver's other trees, with what each waits for", () => {
    const roster = [
      { id: "fork-aaaa", title: "UI area", owns: [] },
      { id: "drv-0001", title: "Driver", owns: [], scope: "driver" as const },
      { id: "head-0002", title: "API", owns: [], scope: "tree" as const, waitsOn: ["Auth"] },
    ];
    const text = renderCanopyContext({
      thread: ledRoot,
      lineage: [],
      siblings: [],
      shortId,
      roster,
    });
    expect(text).toContain(`- "UI area" (thread:${shortId("fork-aaaa")})`);
    expect(text).not.toContain(`thread:${shortId("drv-0001")}`);
    expect(text).toContain(
      [
        'Your driver: "Driver". Reach it with to: "driver": send to report, ask when you need a decision.',
        "Related trees of your driver (send and ask reach their HEADs, not their nodes):",
        `- "API" (thread:${shortId("head-0002")}, waits for "Auth")`,
      ].join("\n"),
    );
  });

  it("lists the tree roster with owns, capped, in a HEAD-led tree (C5a)", () => {
    const roster = [
      { id: "fork-aaaa", title: "UI area", owns: [] },
      { id: "fork-cccc", title: "Docs", owns: ["docs/", "README.md"] },
    ];
    const text = renderCanopyContext({
      thread: leaf,
      lineage: [ledRoot, subHead],
      siblings: [],
      shortId,
      roster,
    });
    expect(text).toContain(
      [
        "Tree roster (ask and send take these ids):",
        `- "UI area" (thread:${shortId("fork-aaaa")})`,
        `- "Docs" (thread:${shortId("fork-cccc")}, owns docs/, README.md)`,
      ].join("\n"),
    );
    const many = Array.from({ length: 45 }, (_, i) => ({ id: `n-${i}`, title: `N${i}`, owns: [] }));
    const capped = renderCanopyContext({
      thread: leaf,
      lineage: [ledRoot],
      siblings: [],
      roster: many,
    });
    expect(capped).toContain("- and 5 more; tree_recall finds them.");
    expect(capped).not.toContain('"N40"');
    // U7: only the HEAD routes the user's feedback; a node below it does not.
    expect(text).not.toContain("send each part to its owner");
    const head = renderCanopyContext({ thread: ledRoot, lineage: [], siblings: [], roster });
    expect(head).toContain(
      "When the user gives feedback on the nodes' work, split it by the paths each node owns",
    );
  });
});

describe("Improve root context (W13.7)", () => {
  it("says the repository is pi-canopy's own source, and nothing by default", () => {
    const improve = renderCanopyContext({
      thread: root,
      lineage: [],
      siblings: [],
      ownSource: true,
    });
    expect(improve).toContain("This repository is pi-canopy's own source code.");
    const plain = renderCanopyContext({ thread: root, lineage: [], siblings: [] });
    expect(plain).not.toContain("pi-canopy's own source");
  });
});

describe("prompt review fixes", () => {
  it("names no internal thread kind and no extension tool by name", () => {
    for (const tools of ["discuss", "build"] as const) {
      const text = renderCanopyContext({ thread: fork, lineage: [root], siblings: [], tools });
      expect(text).not.toContain("Thread kind");
      expect(text).not.toMatch(/ffgrep|fffind/);
    }
  });

  it("calls the root of a head-led feature its HEAD, and a plain chat nothing", () => {
    const ledRoot = { id: "root-0001", doc: doc({ repo, lead: "head" }) };
    expect(renderCanopyContext({ thread: ledRoot, lineage: [], siblings: [], shortId })).toContain(
      'Thread "Root" (thread:root), the HEAD of this feature.',
    );
    expect(renderCanopyContext({ thread: root, lineage: [], siblings: [], shortId })).toContain(
      'Thread "Root" (thread:root). Repository',
    );
  });

  it("never points a build node at a handoff doc it cannot see", () => {
    const ledRoot = { id: "root-0001", doc: doc({ repo, lead: "head" }) };
    const leaf = {
      id: "fork-bbbb",
      doc: doc({ kind: "fork", parentId: "root-0001", mode: "build" }),
    };
    for (const tools of ["discuss", "build"] as const) {
      const text = renderCanopyContext({ thread: leaf, lineage: [ledRoot], siblings: [], tools });
      expect(text).not.toContain("handoff doc");
    }
  });
});

describe("createOwnSource (tree-roles FR-P1)", () => {
  it("is true only for a repository whose package.json is named pi-canopy", async () => {
    const dir = await mkdtemp(join(tmpdir(), "own-source-"));
    try {
      const own = join(dir, "own");
      const other = join(dir, "other");
      const broken = join(dir, "broken");
      for (const [path, text] of [
        [own, JSON.stringify({ name: "pi-canopy" })],
        [other, JSON.stringify({ name: "web-shop" })],
        [broken, "{"],
      ] as const) {
        await mkdir(path);
        await writeFile(join(path, "package.json"), text);
      }
      const ownSource = createOwnSource();
      expect(await ownSource(own)).toBe(true);
      expect(await ownSource(other)).toBe(false);
      expect(await ownSource(broken)).toBe(false);
      expect(await ownSource(join(dir, "missing"))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
