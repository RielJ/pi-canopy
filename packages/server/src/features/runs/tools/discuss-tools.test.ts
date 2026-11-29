import { NO_REPOSITORY } from "./read-tools";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toolResultTexts } from "@/lib/durable/testing/scripted-provider";
import { createDiscussTools, type DiscussTarget } from "./discuss-tools";
import { createScratchWorktrees } from "./scratch";
import { createTempRepo, removeDir, tempDir } from "./testing/temp-repo";
import { openToolHarness, resultText, type ToolHarness } from "./testing/tool-harness";

let dir: string;
let tools: ToolHarness | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-discuss-tools-");
});

afterEach(async () => {
  await tools?.close();
  tools = undefined;
  await removeDir(dir);
});

describe("createDiscussTools on a harness", () => {
  it("registers read, ls, grep, run; the model calls read and the next request carries the file", async () => {
    const repo = await createTempRepo(join(dir, "repo"));
    await repo.write("docs/plan.md", "Ship the discuss tools.\n");
    const commit = repo.commit("plan");
    const target: DiscussTarget = {
      repoPath: repo.path,
      commit,
      rootId: "root",
      threadId: "thread",
      allowlist: { commands: [] },
    };
    const discussTools = createDiscussTools({
      resolveTarget: async () => target,
      worktrees: createScratchWorktrees({ dataDir: join(dir, "data") }),
    });
    expect(discussTools.map((tool) => [tool.name, tool.replay])).toEqual([
      ["read", "safe"],
      ["ls", "safe"],
      ["grep", "safe"],
      ["run", "unsafe"],
    ]);

    tools = await openToolHarness({ dir, tools: discussTools });
    const result = await tools.call("read", { path: "docs/plan.md" });

    expect(resultText(result)).toBe("Ship the discuss tools.");
    // The provider's second request (after the tool call) carries the tool result to the model.
    const followUp = tools.provider.requests[1];
    expect(followUp === undefined ? [] : toolResultTexts(followUp)).toEqual([
      "Ship the discuss tools.",
    ]);
  });

  it("refuses every read tool when the thread has no repository (tree-roles FR-T7)", async () => {
    tools = await openToolHarness({
      dir,
      tools: createDiscussTools({
        resolveTarget: async () => undefined,
        worktrees: createScratchWorktrees({ dataDir: join(dir, "data") }),
      }),
    });
    const read = await tools.call("read", { path: "a.ts" });
    expect(read.isError).toBe(true);
    expect(resultText(read)).toBe(NO_REPOSITORY);
    for (const [name, args] of [
      ["ls", { path: "." }],
      ["grep", { pattern: "x" }],
      ["run", { argv: ["git", "status"] }],
    ] as const) {
      const result = await tools.call(name, args);
      expect({ name, isError: result.isError, text: resultText(result) }).toEqual({
        name,
        isError: true,
        text: NO_REPOSITORY,
      });
    }
  });

  it("validates arguments against the schema", async () => {
    tools = await openToolHarness({
      dir,
      tools: createDiscussTools({
        resolveTarget: async () => undefined,
        worktrees: createScratchWorktrees({ dataDir: join(dir, "data") }),
      }),
    });
    const result = await tools.call("run", { argv: "git log; rm -rf ." });
    expect(result.isError).toBe(true);
  });
});
