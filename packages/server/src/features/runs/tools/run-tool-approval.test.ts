/**
 * `run` off the allowlist through a real harness: the call parks on `canopy.approval`, and the
 * user's answer runs the argv as given or blocks it.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { TaskGraph } from "@earendil-works/pi-durable";
import { approvalKey } from "@pi-canopy/shared/threads/approval";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApprovalSignal } from "../approvals/approval-gate";
import { createApprovalGrants } from "../approvals/approval-grants";
import { type ParkedCall, pendingApprovals } from "../approvals/approval-tracker";
import type { RunAllowlist } from "./argv-policy";
import { createDiscussHooks, createDiscussTools, type DiscussTarget } from "./discuss-tools";
import { createScratchWorktrees, type ScratchWorktrees } from "./scratch";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";
import { openToolHarness, resultText, type ToolHarness } from "./testing/tool-harness";

const ctx = BACKGROUND_CONTEXT;
const allowlist: RunAllowlist = { commands: [] };
const WRITE_FILE = ["node", "-e", "require('node:fs').writeFileSync('approved.txt', 'y')"];

let dir: string;
let repo: TempRepo;
let worktrees: ScratchWorktrees;
let tools: ToolHarness;
let scratchPath: string;
const grants = createApprovalGrants({ thread: () => ({ rootId: "root-1" }) });

beforeAll(async () => {
  dir = await tempDir("pi-canopy-run-approval-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("x", "keep me\n");
  const commit = repo.commit("initial");
  worktrees = createScratchWorktrees({ dataDir: join(dir, "data") });
  scratchPath = worktrees.pathFor({ rootId: "root-1", threadId: "thread-1" });
  const target: DiscussTarget = {
    repoPath: repo.path,
    commit,
    rootId: "root-1",
    threadId: "thread-1",
    allowlist,
  };
  const resolveTarget = async (): Promise<DiscussTarget> => target;
  tools = await openToolHarness({
    dir,
    tools: createDiscussTools({ resolveTarget, worktrees, grants }),
    hooks: createDiscussHooks(resolveTarget, grants),
  });
});

afterAll(async () => {
  await tools.close();
  await removeDir(dir);
});

/** The one call parked on an approval, once the task graph shows it. */
async function parkedCall(): Promise<ParkedCall> {
  let graph: TaskGraph | undefined;
  const observation = await tools.harness.observeTaskGraph(
    {
      advance: (call) => {
        if (call.kind === "value") graph = call.value;
      },
      end: () => undefined,
    },
    ctx,
  );
  try {
    return await vi.waitFor(
      () => {
        const parked = [...pendingApprovals(graph ?? observation.value).values()].flat();
        expect(parked).toHaveLength(1);
        const [only] = parked;
        if (only === undefined) throw new Error("no parked call");
        return only;
      },
      { timeout: 10_000 },
    );
  } finally {
    observation.detach();
  }
}

async function answer(parked: ParkedCall, approved: boolean): Promise<void> {
  const delivered = await tools.harness.signal(
    parked.task,
    ApprovalSignal,
    approvalKey(parked),
    { approved },
    ctx,
  );
  expect(delivered).toBe("delivered");
}

describe("run off the allowlist", () => {
  it("waits for approval, then runs the argv as given in the scratch worktree", async () => {
    const started = await tools.start("run", { argv: WRITE_FILE });
    const parked = await parkedCall();
    expect(parked).toMatchObject({
      tool: "run",
      reason: '"node" is not on the allowlist.',
      detail: `node -e "require('node:fs').writeFileSync('approved.txt', 'y')"`,
      // The card can offer "Always allow": the argv rides in the key the answer signals.
      argv: WRITE_FILE,
    });
    expect(existsSync(join(scratchPath, "approved.txt"))).toBe(false);

    await answer(parked, true);
    const result = await started.result();
    expect(resultText(result)).toContain("[exit code 0]");
    expect(result.isError).toBe(false);
    expect(existsSync(join(scratchPath, "approved.txt"))).toBe(true);
  });

  it("blocks a denied call without running it", async () => {
    const started = await tools.start("run", { argv: ["rm", "x"] });
    const parked = await parkedCall();
    await answer(parked, false);
    const result = await started.result();
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("The user denied this call");
    expect(existsSync(join(scratchPath, "x"))).toBe(true);
  });
});

describe("run under a tree grant", () => {
  it("runs an off-allowlist call without parking once the tree granted run", async () => {
    grants.grant({ threadId: "thread-1", tool: "run", grant: "15m" });
    const started = await tools.start("run", {
      argv: ["node", "-e", "require('node:fs').writeFileSync('granted.txt', 'y')"],
    });
    const result = await started.result();
    expect(resultText(result)).toContain("[exit code 0]");
    expect(existsSync(join(scratchPath, "granted.txt"))).toBe(true);
  });
});
