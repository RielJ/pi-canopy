/**
 * `POST /roots/:id/merge-feature` (FR-M3), `POST /roots/:id/cleanup` (FR-M4) and the
 * `merge_feature` / `cleanup_feature` tools through the live server's composition (F13): 404 on a
 * root that is not a feature root, 409 on a refusal, 500 on a git failure, and both tools run.
 */
import { execFileSync } from "node:child_process";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ApiErrorSchema,
  ListRootsResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import {
  CleanupFeatureResultSchema,
  MergeFeatureResultSchema,
} from "@pi-canopy/shared/feature-roots/feature-root";
import {
  CLEANUP_FEATURE_TOOL_NAME,
  MARK_FEATURE_DONE_TOOL_NAME,
  MERGE_FEATURE_TOOL_NAME,
} from "@pi-canopy/shared/threads/agent-tools";
import type { Task } from "@pi-canopy/shared/tasks/task";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { TaskDocs, TaskIndex } from "@/features/tasks/task-docs";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import {
  addBranch,
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  threadOf,
  waitIdle,
  writeThread,
} from "@/features/threads/views/testing/composed-server";

const FEATURE = "canopy/feat-login";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-feature-routes-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8" }).trim();
}

type Setup = { booted: ComposedServer; repoPath: string; rootId: string };

/**
 * A booted server, a project, and a root; `feature` makes it a feature root on {@link FEATURE}
 * with one completed node (`node: "open"` leaves it running, so Merge into base waits).
 */
async function setup({
  feature,
  branch = true,
  node = "completed",
}: {
  feature: boolean;
  branch?: boolean;
  node?: "completed" | "open";
}): Promise<Setup> {
  const booted = await bootComposed({ dir, provider });
  open.push(booted);
  const project = await addProject(booted, dir);
  const repoPath = project.repo.path;
  const rootId = await createRoot(booted, project);
  if (feature) {
    if (branch) {
      git(repoPath, ["branch", FEATURE]);
      git(repoPath, ["checkout", "-q", FEATURE]);
      await writeFile(join(repoPath, "login.txt"), "login\n");
      git(repoPath, ["add", "login.txt"]);
      git(repoPath, [
        "-c",
        "user.name=Agent",
        "-c",
        "user.email=agent@example.com",
        "commit",
        "--no-gpg-sign",
        "-q",
        "-m",
        "Add login",
      ]);
      git(repoPath, ["checkout", "-q", threadOf(booted, rootId).doc.repo?.baseBranch ?? "main"]);
    }
    await writeThread(booted, rootId, (row) => {
      row.featureOf = "driver";
      row.featureBranch = FEATURE;
    });
    const nodeId = await addBranch(booted, rootId, { title: "Login", mode: "build" });
    if (node === "completed") {
      await writeThread(booted, nodeId, (row) => {
        row.lifecycle = "completed";
      });
    }
  }
  return { booted, repoPath, rootId };
}

/**
 * A task `ownerId` (default: the root) took, as a tracker Start writes it. Answers the task's
 * `closed` on each call.
 */
async function seedTask(
  s: Setup,
  ownerId = s.rootId,
): Promise<() => Promise<Task["closed"] | undefined>> {
  const at = 1;
  const task: Task = {
    id: `task-${ownerId}`,
    projectId: threadOf(s.booted, s.rootId).doc.projectId ?? "p",
    slug: "login",
    title: "Login",
    body: "",
    kind: "feature",
    tags: [],
    blockedBy: [],
    takenBy: ownerId,
    threads: [ownerId],
    closed: null,
    filedBy: { kind: "user" },
    createdAt: at,
    updatedAt: at,
  };
  await s.booted.server.harness.commit(async (tx) => {
    const index = await tx.doc(TaskIndex);
    index.projects[task.projectId] = [...(index.projects[task.projectId] ?? []), task.id];
    await tx.doc(TaskDocs, task.id, task);
    const owner = await tx.doc(ThreadDocs, ownerId, threadOf(s.booted, ownerId).doc);
    owner.taskId = task.id;
  }, BACKGROUND_CONTEXT);
  return async () => {
    let closed: Task["closed"] | undefined;
    await s.booted.server.harness.commit(async (tx) => {
      closed = (await tx.doc(TaskDocs, task.id, null)).task?.closed;
    }, BACKGROUND_CONTEXT);
    return closed;
  };
}

