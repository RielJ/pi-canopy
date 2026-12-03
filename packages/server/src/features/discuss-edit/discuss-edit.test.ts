/**
 * Tree-roles AC (FR-DE1..FR-DE7): a plain root in Discuss mode writes a file. The first edit
 * promotes the root, creates the root's edit worktree on its feature branch, and later reads see
 * the edit. A Discuss branch's edits land on the feature branch when its run ends; failed checks
 * get one automatic turn, then the node needs you. Runs on the production composition.
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CANOPY_NOTICE_KIND,
  CanopyNoticeDataSchema,
} from "@pi-canopy/shared/threads/transcript-entries";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addBranch,
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  threadOf,
  waitIdle,
} from "@/features/threads/views/testing/composed-server";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let provider: ScriptedProvider;
let booted: ComposedServer;
let repoPath: string;
let rootId: string;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-discuss-edit-");
  provider = createScriptedProvider();
  booted = await bootComposed({ dir, provider });
  const project = await addProject(booted, dir);
  repoPath = project.repo.path;
  rootId = await createRoot(booted, project);
}, 60_000);

afterAll(async () => {
  await booted.server.close();
  await removeDir(dir);
});

async function turn(content: string, threadId = rootId): Promise<void> {
  const conversation = await booted.server.harness.conversation(
    threadOf(booted, threadId).conversationId,
    ctx,
  );
  if (conversation === undefined) throw new Error("no conversation");
  const submission = await conversation.submit({ type: "input", content }, ctx);
  await submission.wait(ctx);
}

/** A landing runs git in a background task after the run ends; under a full suite it takes over 1 s. */
const LANDING = { timeout: 15_000, interval: 100 };

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

/** The HEAD writes `path` in a Discuss turn; its edits land in place (FR-R6). */
async function headWrites(path: string, json: unknown): Promise<void> {
  const content = JSON.stringify(json);
  provider.enqueue(callTools(toolCall("write", { path, content })));
  provider.enqueue(answer("done"));
  await turn(`write ${path}`);
  const feature = threadOf(booted, rootId).doc.featureBranch;
  await vi.waitFor(
    () => expect(git(repoPath, "show", `${feature}:${path}`)).toBe(content),
    LANDING,
  );
}

async function noticeTexts(threadId: string): Promise<string[]> {
  const conversation = await booted.server.harness.conversation(
    threadOf(booted, threadId).conversationId,
    ctx,
  );
  if (conversation === undefined) throw new Error("no conversation");
  const list = await conversation.entries({ order: "ascending" }, 500, undefined, ctx);
  return list.items
    .filter((entry) => entry.kind === CANOPY_NOTICE_KIND)
    .map((entry) => CanopyNoticeDataSchema.parse(entry.data))
    .flatMap((data) => (data.cause === "edit_landing" ? [data.text] : []));
}

