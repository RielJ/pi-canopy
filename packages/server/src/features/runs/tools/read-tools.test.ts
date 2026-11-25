import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CommitSha } from "./git-tree";
import { createReadTools } from "./read-tools";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";
import { openToolHarness, resultText, type ToolHarness } from "./testing/tool-harness";

/** A 1x1 transparent PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

let dir: string;
let repo: TempRepo;
let commit: CommitSha;
let tools: ToolHarness;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-read-tools-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "# Demo\nhello committed\n");
  await repo.write("src/a.ts", "export const a = 1;\n// hello from a\n");
  await repo.write("src/deep/b.test.ts", "test('hello b')\n");
  await repo.write(
    "lines.txt",
    Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
  );
  await repo.write("logo.png", PNG);
  await repo.write("blob.bin", Buffer.from([0x00, 0x01, 0x02, 0x00]));
  await repo.link("escape", "../../../../etc");
  await repo.link("passwd", "/etc/passwd");
  commit = repo.commit("initial");

  // Uncommitted changes the tools must not see.
  await repo.write("README.md", "# Demo\nDIRTY working tree\n");
  await repo.write("src/new-file.ts", "export const dirty = 'hello dirty';\n");
  repo.git("add", "src/new-file.ts"); // staged but not committed: still invisible

  tools = await openToolHarness({
    dir,
    tools: createReadTools({
      resolveTree: async () => ({ repoPath: repo.path, commit }),
      limits: { readLines: 10, textBytes: 50 * 1024, lsEntries: 500, grepMatches: 200 },
    }),
  });
});

afterAll(async () => {
  await tools.close();
  await removeDir(dir);
});

describe("read", () => {
  it("returns committed content, not the working tree", async () => {
    const result = await tools.call("read", { path: "README.md" });
    expect(result.isError).toBe(false);
    expect(resultText(result)).toBe("# Demo\nhello committed");
  });

  it("does not see a staged but uncommitted file", async () => {
    const result = await tools.call("read", { path: "src/new-file.ts" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("No such path");
  });

  it("pages long files and says how to continue", async () => {
    const first = await tools.call("read", { path: "lines.txt" });
    expect(resultText(first)).toContain(
      "line 10\n\n[Showing lines 1-10 of 30 lines. Use offset=11 to continue.]",
    );
    const next = await tools.call("read", { path: "lines.txt", offset: 29 });
    expect(resultText(next)).toBe("line 29\nline 30");
  });

  it("returns a committed PNG as image content (FR-34)", async () => {
    const result = await tools.call("read", { path: "logo.png" });
    expect(result.isError).toBe(false);
    expect(result.content).toEqual([
      { type: "image", mimeType: "image/png", data: PNG.toString("base64") },
    ]);
  });

  it("refuses other binary files", async () => {
    const result = await tools.call("read", { path: "blob.bin" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("binary file");
  });

  it.each([
    ["../outside.txt", "escapes the repository"],
    ["src/../../outside.txt", "escapes the repository"],
    ["/etc/passwd", "Paths outside the repository are not available here"],
    ["C:/Windows/win.ini", "Absolute paths are not allowed"],
    ["src\\a.ts", "forward slashes"],
  ])("rejects the path %s", async (path, message) => {
    const result = await tools.call("read", { path });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain(message);
  });

  it.each(["passwd", "escape/passwd"])(
    "does not follow a committed symlink pointing outside (%s)",
    async (path) => {
      const result = await tools.call("read", { path });
      expect(result.isError).toBe(true);
      expect(resultText(result)).not.toContain("root:");
      expect(resultText(result)).toMatch(/symlink|No such path/);
    },
  );
});

describe("ls", () => {
  it("lists the committed tree only", async () => {
    const root = await tools.call("ls", {});
    expect(resultText(root).split("\n")).toEqual([
      "README.md",
      "blob.bin",
      "escape@",
      "lines.txt",
      "logo.png",
      "passwd@",
      "src/",
    ]);
    const src = await tools.call("ls", { path: "src" });
    expect(resultText(src).split("\n")).toEqual(["a.ts", "deep/"]);
  });

  it.each(["..", "/", "escape"])("refuses %s", async (path) => {
    const result = await tools.call("ls", { path });
    expect(result.isError).toBe(true);
  });
});

describe("grep", () => {
  it("searches committed content only", async () => {
    const result = await tools.call("grep", { pattern: "hello" });
    const text = resultText(result);
    expect(text.split("\n")).toEqual([
      "README.md:2: hello committed",
      "src/a.ts:2: // hello from a",
      "src/deep/b.test.ts:1: test('hello b')",
    ]);
    expect(text).not.toContain("dirty");
  });

  it("filters by directory and glob", async () => {
    const byGlob = await tools.call("grep", { pattern: "hello", glob: "*.test.ts" });
    expect(resultText(byGlob)).toBe("src/deep/b.test.ts:1: test('hello b')");
    const byDir = await tools.call("grep", { pattern: "hello", path: "src", glob: "*.ts" });
    expect(resultText(byDir).split("\n")).toHaveLength(2);
  });

  it("rejects an escaping path or glob", async () => {
    const byPath = await tools.call("grep", { pattern: "root", path: "../.." });
    expect(byPath.isError).toBe(true);
    const byGlob = await tools.call("grep", { pattern: "root", glob: "../*" });
    expect(byGlob.isError).toBe(true);
  });

  it("treats a pattern starting with - as a pattern, not an option", async () => {
    const result = await tools.call("grep", { pattern: "--output=pwned" });
    expect(result.isError).toBe(false);
    expect(resultText(result)).toBe("No matches.");
  });
});
