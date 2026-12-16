/**
 * Tracker FR-G1, FR-G2, FR-I2: the mock's root and Improve starts take tasks like the server.
 */
import { contractRequest } from "@/lib/api/client";
import { apiErrorCode } from "@/lib/api/errors";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { sampleData, sampleTasks } from "../fixtures";
import { mockGraphPatch } from "../graph-mock";
import { createMockApi } from "../handlers";
import { improveMockState } from "../improve-mock";
import { MOCK_PROJECT_ID } from "../projects-mock";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function start() {
  const mock = createMockApi({
    signedIn: true,
    tasks: sampleTasks(0),
    improve: improveMockState(),
  });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  return mock;
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

const P = MOCK_PROJECT_ID;

describe("createRoot with a new task (FR-G1)", () => {
  it.each([
    ["bug", "bug"],
    ["auto", "question"],
  ] as const)(
    "kind %s files a %s task from the first message and the HEAD takes it",
    async (kind, filed) => {
      const mock = start();
      const { tree: root } = await contractRequest("createTree", {
        body: {
          repoPath: "/Users/dev/code/pi-canopy",
          message: "Login button flickers on hover\nSeen in Safari.",
          task: { from: "new", kind },
        },
      });
      const head = mock.state.threads.find((t) => t.id === root.id);
      const task = mock.state.tasks.find((t) => t.id === head?.taskId);
      expect(task).toMatchObject({
        projectId: P,
        title: "Login button flickers on hover",
        kind: filed,
        takenBy: root.id,
        threads: [root.id],
        filedBy: { kind: "thread", threadId: root.id },
      });
      // The graph node carries the task id, so its card can show the chip.
      const node = mockGraphPatch(root.id, 0, mock.state.threads).upsertNodes?.[0];
      expect(node?.taskId).toBe(task?.id);
    },
  );

  it("takes an existing task, and refuses a closed one with conflict before creating a root", async () => {
    const mock = start();
    const { tree: root } = await contractRequest("createTree", {
      body: { repoPath: "/r", task: { from: "existing", taskId: "task-1" } },
    });
    expect(mock.state.threads.find((t) => t.id === root.id)?.taskId).toBe("task-1");
    const roots = mock.state.roots.length;
    const error = await failure(
      contractRequest("createTree", {
        body: { repoPath: "/r", task: { from: "existing", taskId: "task-5" } },
      }),
    );
    expect(apiErrorCode(error)).toBe("conflict");
    expect(mock.state.roots).toHaveLength(roots);
  });
});

describe("startProjectImprove takes a task (FR-I2)", () => {
  it("without taskId files a feature task from the text, and the driver takes it", async () => {
    const mock = start();
    const before = mock.state.tasks.length;
    const { threadId } = await contractRequest("startProjectImprove", {
      params: { id: P },
      body: { text: "Show token counts\nin the tooltip" },
    });
    expect(mock.state.tasks).toHaveLength(before + 1);
    expect(mock.state.tasks.at(-1)).toMatchObject({
      title: "Show token counts",
      kind: "feature",
      takenBy: threadId,
      filedBy: { kind: "user" },
    });
    expect(mock.state.threads.find((t) => t.id === threadId)?.taskId).toBe(
      mock.state.tasks.at(-1)?.id,
    );
  });

  it("with taskId the driver takes that task", async () => {
    const mock = start();
    const { threadId } = await contractRequest("startProjectImprove", {
      params: { id: P },
      body: { text: "Fix the socket", taskId: "task-1" },
    });
    expect(mock.state.tasks.find((t) => t.id === "task-1")?.takenBy).toBe(threadId);
    expect(mock.state.threads.find((t) => t.id === threadId)?.taskId).toBe("task-1");
  });

  it.each([
    ["task-4", "task_taken"],
    ["task-5", "conflict"],
    ["no-such-task", "not_found"],
  ])("refuses %s with %s and creates no driver", async (taskId, code) => {
    const mock = start();
    const threads = () => mock.state.threads.filter((t) => t.driver !== undefined).length;
    const before = threads();
    const error = await failure(
      contractRequest("startProjectImprove", {
        params: { id: P },
        body: { text: "Take it", taskId },
      }),
    );
    expect(apiErrorCode(error)).toBe(code);
    expect(threads()).toBe(before);
  });
});

describe("graph fixtures (FR-G2)", () => {
  it("a taken fixture task shows on its thread's node, and it unblocks one task", () => {
    const data = sampleData(0);
    const node = mockGraphPatch("root-canopy", 0, data.threads).upsertNodes?.find(
      (n) => n.id === "t-auth",
    );
    expect(node?.taskId).toBe("task-4");
    expect(data.tasks.filter((t) => t.blockedBy.includes("task-4"))).toHaveLength(1);
  });
});