const merge = ({ booted, rootId }: Setup) =>
  callApi(booted, "POST", `/roots/${rootId}/merge-feature`, { requestId: nextRequestId() });
const cleanup = ({ booted, rootId }: Setup) =>
  callApi(booted, "POST", `/roots/${rootId}/cleanup`, { requestId: nextRequestId() });

function errorOf(json: unknown) {
  return ApiErrorSchema.parse(json).error;
}

/** U8: Merge lands the feature as one squashed commit, never a merge commit. */
function expectSquashed(repoPath: string): void {
  expect(git(repoPath, ["log", "--merges", "--format=%s"])).toBe("");
  expect(git(repoPath, ["log", "--format=%s"]).split("\n")).toHaveLength(2);
}

describe(
  "POST /roots/:id/merge-feature and /roots/:id/cleanup (FR-M3, FR-M4)",
  {
    timeout: 30_000,
  },
  () => {
    it("answer 404 on a root that is not a feature root", async () => {
      const s = await setup({ feature: false });
      for (const res of [await merge(s), await cleanup(s)]) {
        expect(res.status).toBe(404);
        expect(errorOf(res.json).code).toBe("not_found");
      }
    });

    // F43: one of the two fields alone is not a feature root, for merge and for the row view.
    it.each([
      ["featureBranch", { featureBranch: FEATURE }],
      ["featureOf", { featureOf: "driver" }],
    ] as const)("answer 404 and show no feature on a HEAD with only %s", async (_field, fields) => {
      const s = await setup({ feature: false });
      await writeThread(s.booted, s.rootId, (row) => {
        Object.assign(row, fields);
      });
      for (const res of [await merge(s), await cleanup(s)]) expect(res.status).toBe(404);
      const rows = ListThreadsResponseSchema.parse(
        (await callApi(s.booted, "GET", "/threads")).json,
      );
      expect(rows.threads.find((t) => t.id === s.rootId)).not.toHaveProperty("feature");
    });

    it("merge answers 409 with the dirty files as data and leaves base where it was", async () => {
      const s = await setup({ feature: true });
      const before = git(s.repoPath, ["rev-parse", "HEAD"]);
      await writeFile(join(s.repoPath, "scratch.txt"), "wip\n");

      const res = await merge(s);
      expect(res.status).toBe(409);
      // F55: the web app lists `details.files`; the message does not name them again.
      expect(errorOf(res.json)).toEqual({
        code: "conflict",
        message: "Main checkout has uncommitted changes.",
        details: { files: ["scratch.txt"] },
      });
      expect(git(s.repoPath, ["rev-parse", "HEAD"])).toBe(before);
    });

    it("cleanup answers 409 before the feature is merged", async () => {
      const s = await setup({ feature: true });
      const res = await cleanup(s);
      expect(res.status).toBe(409);
      expect(errorOf(res.json).message).toBe("Merge the feature into base before cleaning up.");
    });

    it("merge answers 500 when the feature branch is gone", async () => {
      const s = await setup({ feature: true, branch: false });
      const res = await merge(s);
      expect(res.status).toBe(500);
      expect(errorOf(res.json)).toMatchObject({
        code: "internal",
        message: `Branch "${FEATURE}" does not exist.`,
      });
    });

    it("cleanup answers 500 when the repo is not a git repository", async () => {
      const s = await setup({ feature: true });
      const notRepo = join(dir, "not-a-repo");
      await mkdir(notRepo);
      await writeThread(s.booted, s.rootId, (row) => {
        row.mergeState = "merged";
        if (row.repo !== undefined) row.repo = { ...row.repo, path: notRepo };
      });

      const res = await cleanup(s);
      expect(res.status).toBe(500);
      expect(errorOf(res.json)).toMatchObject({
        code: "internal",
        message: expect.stringContaining("not a git repository"),
      });
    });

    it("merge then cleanup answer 200 and change base and branches", async () => {
      const s = await setup({ feature: true });
      const merged = await merge(s);
      expect(merged.status).toBe(200);
      expect(MergeFeatureResultSchema.parse(merged.json)).toMatchObject({ result: "merged" });
      expectSquashed(s.repoPath);

      const cleaned = await cleanup(s);
      expect(cleaned.status).toBe(200);
      expect(CleanupFeatureResultSchema.parse(cleaned.json)).toMatchObject({
        cleanup: "done",
        deletedBranches: expect.arrayContaining([FEATURE]),
      });
      expect(git(s.repoPath, ["branch", "--list", FEATURE])).toBe("");
    });

    it("the merge into base closes the task the root took, a refused merge does not (tree-roles FR-TK1)", async () => {
      const s = await setup({ feature: true });
      const closedOf = await seedTask(s);

      await writeFile(join(s.repoPath, "scratch.txt"), "wip\n");
      expect((await merge(s)).status).toBe(409);
      expect(await closedOf()).toBeNull();

      await rm(join(s.repoPath, "scratch.txt"));
      expect((await merge(s)).status).toBe(200);
      expect(await closedOf()).toBe("done");
    });

    it("an Improve feature's merge closes the driver's task too (tree-roles FR-TK3)", async () => {
      const s = await setup({ feature: true });
      const driverId = await addBranch(s.booted, s.rootId, { title: "Driver", mode: "discuss" });
      await writeThread(s.booted, driverId, (row) => {
        row.lifecycle = "completed";
      });
      await writeThread(s.booted, s.rootId, (row) => {
        row.featureOf = driverId;
      });
      const driverClosed = await seedTask(s, driverId);

      expect((await merge(s)).status).toBe(200);
      expect(await driverClosed()).toBe("done");
    });
  },
);

