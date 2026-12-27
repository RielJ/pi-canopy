/** Own worktree on real git: uncommitted files (BU-8) and the branch it starts from (BU-9). */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CardAnswer, UncommittedChoice } from "@pi-canopy/shared/cards/cards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callTool,
  createNodeFixture,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture(undefined, { headMode: "discuss" });
  // The user's checkout is read with their global config: give them one of their own here.
  const home = join(fx.dir, "home");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "ignore"), "*.local\n");
  await writeFile(
    join(home, ".gitconfig"),
    `[user]\n\tname = Ada\n\temail = ada@example.com\n[core]\n\texcludesFile = ${join(home, "ignore")}\n`,
  );
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_build",
    input: { recommend: "own_worktree", reason: "It touches the sync code." },
    callId: "c1",
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fx.close();
});

function cardId() {
  const card = fx.nodes.waits.cardsOf(fx.headId).find((each) => each.kind === "build");
  if (card?.kind !== "build") throw new Error("no build card");
  return card.id;
}
const checkout = () => fx.nodes.answers.checkout(cardId());
const answer = (value: CardAnswer) => fx.nodes.answers.answer({ cardId: cardId(), answer: value });
const build = (uncommitted?: UncommittedChoice) =>
  answer({
    kind: "build",
    choice: "own_worktree",
    ...(uncommitted === undefined ? {} : { uncommitted }),
  });
const git = (...args: string[]) => fx.repo.git(...args).trim();
const base = () => fx.records.getTree(fx.headId)?.repo;
/** The commit the head's worktree was cut from. */
async function cutFrom(): Promise<string | undefined> {
  await vi.waitFor(() => expect(fx.records.getThread(fx.headId)?.mode).toBe("build"), {
    timeout: 5000,
  });
  return fx.worktrees.recordOf({ threadId: fx.headId, kind: "build" })?.baseSha;
}

describe("the project folder before a worktree is cut", () => {
  it("cuts from a clean checkout without asking", async () => {
    expect(await checkout()).toMatchObject({
      branch: "main",
      baseBranch: "main",
      files: [],
      total: 0,
      commitProblem: null,
    });
    await build();
    expect(await cutFrom()).toBe(git("rev-parse", "main"));
  });

  it("lists the user's files, without the ones their own config ignores", async () => {
    await fx.repo.write("kept.txt", "one\ntwo\n");
    await fx.repo.write("gone.txt", "bye\n");
    fx.repo.commit("two files");
    await fx.repo.write("kept.txt", "one\n2\n3\n");
    git("rm", "--quiet", "gone.txt");
    await fx.repo.write("new file.txt", "a\nb");
    await fx.repo.write("notes.local", "mine\n");
    const view = await checkout();
    expect(view.files.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: "gone.txt", change: "deleted", added: 0, removed: 1 },
      { path: "kept.txt", change: "modified", added: 2, removed: 1 },
      { path: "new file.txt", change: "added", added: 2, removed: 0 },
    ]);
    expect(view.total).toBe(3);
  });

  it("neither lists nor commits canopy's own folders when their ignore files are gone", async () => {
    await fx.repo.write(".pi/canopy/shared/ab12/x.sh", "x\n");
    await fx.repo.write(".pi/canopy/tmp/ab12/y", "y\n");
    expect(await checkout()).toMatchObject({ files: [], total: 0 });

    await fx.repo.write("draft.txt", "x\n");
    const { version } = await checkout();
    for (const area of ["shared", "tmp"]) {
      await rm(join(fx.repo.path, ".pi/canopy", area, ".gitignore"));
    }
    await build({ kind: "commit", message: "wip", seen: version });
    expect(git("show", "--name-only", "--format=", "HEAD")).toBe("draft.txt");
  });

  it("does not cut until the user said what happens to the files", async () => {
    await fx.repo.write("draft.txt", "x\n");
    await expect(build()).rejects.toMatchObject({ code: "conflict" });
    expect(fx.records.getTree(fx.headId)?.buildChoice).toBeNull();
    expect(cardId()).toBeDefined();
  });

  it("commits them as the user, and starts from that commit", async () => {
    await fx.repo.write("draft.txt", "x\n");
    const { version } = await checkout();
    await build({ kind: "commit", message: "wip: draft", seen: version });
    expect(git("log", "-1", "--format=%s|%an|%ae")).toBe("wip: draft|Ada|ada@example.com");
    expect(git("status", "--porcelain")).toBe("");
    expect(await cutFrom()).toBe(git("rev-parse", "main"));
  });

  it("commits nothing when the files changed since the user looked", async () => {
    await fx.repo.write("draft.txt", "x\n");
    const { version } = await checkout();
    await fx.repo.write("later.txt", "y\n");
    const before = git("rev-parse", "HEAD");
    await expect(build({ kind: "commit", message: "wip", seen: version })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(git("rev-parse", "HEAD")).toBe(before);
  });

  it("starts without them and leaves them where they are", async () => {
    await fx.repo.write("draft.txt", "x\n");
    const before = git("rev-parse", "HEAD");
    await build({ kind: "leave" });
    expect(await cutFrom()).toBe(before);
    expect(git("rev-parse", "HEAD")).toBe(before);
    expect(git("status", "--porcelain")).toBe("?? draft.txt");
  });

  it("starts from the checked-out branch, which becomes the merge target", async () => {
    git("checkout", "--quiet", "-b", "feat/picker");
    await fx.repo.write("picker.txt", "x\n");
    const sha = fx.repo.commit("picker");
    expect(await checkout()).toMatchObject({ branch: "feat/picker", baseBranch: "main" });
    await build();
    expect(await cutFrom()).toBe(sha);
    expect(base()).toMatchObject({ baseBranch: "feat/picker", baseSha: sha });
  });

  it("falls back to the base branch on a detached checkout, and cannot commit there", async () => {
    git("checkout", "--quiet", "--detach");
    await fx.repo.write("loose.txt", "x\n");
    fx.repo.commit("on no branch");
    await fx.repo.write("draft.txt", "x\n");
    const view = await checkout();
    expect(view).toMatchObject({ branch: null, commitProblem: expect.stringContaining("branch") });
    await expect(
      build({ kind: "commit", message: "wip", seen: view.version }),
    ).rejects.toMatchObject({ code: "conflict" });
    await build({ kind: "leave" });
    expect(await cutFrom()).toBe(git("rev-parse", "main"));
    expect(base()?.baseBranch).toBe("main");
  });

  it("says so when git does not know who the user is", async () => {
    await writeFile(join(fx.dir, "home", ".gitconfig"), "");
    await fx.repo.write("draft.txt", "x\n");
    expect((await checkout()).commitProblem).toContain("user.name");
  });
});
