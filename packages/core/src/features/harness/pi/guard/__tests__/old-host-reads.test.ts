/** What the server offers to always allow for a host whose guard names no folders. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { oldHostReadFolders } from "../old-host-reads";

const base = mkdtempSync(join(tmpdir(), "canopy-old-host-"));
const cwd = join(base, "worktree");
const docs = join(base, "docs");
const link = join(base, "link");
mkdirSync(cwd);
mkdirSync(docs);
writeFileSync(join(docs, "a.md"), "a");
symlinkSync(docs, link);
const realDocs = realpathSync(docs);
const home = realpathSync(homedir());
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** The words of the guard before 954e9bec. A changed text must not match by accident. */
const reads = (target: string) => `reads ${target}, outside the node's worktree`;
const reasonForA = reads(join(realDocs, "a.md"));

const ask = (toolName: string, input: unknown, reason: string) =>
  oldHostReadFolders({ request: { toolName, input, reason }, cwd });

describe("oldHostReadFolders", () => {
  it.each([
    ["an absolute path", { path: join(docs, "a.md") }],
    ["a path through a link", { path: join(link, "a.md") }],
    ["a relative path", { path: "../docs/a.md" }],
    ["a part of the file", { path: join(docs, "a.md"), offset: 5, limit: null }],
  ])("names the real folder of %s", async (_, input) => {
    expect(await ask("read", input, reasonForA)).toEqual([realDocs]);
  });

  it.each([
    ["several paths", { path: [join(docs, "a.md"), "/etc/hosts"] }],
    ["files in a list", { files: [{ path: join(docs, "a.md") }] }],
    ["a second path", { path: join(docs, "a.md"), file: "/etc/hosts" }],
    ["a key it does not know", { path: join(docs, "a.md"), also: "/etc/hosts" }],
    ["a command", { path: join(docs, "a.md"), command: "cat /etc/hosts" }],
    ["no path", {}],
    ["no input", undefined],
  ])("names nothing for %s", async (_, input) => {
    expect(await ask("read", input, reasonForA)).toBeUndefined();
  });

  it("names nothing for a tool that is not `read`", async () => {
    const input = { path: join(docs, "a.md") };
    for (const tool of ["write", "edit", "bash", "read_ranges", "grep"]) {
      expect(await ask(tool, input, reasonForA)).toBeUndefined();
    }
  });

  it("names nothing unless the guard asks about reading that very path", async () => {
    const input = { path: join(docs, "a.md") };
    for (const reason of [
      `writes ${join(realDocs, "a.md")}, outside the node's worktree`,
      reads(join(realDocs, "b.md")),
      `${reasonForA} and more`,
      "deletes files",
    ]) {
      expect(await ask("read", input, reason)).toBeUndefined();
    }
  });

  it("never offers the home folder or one above it: a file in home stands alone", async () => {
    const file = join(home, "canopy-no-such-file");
    expect(await ask("read", { path: "~/canopy-no-such-file" }, reads(file))).toEqual([file]);
    for (const folder of [home, dirname(home), "/"]) {
      expect(await ask("read", { path: folder }, reads(folder))).toBeUndefined();
    }
  });
});