/** Answers the approval card the root's next parked call shows (tree-roles FR-T8). */
async function decide(s: Setup, approve: boolean, tool: string): Promise<void> {
  const projection = s.booted.threads.projection();
  const parkedFor = () => projection.runtime(s.rootId).approvals.find((a) => a.tool === tool);
  await vi.waitFor(() => expect(parkedFor()).toBeDefined(), { timeout: 10_000 });
  const parked = parkedFor()!;
  const res = await callApi(s.booted, "POST", `/threads/${s.rootId}/approvals`, {
    requestId: nextRequestId(),
    taskId: parked.taskId,
    approve,
  });
  expect(res.status).toBe(202);
}

const sendShip = (s: Setup) =>
  callApi(s.booted, "POST", `/threads/${s.rootId}/messages`, {
    requestId: nextRequestId(),
    text: "ship it",
    mode: "discuss",
  });

describe("merge_feature and cleanup_feature tools (FR-M3, FR-M4)", { timeout: 30_000 }, () => {
  it("merge_feature names the dirty files to the model when it refuses (F55)", async () => {
    const s = await setup({ feature: true });
    await writeFile(join(s.repoPath, "scratch.txt"), "wip\n");
    provider.enqueue(callTools(toolCall(MERGE_FEATURE_TOOL_NAME, {})), answer("refused"));
    expect((await sendShip(s)).status).toBe(202);
    await decide(s, true, MERGE_FEATURE_TOOL_NAME);
    await waitIdle(s.booted, provider, s.rootId);

    expect(toolResultTexts(provider.requests.at(-1)!)).toEqual([
      "Main checkout has uncommitted changes. Files: scratch.txt",
    ]);
  });

  it("merge the feature from the HEAD's conversation, then clean up", async () => {
    const s = await setup({ feature: true });
    provider.enqueue(
      callTools(toolCall(MERGE_FEATURE_TOOL_NAME, {})),
      callTools(toolCall(CLEANUP_FEATURE_TOOL_NAME, {})),
      answer("merged and cleaned"),
    );
    expect((await sendShip(s)).status).toBe(202);
    await decide(s, true, MERGE_FEATURE_TOOL_NAME);
    await decide(s, true, CLEANUP_FEATURE_TOOL_NAME);
    await waitIdle(s.booted, provider, s.rootId);

    const results = toolResultTexts(provider.requests.at(-1)!);
    expect(results).toEqual([
      expect.stringMatching(/^Merged into base at [0-9a-f]{40}\.$/),
      expect.stringMatching(/^Removed \d+ worktrees, deleted [1-9]\d* branches\.$/),
    ]);
    expectSquashed(s.repoPath);
    expect(git(s.repoPath, ["branch", "--list", FEATURE])).toBe("");
    await vi.waitFor(() =>
      expect(threadOf(s.booted, s.rootId).doc).toMatchObject({
        mergeState: "merged",
        cleanup: "done",
      }),
    );
  });

  it("refuses with no card while a node is not Done, naming it (tree-roles AC-8)", async () => {
    const s = await setup({ feature: true, node: "open" });
    provider.enqueue(callTools(toolCall(MERGE_FEATURE_TOOL_NAME, {})), answer("waiting"));
    expect((await sendShip(s)).status).toBe(202);
    await waitIdle(s.booted, provider, s.rootId);

    expect(toolResultTexts(provider.requests.at(-1)!)).toEqual([
      expect.stringMatching(/Not done: "Login"\.$/),
    ]);
    expect(s.booted.threads.projection().runtime(s.rootId).approvals).toEqual([]);
  });

  it("leaves base unchanged when the user denies the merge card (tree-roles AC-8)", async () => {
    const s = await setup({ feature: true });
    const base = git(s.repoPath, ["rev-parse", "HEAD"]);
    provider.enqueue(callTools(toolCall(MERGE_FEATURE_TOOL_NAME, {})), answer("not yet"));
    expect((await sendShip(s)).status).toBe(202);
    await decide(s, false, MERGE_FEATURE_TOOL_NAME);
    await waitIdle(s.booted, provider, s.rootId);

    expect(toolResultTexts(provider.requests.at(-1)!)).toEqual([
      expect.stringContaining("The user denied this call"),
    ]);
    expect(git(s.repoPath, ["rev-parse", "HEAD"])).toBe(base);
    expect(threadOf(s.booted, s.rootId).doc.mergeState ?? "none").toBe("none");
  });
});

