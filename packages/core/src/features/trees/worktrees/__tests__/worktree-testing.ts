/** A store, a temp git repo, a tree with a head and worktrees over them, for the worktree tests. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import { pino } from "pino";
import { openStore, type Store } from "@/features/store/store";
import { createReadmeRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createThreadRecords, type ThreadRecords } from "../../records/thread-records";
import { makeDeletable } from "../work-folder-files";
import { createWorktreeRecords, type WorktreeRecords } from "../worktree-records";
import { createWorktrees, type Worktrees } from "../worktrees";

export type WorktreeFixture = {
  readonly dir: string;
  readonly dataDir: string;
  readonly store: Store;
  readonly repo: TempRepo;
  readonly records: ThreadRecords;
  readonly worktreeRecords: WorktreeRecords;
  readonly worktrees: Worktrees;
  /** The test's clock; move it to change what `touch` and `ensure` record. */
  readonly clock: { now: number };
  readonly headId: string;
  readonly baseSha: string;
  close(): Promise<void>;
};

export async function createWorktreeFixture({
  setupOf,
  headMode = "build",
}: {
  setupOf?: (repoPath: string) => WorktreeSetup | undefined;
  headMode?: "discuss" | "build";
} = {}): Promise<WorktreeFixture> {
  const dir = await tempDir("pi-canopy-worktrees-");
  const dataDir = join(dir, "data");
  const store = await openStore({ path: join(dir, "canopy.sqlite") });
  const { repo, baseSha } = await createReadmeRepo(join(dir, "repo"));
  const clock = { now: Date.now() + 60_000 };
  const records = createThreadRecords({ store, now: () => clock.now });
  const worktreeRecords = createWorktreeRecords({ store });
  const worktrees = createWorktrees({
    records,
    worktrees: worktreeRecords,
    dataDir,
    setupOf,
    now: () => clock.now,
    log: pino({ level: "silent" }),
  });
  const headId = "t-head";
  records.createTree({
    tree: {
      harness: "pi",
      projectId: null,
      repo: { path: repo.path, baseBranch: "main", baseSha },
      title: "Port the trees",
    },
    head: { id: headId, title: "Port the trees", mode: headMode },
  });
  return {
    dir,
    dataDir,
    store,
    repo,
    records,
    worktreeRecords,
    worktrees,
    clock,
    headId,
    baseSha,
    close: async () => {
      store.close();
      // Files that a node handed over are in read-only folders.
      const shared = join(repo.path, ".pi/canopy/shared");
      if (existsSync(shared)) await makeDeletable(shared);
      await removeDir(dir);
    },
  };
}
