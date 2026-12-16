/**
 * Slice 42 (option1-rewrite.md): a whole pi tree on the live composition, with real pi hosts and
 * the scripted model in `@pi-canopy/host/testing/scripted-tree`. The HEAD proposes a build child
 * and a discuss child; the build child's guard card is answered after the node parked; the
 * discuss child moves into its own worktree to edit; both land on the feature branch and report;
 * the HEAD reports to the user and messages the neighbour tree; the tree grafts into main and
 * closes. A second test kills the host under a running node and sees it recover.
 */
import { readFile } from "node:fs/promises";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import {
  BUILD_BRIEF,
  CRASH_BRIEF,
  HEAD_REPORT,
  NEIGHBOUR_MESSAGE,
  NEIGHBOUR_TITLE,
  RECOVERED,
  TREE_BRIEF,
} from "@pi-canopy/host/testing/scripted-tree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import type { TestRepo } from "@/features/threads/testing";
import { bootPiTreeServer, type PiTreeServer } from "./pi-tree-server";

const FEATURE_BRANCH = "canopy/acceptance";
/** Pi hosts start, children run one after another, and a dead host's file lock goes stale (10 s). */
const SLOW = { timeout: 40_000, interval: 100 };

let dir: string;
let booted: PiTreeServer;
let repo: TestRepo;
let projectId: string;
let requests = 0;
const nextRequestId = () => RequestIdSchema.parse(`pi-tree-req-${(requests += 1)}`);

beforeEach(async () => {
  // Short root: host socket paths must stay under 104 bytes.
  dir = await tempDir("pt-");
  booted = await bootPiTreeServer(dir);
  repo = booted.repo;
  projectId = booted.projectId;
  repo.git("branch", FEATURE_BRANCH);
});

afterEach(async () => {
  await booted.server.close();
  await removeDir(dir);
});

const rows = () => booted.piTrees.rows();

function launch(title: string, brief?: string): string {
  return booted.piTrees.launch({
    projectId,
    title,
    ...(brief === undefined ? {} : { brief }),
    cwd: repo.path,
    role: "feature_head",
    git: {
      repoPath: repo.path,
      branch: FEATURE_BRANCH,
      mergeInto: "main",
      baseSha: repo.git("rev-parse", "main"),
    },
  }).head.id;
}

/** The node's pi session file as text: its prompts, tool calls and answers. */
async function session(nodeId: string): Promise<string> {
  const file = rows().node(nodeId)?.sessionFile;
  return file === undefined ? "" : readFile(file, "utf8");
}

function child(headId: string, title: string): string {
  const tree = rows().node(headId)?.treeId;
  const found =
    tree === undefined
      ? undefined
      : rows()
          .nodes(tree)
          .find((n) => n.title === title);
  if (found === undefined) throw new Error(`no child "${title}" yet`);
  return found.id;
}

describe("a pi tree end to end (slice 42)", () => {
  it("grows, builds, asks, edits, reports, messages, grafts and closes", async () => {
    const neighbour = launch(NEIGHBOUR_TITLE);
    const head = launch("Acceptance", TREE_BRIEF);

    // The build child hits the guard writing outside its worktree; its card outlives the hold.
    const build = await vi.waitFor(() => child(head, "Write a"), SLOW);
    const card = await vi.waitFor(() => {
      const [open] = booted.engine.cards().openFor(build);
      if (open === undefined) throw new Error("no card yet");
      return open;
    }, SLOW);
    expect(card.prompt.kind).toBe("approval");
    await vi.waitFor(
      async () => expect(await booted.piTrees.nodes().state(build)).toBe("closed"),
      SLOW,
    );

    const answered = await callApi(booted, "POST", `/cards/${card.id}/answer`, {
      requestId: nextRequestId(),
      answer: { kind: "approval", approve: false },
    });
    expect(answered).toMatchObject({ status: 200, json: { deliveredLive: false } });

    // Both children land on the feature branch: the discuss child after moving into a worktree.
    await vi.waitFor(() => {
      expect(repo.git("show", `${FEATURE_BRANCH}:a.txt`)).toBe("a");
      expect(repo.git("show", `${FEATURE_BRANCH}:b.txt`)).toBe("b");
    }, SLOW);
    const look = child(head, "Look");
    expect(rows().node(look)?.cwd).not.toBe(rows().node(head)?.cwd);
    expect(await session(look)).toContain("You are now in your own worktree");

    // The HEAD reports to the user and messages the neighbour tree's HEAD.
    await vi.waitFor(async () => {
      expect(await session(head)).toContain(HEAD_REPORT);
      expect(await session(neighbour)).toContain(NEIGHBOUR_MESSAGE);
    }, SLOW);
    await vi.waitFor(() => expect(rows().node(head)?.status).toBe("idle"), SLOW);

    const merged = await vi.waitFor(async () => {
      const res = await callApi(booted, "POST", `/roots/${head}/merge-feature`, {
        requestId: nextRequestId(),
      });
      expect(res.json).toMatchObject({ result: "merged" });
      return res;
    }, SLOW);
    expect(merged.status).toBe(200);
    expect(repo.git("show", "main:a.txt")).toBe("a");
    expect(repo.git("show", "main:b.txt")).toBe("b");

    const closed = await callApi(booted, "POST", `/threads/${head}/close-tree`, {
      requestId: nextRequestId(),
      outcome: "done",
    });
    expect(closed.status).toBe(200);
    for (const id of [head, build, look])
      expect(await booted.piTrees.nodes().state(id)).toBe("closed");
    expect(await session(build)).toContain(BUILD_BRIEF);
  }, 120_000);

  it("recovers a node whose host was killed mid-turn", async () => {
    const head = launch("Crash", CRASH_BRIEF);
    await vi.waitFor(() => expect(rows().node(head)?.status).toBe("running"), SLOW);
    const host = (await booted.engine.hosts()).hostFor(head);
    if (host === undefined) throw new Error("no host for the HEAD");

    process.kill(host.hello.pid, "SIGKILL");

    await vi.waitFor(async () => expect(await session(head)).toContain(RECOVERED), SLOW);
    expect(await session(head)).toContain("Your previous turn was interrupted");
  }, 90_000);
});