describe("a HEAD-led feature done (thread-structure FR-L4, AC-B7)", { timeout: 30_000 }, () => {
  const SUMMARY = "1. Login shipped. 2. canopy/feat-login: abc1234 Add login. 3. None.";

  async function headLed(): Promise<Setup> {
    const s = await setup({ feature: true });
    await writeThread(s.booted, s.rootId, (row) => {
      row.lead = "head";
    });
    return s;
  }

  const send = (s: Setup, text: string) =>
    callApi(s.booted, "POST", `/threads/${s.rootId}/messages`, {
      requestId: nextRequestId(),
      text,
      mode: "discuss",
    });

  async function featureView(s: Setup) {
    const listed = await callApi(s.booted, "GET", "/roots");
    return ListRootsResponseSchema.parse(listed.json).roots.find((root) => root.id === s.rootId)
      ?.feature;
  }

  /** The HEAD's turn: it marks the feature done. */
  async function markDone(s: Setup): Promise<void> {
    provider.enqueue(
      callTools(toolCall(MARK_FEATURE_DONE_TOOL_NAME, { summary: SUMMARY })),
      answer("done"),
    );
    expect((await send(s, "wrap up")).status).toBe(202);
    await waitIdle(s.booted, provider, s.rootId);
  }

  it("the HEAD's merge_feature merges a HEAD-led feature whose nodes are all completed", async () => {
    const s = await headLed();
    provider.enqueue(callTools(toolCall(MERGE_FEATURE_TOOL_NAME, {})), answer("merged"));
    expect((await send(s, "Merge it.")).status).toBe(202);
    await decide(s, true, MERGE_FEATURE_TOOL_NAME);
    await waitIdle(s.booted, provider, s.rootId);

    expect(toolResultTexts(provider.requests.at(-1)!)[0]).toMatch(/^Merged/);
    expectSquashed(s.repoPath);
  });

  it("merge waits while a node is not completed, for the HEAD and for the click", async () => {
    const s = await setup({ feature: true, node: "open" });
    await writeThread(s.booted, s.rootId, (row) => {
      row.lead = "head";
    });
    provider.enqueue(callTools(toolCall(MERGE_FEATURE_TOOL_NAME, {})), answer("waiting"));
    expect((await send(s, "Merge it.")).status).toBe(202);
    await waitIdle(s.booted, provider, s.rootId);

    expect(toolResultTexts(provider.requests.at(-1)!)).toEqual([
      '0 of 1 node completed. Not done: "Login".',
    ]);
    const clicked = await merge(s);
    expect(clicked.status).toBe(409);
    expect(errorOf(clicked.json).message).toBe('0 of 1 node completed. Not done: "Login".');
    expect(await featureView(s)).toMatchObject({ progress: { done: 0, total: 1, needsYou: 0 } });
    expect(git(s.repoPath, ["log", "--format=%s"])).not.toContain(`Merge ${FEATURE}`);
  });

  it("marking done does not merge; the user's Merge into base does", async () => {
    const s = await headLed();
    const closedOf = await seedTask(s);
    await markDone(s);
    // Tree-roles FR-TK1: Done alone leaves the task open; the merge closes it.
    expect(await closedOf()).toBeNull();

    expect(toolResultTexts(provider.requests.at(-1)!)).toEqual([
      "The feature is marked done. The user confirms the merge or sends feedback.",
    ]);
    expect(git(s.repoPath, ["log", "--format=%s"])).not.toContain(`Merge ${FEATURE}`);
    await vi.waitFor(async () =>
      expect(await featureView(s)).toMatchObject({
        lead: "head",
        mergeState: "none",
        doneSummary: SUMMARY,
      }),
    );

    const merged = await merge(s);
    expect(merged.status).toBe(200);
    expect(MergeFeatureResultSchema.parse(merged.json)).toMatchObject({ result: "merged" });
    expectSquashed(s.repoPath);
    // U8: the squash commit's message is the tree-done summary.
    expect(git(s.repoPath, ["log", "-1", "--format=%B"])).toBe(SUMMARY);
    expect(await closedOf()).toBe("done");
  });

  it("feedback starts a HEAD turn and leaves the feature open", async () => {
    const s = await headLed();
    await markDone(s);
    await vi.waitFor(() => expect(threadOf(s.booted, s.rootId).doc.featureDone).toBeDefined());
    const turns = provider.requests.length;

    provider.enqueue(answer("on it"));
    expect((await send(s, "The login form needs a remember-me box.")).status).toBe(202);
    await waitIdle(s.booted, provider, s.rootId);

    expect(provider.requests.length).toBe(turns + 1);
    expect(threadOf(s.booted, s.rootId).doc.featureDone).toBeUndefined();
    expect((await featureView(s))?.doneSummary).toBeUndefined();
    expect(threadOf(s.booted, s.rootId).doc.mergeState ?? "none").toBe("none");
  });
});
