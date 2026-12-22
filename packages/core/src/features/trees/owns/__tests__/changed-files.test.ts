/** Which files count as a node's own changes, on a real git repo. */
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { changedFiles } from "../changed-files";

let dir: string;
let repo: TempRepo;
let baseSha: string;
beforeEach(async () => {
  dir = await tempDir("pi-canopy-changed-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("shared.txt", "one\n");
  baseSha = repo.commit("first");
});
afterEach(() => removeDir(dir));

const changed = async () => {
  const result = await changedFiles({ worktree: repo.path, branch: "node", baseSha });
  if (result.kind === "failed") throw new Error(result.message);
  return result.files.toSorted();
};

it("leaves out another branch's files, also while a merge of it is open", async () => {
  repo.git("checkout", "--quiet", "-b", "above");
  await repo.write("shared.txt", "theirs\n");
  await repo.write("theirs.txt", "x\n");
  repo.commit("theirs");
  repo.git("checkout", "--quiet", "-b", "node", baseSha);
  await repo.write("shared.txt", "mine\n");
  await repo.write("mine ü.txt", "x\n");
  repo.commit("mine");
  await repo.write("untracked.txt", "x\n");
  expect(await changed()).toEqual(["mine ü.txt", "shared.txt", "untracked.txt"]);

  expect(() => repo.git("merge", "--quiet", "above")).toThrow("merge");
  expect(await changed()).toEqual(["mine ü.txt", "shared.txt"]);
  repo.commit("merge");
  expect(await changed()).toEqual(["mine ü.txt", "shared.txt"]);
});

it("fails with what git said", async () => {
  const result = await changedFiles({ worktree: repo.path, branch: "node", baseSha: "nope" });
  expect(result).toMatchObject({ kind: "failed" });
});
