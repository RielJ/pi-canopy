import { describe, expect, it, vi } from "vitest";
import { createWriteWatch, type ReadStatus } from "../write-watch";

const records = (...paths: string[]) => new Map(paths.map((path) => [path, `? ${path}`]));

describe("createWriteWatch", () => {
  it("names write paths relative to the worktree and drops ones outside", async () => {
    const status = vi.fn<ReadStatus>(() => Promise.resolve(records()));
    const watch = createWriteWatch({ cwd: "/w", status });
    const input = { path: "/w/src/a.ts" };
    await watch.before({ toolCallId: "1", toolName: "write", input });
    expect(await watch.after({ toolCallId: "1", toolName: "write", input })).toEqual(["src/a.ts"]);
    const outside = { path: "../x/a.ts" };
    expect(await watch.after({ toolCallId: "2", toolName: "edit", input: outside })).toEqual([]);
    expect(status).not.toHaveBeenCalled();
  });

  it("diffs git status around other calls, leaving out paths a parallel write named", async () => {
    const snapshots = [records("old.ts"), records("old.ts", "src/a.ts", "made.ts")];
    const status = vi.fn<ReadStatus>(() => Promise.resolve(snapshots.shift()));
    const watch = createWriteWatch({ cwd: "/w", status });
    await watch.before({ toolCallId: "b", toolName: "bash", input: { command: "make" } });
    await watch.before({ toolCallId: "w", toolName: "write", input: { path: "src/a.ts" } });
    expect(await watch.after({ toolCallId: "b", toolName: "bash", input: {} })).toEqual([
      "made.ts",
    ]);
  });

  it("takes no status for read-only tools, and none for a call it never saw start", async () => {
    const status = vi.fn<ReadStatus>(() => Promise.resolve(records()));
    const watch = createWriteWatch({ cwd: "/w", status });
    await watch.before({ toolCallId: "r", toolName: "read", input: { path: "a.ts" } });
    expect(await watch.after({ toolCallId: "r", toolName: "read", input: {} })).toEqual([]);
    expect(await watch.after({ toolCallId: "x", toolName: "bash", input: {} })).toEqual([]);
    expect(status).not.toHaveBeenCalled();
  });

  it("reports nothing when git fails", async () => {
    const watch = createWriteWatch({ cwd: "/w", status: () => Promise.resolve(undefined) });
    await watch.before({ toolCallId: "b", toolName: "bash", input: {} });
    expect(await watch.after({ toolCallId: "b", toolName: "bash", input: {} })).toEqual([]);
  });
});
