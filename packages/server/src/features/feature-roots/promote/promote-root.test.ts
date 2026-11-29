import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import { threadRole } from "@pi-canopy/shared/threads/thread-role";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import { createRootService } from "@/features/threads/roots";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { createRootPromoter, type RootPromoter } from "./promote-root";

const ctx = BACKGROUND_CONTEXT;
const git = promisify(execFile);
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-promote-")));
  repo = await createTestRepo(join(dir, "repo"));
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

type Setup = {
  threads: ThreadsFeature;
  promote: RootPromoter;
  root: (title: string, withRepo?: boolean) => Promise<string>;
  edit: (threadId: string, patch: (row: ThreadDoc) => void) => Promise<void>;
};

async function setup(): Promise<Setup> {
  const threads = createThreadsFeature();
  const server = await bootTestServer({ dir, features: [modelsFeature, threads] });
  open.push(server);
  const projection = threads.projection();
  await projection.ready();
  const roots = createRootService({ harness: server.harness, projection, context: ctx });
  let n = 0;
  return {
    threads,
    promote: createRootPromoter({ harness: server.harness, projection, context: ctx }),
    async root(title, withRepo = true) {
      n += 1;
      const created = await roots.createRoot({
        requestId: RequestIdSchema.parse(`root-${n}`),
        title,
        repoPath: repo.path,
      });
      if (created.kind === "repo_invalid" || created.kind === "task_refused") {
        throw new Error(created.message);
      }
      const rootId = created.rootId;
      if (!withRepo) {
        // A root with no repository, as a chat with no project folder has.
        const current = projection.thread(rootId)!.doc;
        await server.harness.commit(async (tx) => {
          const row = await tx.doc(ThreadDocs, rootId, current);
          delete row.repo;
        }, ctx);
      }
      return rootId;
    },
    async edit(threadId, patch) {
      const current = projection.thread(threadId)!.doc;
      await server.harness.commit(async (tx) => {
        patch(await tx.doc(ThreadDocs, threadId, current));
      }, ctx);
    },
  };
}

async function branchExists(name: string): Promise<boolean> {
  try {
    await git("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], {
      cwd: repo.path,
    });
    return true;
  } catch {
    return false;
  }
}

describe("createRootPromoter (tree-roles FR-R2 to FR-R5)", () => {
  it("makes a plain root with a repository HEAD-led on a new feature branch", async () => {
    const s = await setup();
    const rootId = await s.root("Fix login");
    const doc = () => s.threads.projection().thread(rootId)!.doc;
    const lookup = (id: string) => s.threads.projection().thread(id)?.doc;
    const base = doc().repo!.baseBranch;
    expect(threadRole(doc(), lookup)).toBe("plain_root");

    const result = await s.promote(rootId);

    expect(result).toEqual({ kind: "promoted", featureBranch: "canopy/feat-fix-login" });
    expect(await branchExists("canopy/feat-fix-login")).toBe(true);
    expect(doc().lead).toBe("head");
    expect(doc().featureBranch).toBe("canopy/feat-fix-login");
    expect(doc().featureBase).toBe(base);
    expect(doc().repo?.baseBranch).toBe("canopy/feat-fix-login");
    expect(doc().budget).toBeDefined();
    expect(threadRole(doc(), lookup)).toBe("feature_head");
  });

  it("is idempotent: a second call, or two at once, promote once", async () => {
    const s = await setup();
    const rootId = await s.root("Fix login");
    const [a, b] = await Promise.all([s.promote(rootId), s.promote(rootId)]);
    expect([a.kind, b.kind].sort()).toEqual(["promoted", "unchanged"]);
    expect(await s.promote(rootId)).toEqual({ kind: "unchanged" });
    expect(await branchExists("canopy/feat-fix-login-2")).toBe(false);
  });

  it("gives two roots with one title two branches", async () => {
    const s = await setup();
    const first = await s.root("Fix login");
    const second = await s.root("Fix login");
    await Promise.all([s.promote(first), s.promote(second)]);
    const branches = [first, second].map(
      (id) => s.threads.projection().thread(id)!.doc.featureBranch,
    );
    expect(branches.sort()).toEqual(["canopy/feat-fix-login", "canopy/feat-fix-login-2"]);
  });

  it("never promotes a root without a repository (FR-R4)", async () => {
    const s = await setup();
    const rootId = await s.root("Just talk", false);
    expect(await s.promote(rootId)).toEqual({ kind: "unchanged" });
    expect(s.threads.projection().thread(rootId)!.doc.lead).toBeUndefined();
  });

  it("never promotes a chained root, so its chain keeps one worktree (FR-R2a)", async () => {
    const s = await setup();
    const rootId = await s.root("Chain one");
    await s.edit(rootId, (row) => {
      row.chain = { firstId: rootId, index: 0, length: 2 };
    });
    expect(await s.promote(rootId)).toEqual({ kind: "unchanged" });
    expect(s.threads.projection().thread(rootId)!.doc.lead).toBeUndefined();
    expect(await branchExists("canopy/feat-chain-one")).toBe(false);
  });
});
