import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/api/endpoints";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDiscussTools } from "./discuss-tools";
import type { CommitSha } from "./git-tree";
import { createScratchWorktrees } from "./scratch";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";
import { openToolHarness, resultText, type ToolHarness } from "./testing/tool-harness";

let dir: string;
let home: string;
let repo: TempRepo;
let commit: CommitSha;
let tools: ToolHarness;
const grants: string[] = [];

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

beforeAll(async () => {
  dir = await tempDir("pi-canopy-run-outside-");
  home = join(dir, "home");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "# Demo\n");
  commit = repo.commit("initial");
  await put(join(home, "x/notes.md"), "needle in notes\n");
  await put(join(home, "x/server.pem"), "needle in pem\n");
  await put(join(home, "x/.env"), "needle in env\n");
  await put(join(home, "x/.git/config"), "needle in git\n");
  await put(join(home, "y/z/more.md"), "needle in y\n");
  await put(join(home, ".ssh/config"), "needle in ssh\n");

  tools = await openToolHarness({
    dir,
    tools: createDiscussTools({
      resolveTarget: async () => ({
        repoPath: repo.path,
        commit,
        rootId: "root-1",
        threadId: "thread-1",
        allowlist: { commands: [] },
      }),
      resolveOutside: async () => ({ home, protectedPaths: [], grants: [...grants] }),
      worktrees: createScratchWorktrees({ dataDir: join(dir, "data") }),
    }),
  });
});

afterAll(async () => {
  await tools.close();
  await removeDir(dir);
});

describe("run with outside paths", () => {
  it("requests approval for the outermost folder before a grant", async () => {
    const result = await tools.call(
      "run",
      { argv: ["rg", "needle", "~/y/z/more.md", "~/x"] },
      { terminates: true },
    );
    expect(result.isError).toBe(false);
    expect(result.details).toEqual({
      kind: OUTSIDE_READ_REQUEST_KIND,
      path: "~/x",
      dir: await realpath(join(home, "x")),
    });
  });

  it("refuses ~/.ssh with or without a grant", async () => {
    for (const argv of [
      ["rg", "needle", "~/.ssh"],
      ["rg", "needle", "~/.ssh/config"],
    ]) {
      const result = await tools.call("run", { argv });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("secret path");
    }
    // A case-insensitive file system (macOS) resolves this to ~/.ssh; elsewhere it does not exist.
    const cased = await tools.call("run", { argv: ["rg", "needle", "~/.SSH/config"] });
    expect(cased.isError).toBe(true);
    expect(resultText(cased)).not.toContain("needle in ssh");
  });

  it("runs rg on a granted folder, skipping name-based secrets and .git", async () => {
    grants.push(await realpath(join(home, "x")));
    const result = await tools.call("run", { argv: ["rg", "needle", "~/x"] });
    const text = resultText(result);
    expect(result.isError).toBe(false);
    expect(text).toContain("needle in notes");
    expect(text).toContain("[exit code 0]");
    // A later --glob from the model does not re-include them: the server's go after its options.
    const hidden = await tools.call("run", {
      argv: ["rg", "--hidden", "--no-ignore", "--glob", "*", "needle", "--", "~/x"],
    });
    const hiddenText = resultText(hidden);
    expect(hiddenText).toContain("needle in notes");
    for (const secret of ["needle in pem", "needle in env", "needle in git"]) {
      expect(text).not.toContain(secret);
      expect(hiddenText).not.toContain(secret);
    }
  });

  it("refuses a granted folder that holds a deny-listed folder", async () => {
    grants.push(await realpath(home));
    const result = await tools.call("run", { argv: ["rg", "needle", "~"] });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("contains the secret path");
    expect(resultText(result)).not.toContain("needle in ssh");
  });

  it("still refuses outside paths for git", async () => {
    const result = await tools.call("run", { argv: ["git", "log", "--", "~/x"] });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("absolute path");
  });
});
