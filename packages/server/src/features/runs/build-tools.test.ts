/**
 * Pins the tools a build node gets. The build extension replaces `canopy` on a build launch, so a
 * tool every tree node needs (C2's journal tools) must be listed here too.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { createCheckQueue } from "@/features/checks/check-queue";
import { createBuildExtension } from "./build-tools";
import { EMPTY_THREAD_GRAPH } from "./canopy-context";

describe("createBuildExtension", () => {
  it("gives build nodes the coding, finish, check and journal tools", () => {
    const extension = createBuildExtension({
      graph: EMPTY_THREAD_GRAPH,
      log: pino({ level: "silent" }),
      checks: createCheckQueue({ logDir: join(tmpdir(), "build-tools-test-logs") }),
      journal: () => undefined,
    });
    const names = (extension.tools ?? []).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "read",
        "write",
        "edit",
        "bash",
        "finish",
        "run_check",
        "todo_write",
        "record_decision",
        "tree_recall",
      ]),
    );
  });
});
