import { rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { FinishResultSchema } from "@pi-canopy/shared/journal/finish";
import type { Plan } from "@pi-canopy/shared/threads/plan";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, tempDir } from "@/features/build/testing/git-fixture";
import { PlanDocs } from "@/features/plans/plan-docs";
import {
  openToolHarness,
  resultText,
  type ToolHarness,
} from "@/features/runs/tools/testing/tool-harness";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { git } from "@/features/threads/repo";
import { commitLeftovers, createFinishTool } from "./finish-tool";
import { JournalEntries, journalKey } from "./journal-store";

const ctx = BACKGROUND_CONTEXT;

const ARGS = {
  summary: "Added the parser",
  contracts: [{ name: "parse", path: "src/a/x.ts", signature: "(s: string) => Ast" }],
  verify: "pnpm test parser",
};

let dir: string | undefined;
let h: ToolHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

function threadDoc(fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "Parser",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...fields,
  });
}

async function setUp(
  fields: (input: { worktree: string; startSha: string }) => Partial<ThreadDoc>,
) {
  dir = await tempDir("finish-tool-");
  const repo = await createFixture(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  const startSha = repo.commit("init");
  await repo.write("src/a/x.ts", "export const x = 1;\n");
  repo.commit("parser");
  await repo.write("README.md", "hello again\n");
  await repo.write("src/b.ts", "export const b = 1;\n");
  h = await openToolHarness({ dir, tools: [createFinishTool()] });
  const threadId = String(h.conversation.id);
  const plan = {
    id: "p1",
    threadId: "1",
    toolCallId: "call-0",
    taskId: "task-0",
    state: "launched",
    branches: [
      {
        key: "b1",
        title: "Parser",
        brief: "Build it.",
        mode: "build",
        dependsOn: [],
        tags: [],
        owns: ["src/a"],
      },
    ],
    launched: { requestId: "r1", threadIds: { b1: threadId } },
    createdAt: 1,
    updatedAt: 1,
  } satisfies Plan;
  const doc = threadDoc(fields({ worktree: repo.path, startSha }));
  await h.harness.commit(async (tx) => {
    await tx.doc(ThreadDocs, threadId, doc);
    await tx.doc(PlanDocs, plan.id, { plan });
  }, ctx);
  return { h, threadId };
}

const build = ({ worktree, startSha }: { worktree: string; startSha: string }) => ({
  branch: "canopy/parser",
  worktree,
  startSha,
});

describe("finish", () => {
  it("stores the note in the journal and as the summary, and leaves the node active", async () => {
    const { h, threadId } = await setUp((repo) => ({ build: build(repo), planId: "p1" }));
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(false);
    const { note } = FinishResultSchema.parse(result.details);
    expect(note.filesChanged).toEqual(["README.md", "src/a/x.ts", "src/b.ts"]);
    expect(note.filesOutsideOwns).toEqual(["README.md", "src/b.ts"]);
    expect(note.contracts).toEqual([{ ...ARGS.contracts[0], version: 1 }]);
    expect(resultText(result)).toContain("outside the paths you own: README.md, src/b.ts");
    expect(resultText(result)).toContain("Your uncommitted changes were committed.");

    const entry = await h.harness.snapshot(
      JournalEntries,
      journalKey("1", `note/${threadId}/call-1`),
      ctx,
    );
    expect(entry).toMatchObject({ type: "note", rootId: "1", nodeId: threadId, note });
    const row = ThreadDocSchema.parse(await h.harness.snapshot(ThreadDocs, threadId, ctx));
    expect(row.lifecycle).toBe("active");
    expect(row.summary).toContain("Added the parser");
    expect(row.summary).toContain("Verify: pnpm test parser");
    const worktree = row.build?.worktree ?? "";
    expect(await git(worktree, ["status", "--porcelain"])).toEqual({ kind: "ok", stdout: "" });
    const subject = await git(worktree, ["log", "-1", "--format=%s"]);
    expect(subject).toEqual({ kind: "ok", stdout: "Uncommitted changes at finish" });
  });

  it("counts nothing as outside for a thread no plan created", async () => {
    const { h } = await setUp((repo) => ({ build: build(repo) }));
    const { note } = FinishResultSchema.parse((await h.call("finish", ARGS)).details);
    expect(note.filesOutsideOwns).toEqual([]);
  });

  it("refuses in a discuss node", async () => {
    const { h, threadId } = await setUp(() => ({ mode: "discuss" }));
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe("finish works only in a Build node.");
    const row = ThreadDocSchema.parse(await h.harness.snapshot(ThreadDocs, threadId, ctx));
    expect(row.summary).toBeNull();
  });
});

describe("commitLeftovers", () => {
  it("refuses while a merge has unresolved files", async () => {
    const calls: string[][] = [];
    const result = await commitLeftovers({ worktree: "/w", summary: "s" }, async (_cwd, args) => {
      calls.push([...args]);
      return { kind: "ok", stdout: "UU src/a.ts\n M src/b.ts" };
    });
    expect(result.kind).toBe("failed");
    expect(calls).toEqual([["status", "--porcelain"]]);
  });

  it("does nothing in a clean worktree", async () => {
    const result = await commitLeftovers({ worktree: "/w", summary: "s" }, async () => ({
      kind: "ok",
      stdout: "",
    }));
    expect(result).toEqual({ kind: "clean" });
  });
});