describe("Discuss edits on a plain root", () => {
  it("promotes the root, edits in a worktree on the feature branch, and reads the edit", async () => {
    const start = provider.requests.length;
    provider.enqueue(
      callTools(toolCall("write", { path: "notes.md", content: "hello from discuss\n" })),
    );
    provider.enqueue(callTools(toolCall("read", { path: "notes.md" })));
    provider.enqueue(answer("done"));
    await turn("write a note");

    const doc = threadOf(booted, rootId).doc;
    expect(doc.featureBranch).toBeDefined();
    const edit = doc.discussEdit;
    expect(edit?.branch).toBe(doc.featureBranch);
    if (edit === undefined) throw new Error("no edit record");
    expect(await readFile(join(edit.worktree, "notes.md"), "utf8")).toBe("hello from discuss\n");
    // The user's checkout is untouched.
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: repoPath }).toString()).toBe("");

    const last = provider.requests.at(-1);
    if (last === undefined || provider.requests.length <= start) throw new Error("no request");
    const results = toolResultTexts(last);
    expect(results.at(-1)).toContain("hello from discuss");
  }, 60_000);

  it("keeps no turn cap on later Discuss sends once the node edits (FR-DE3)", async () => {
    provider.enqueue(answer("ok"));
    const sent = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
      requestId: nextRequestId(),
      text: "anything else?",
      mode: "discuss",
    });
    expect(sent.status).toBe(202);
    await waitIdle(booted, provider, rootId);
    const conversation = await booted.server.harness.conversation(
      threadOf(booted, rootId).conversationId,
      ctx,
    );
    expect((await conversation?.agent(ctx))?.maxTurns).toBeUndefined();
  }, 60_000);

  it("runs bash in the edit worktree and blocks git push", async () => {
    const edit = threadOf(booted, rootId).doc.discussEdit;
    if (edit === undefined) throw new Error("no edit record");
    provider.enqueue(callTools(toolCall("bash", { command: "pwd" })));
    provider.enqueue(callTools(toolCall("bash", { command: "git push origin HEAD" })));
    provider.enqueue(answer("done"));
    await turn("where are you");

    const last = provider.requests.at(-1);
    if (last === undefined) throw new Error("no request");
    const results = toolResultTexts(last);
    expect(results.at(-2)?.trim()).toContain(edit.worktree.split("/").at(-1));
    expect(results.at(-1)).toMatch(/push/i);
    expect(threadOf(booted, rootId).doc.discussEdit).toEqual(edit);
  }, 60_000);

  it("commits the HEAD's edits on its feature branch when its run ends", async () => {
    const edit = threadOf(booted, rootId).doc.discussEdit;
    if (edit === undefined) throw new Error("no edit record");
    await vi.waitFor(() => {
      expect(git(edit.worktree, "status", "--porcelain")).toBe("");
      expect(git(repoPath, "show", `${edit.branch}:notes.md`)).toBe("hello from discuss");
    }, LANDING);
  }, 60_000);

  it("lands a Discuss branch's edits on the feature branch when its run ends", async () => {
    const branchId = await addBranch(booted, rootId, { title: "Child", mode: "discuss" });
    provider.enqueue(
      callTools(toolCall("write", { path: "child.md", content: "from the child\n" })),
    );
    provider.enqueue(answer("done"));
    await turn("write a child note", branchId);
    await waitIdle(booted, provider, branchId);

    const feature = threadOf(booted, rootId).doc.featureBranch;
    if (feature === undefined) throw new Error("no feature branch");
    const edit = threadOf(booted, branchId).doc.discussEdit;
    expect(edit?.target).toBe(feature);
    expect(edit?.branch).not.toBe(feature);
    await vi.waitFor(async () => {
      expect(git(repoPath, "show", `${feature}:child.md`)).toBe("from the child");
      expect((await noticeTexts(branchId)).at(-1)).toMatch(/landed on .* No quick checks ran/);
    }, LANDING);
    // The HEAD's worktree holds the feature branch and moved with the landing (O2).
    const headWorktree = threadOf(booted, rootId).doc.discussEdit?.worktree;
    if (headWorktree === undefined) throw new Error("no HEAD worktree");
    expect(await readFile(join(headWorktree, "child.md"), "utf8")).toBe("from the child\n");
  }, 60_000);

  it("notes once when the edits grow past a small fix (FR-DE8)", async () => {
    const branchId = await addBranch(booted, rootId, { title: "Growing", mode: "discuss" });
    const big = Array.from({ length: 250 }, (_, i) => `line ${i}`).join("\n");
    provider.enqueue(callTools(toolCall("write", { path: "small.md", content: "small\n" })));
    provider.enqueue(callTools(toolCall("write", { path: "big.md", content: `${big}\n` })));
    provider.enqueue(callTools(toolCall("write", { path: "more.md", content: "more\n" })));
    provider.enqueue(answer("done"));
    await turn("write three files", branchId);
    await waitIdle(booted, provider, branchId);

    const last = provider.requests.at(-1);
    if (last === undefined) throw new Error("no request");
    const results = toolResultTexts(last);
    const noted = results.map((text) => text.includes("growing past a small fix"));
    expect(noted.slice(-3)).toEqual([false, true, false]);
    const feature = threadOf(booted, rootId).doc.featureBranch;
    await vi.waitFor(
      () => expect(git(repoPath, "show", `${feature}:more.md`)).toBe("more"),
      LANDING,
    );
  }, 60_000);

  it("lands after the quick checks pass (AC-6)", async () => {
    await headWrites("package.json", { scripts: { typecheck: "exit 0" } });
    const feature = threadOf(booted, rootId).doc.featureBranch;
    const branchId = await addBranch(booted, rootId, { title: "Checked", mode: "discuss" });
    provider.enqueue(callTools(toolCall("write", { path: "checked.md", content: "ok\n" })));
    provider.enqueue(answer("done"));
    await turn("write a checked note", branchId);
    await vi.waitFor(
      async () => {
        expect(git(repoPath, "show", `${feature}:checked.md`)).toBe("ok");
        const notice = (await noticeTexts(branchId)).at(-1);
        expect(notice).toMatch(/landed on/);
        expect(notice).not.toMatch(/No quick checks ran/);
      },
      { timeout: 30_000 },
    );
  }, 60_000);

  it("retries once when the quick checks fail, then needs you", async () => {
    await headWrites("package.json", { scripts: { typecheck: "exit 3" } });
    const feature = threadOf(booted, rootId).doc.featureBranch;
    if (feature === undefined) throw new Error("no feature branch");

    const branchId = await addBranch(booted, rootId, { title: "Broken", mode: "discuss" });
    provider.enqueue(callTools(toolCall("write", { path: "broken.md", content: "x\n" })));
    provider.enqueue(answer("done"));
    // FR-DE6: the automatic turn after the first failure.
    provider.enqueue(answer("I could not fix it"));
    await turn("write something", branchId);

    await vi.waitFor(
      () => {
        const doc = threadOf(booted, branchId).doc;
        expect(doc.discussEdit?.retried).toBe(true);
        expect(doc.discussEdit?.blocked).toContain("`npm run typecheck` exited with 3");
      },
      { timeout: 30_000 },
    );
    expect(provider.pending()).toBe(0);
    const retryPrompt = JSON.stringify(provider.requests.at(-1));
    expect(retryPrompt).toContain("did not land");
    expect(() => git(repoPath, "show", `${feature}:broken.md`)).toThrow(/broken\.md/);
    expect((await noticeTexts(branchId)).at(-1)).toMatch(/did not land/);
  }, 90_000);
});
