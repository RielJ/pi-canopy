/**
 * Tree-roles AC (FR-DE1..FR-DE3): a plain root in Discuss mode writes a file. The first edit
 * promotes the root, creates the root's edit worktree on its feature branch, and later reads see
 * the uncommitted file. Runs on the production composition (`composeFeatures`).
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  threadOf,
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

async function turn(content: string): Promise<void> {
  const conversation = await booted.server.harness.conversation(
    threadOf(booted, rootId).conversationId,
    ctx,
  );
  if (conversation === undefined) throw new Error("no root conversation");
  const submission = await conversation.submit({ type: "input", content }, ctx);
  await submission.wait(ctx);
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
});
