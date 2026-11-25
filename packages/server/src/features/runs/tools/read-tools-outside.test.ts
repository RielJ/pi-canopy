import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/api/endpoints";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CommitSha } from "./git-tree";
import { createReadTools } from "./read-tools";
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
  dir = await tempDir("pi-canopy-read-outside-");
  home = join(dir, "home");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "# Demo\nhello committed\n");
  commit = repo.commit("initial");
  await put(join(home, "ext/ask/index.ts"), "export const ask = 'hello outside';\n");
  await put(join(home, "ext/ask/.env"), "TOKEN=hello secret\n");
  await put(join(home, "ext/ask/notes.md"), "hello notes\n");
  await put(join(home, ".ssh/id_rsa"), "hello private key\n");
  await symlink(join(home, ".ssh"), join(home, "ext/keys"));

  tools = await openToolHarness({
    dir,
    tools: createReadTools({
      resolveTree: async () => ({ repoPath: repo.path, commit }),
      resolveOutside: async () => ({ home, protectedPaths: [], grants: [...grants] }),
    }),
  });
});

afterAll(async () => {
  await tools.close();
  await removeDir(dir);
});

describe("outside paths before a grant", () => {
  it("read returns an approval request for the parent folder and ends the turn", async () => {
    const result = await tools.call("read", { path: "~/ext/ask/index.ts" }, { terminates: true });
    expect(result.isError).toBe(false);
    expect(result.details).toEqual({
      kind: OUTSIDE_READ_REQUEST_KIND,
      path: "~/ext/ask/index.ts",
      dir: await realpath(join(home, "ext/ask")),
    });
    expect(resultText(result)).toContain("needs the user's approval");
  });

  it("ls requests the folder itself", async () => {
    const result = await tools.call("ls", { path: "~/ext" }, { terminates: true });
    expect(result.details).toMatchObject({ dir: await realpath(join(home, "ext")) });
  });
});

describe("outside paths after a grant", () => {
  beforeAll(async () => {
    grants.push(await realpath(join(home, "ext")));
  });

  it("read returns the live file", async () => {
    const result = await tools.call("read", { path: "~/ext/ask/index.ts" });
    expect(result.isError).toBe(false);
    expect(resultText(result)).toBe("export const ask = 'hello outside';");
  });

  it("ls marks secrets and does not open them", async () => {
    const result = await tools.call("ls", { path: "~/ext/ask" });
    expect(resultText(result)).toBe(".env [secret, not readable]\nindex.ts\nnotes.md");
  });

  it("grep searches with rg and never shows secret contents", async () => {
    const result = await tools.call("grep", { pattern: "hello", path: "~/ext" });
    const text = resultText(result);
    expect(text).toContain("ask/index.ts:1: export const ask = 'hello outside';");
    expect(text).toContain("ask/notes.md:1: hello notes");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("private key");
  });

  it("refuses a secret file inside the grant", async () => {
    const result = await tools.call("read", { path: "~/ext/ask/.env" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("secret path");
  });

  it("refuses a symlink from the grant into ~/.ssh", async () => {
    const result = await tools.call("read", { path: "~/ext/keys/id_rsa" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).not.toContain("private key");
  });

  it("refuses an absolute path into the repo checkout", async () => {
    const result = await tools.call("read", { path: join(repo.path, "README.md") });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("repo-relative");
  });

  it("leaves repo-relative reads on git objects", async () => {
    const result = await tools.call("read", { path: "README.md" });
    expect(resultText(result)).toBe("# Demo\nhello committed");
  });
});
