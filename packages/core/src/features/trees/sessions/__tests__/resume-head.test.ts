/** A saved session of the harness becomes a head's session, and sleeps until its first message. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { toolNamesFor } from "../../tools/tool-list";
import { createNodeFixture, type NodeFixture, toolNames } from "./node-testing";

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

const repoOf = () => ({ path: fx.repo.path, baseBranch: "main", baseSha: fx.baseSha });

const resume = (savedId: string, id = "resumed") =>
  fx.nodes.sessions.resumeHead({ id, harness: "pi", repo: repoOf(), savedId });

async function resumeSaved() {
  const savedId = fx.fake.saveOutside({ cwd: fx.repo.path, message: "from a terminal" });
  const resumed = await resume(savedId);
  if (!resumed.ok) throw new Error(resumed.error.message);
  return { savedId, ...resumed.value };
}

describe("resumeHead", () => {
  it("keeps the saved session's model, works in the project folder and starts nothing", async () => {
    const { sessionId, settings, worktreePath } = await resumeSaved();
    expect(settings).toEqual({ model: { provider: "fake", id: "fake-large" } });
    expect(worktreePath).toBeNull();
    expect(await fx.fake.isHeld({ sessionId })).toBe(false);
    expect(fx.started).not.toHaveBeenCalled();
  });

  it("gives one session for one saved session", async () => {
    const { savedId, sessionId } = await resumeSaved();
    const again = await resume(savedId, "again");
    expect(again.ok && again.value.sessionId).toBe(sessionId);
  });

  it("opens with the lead's tools once its thread is saved", async () => {
    const { sessionId, settings } = await resumeSaved();
    fx.records.createTree({
      tree: { harness: "pi", projectId: null, repo: repoOf(), title: "resumed" },
      head: {
        id: "resumed",
        title: "resumed",
        mode: "discuss",
        sessionId,
        runSettings: settings,
      },
    });
    const session = await fx.nodes.sessions.sessionForTurn("resumed");
    expect(session.ok && session.value.sessionId).toBe(sessionId);
    expect(toolNames(fx.attached.mock.lastCall?.[0].tools)).toEqual(
      toolNamesFor({ role: "lead", isHead: true }),
    );
  });

  it("says so when there is no such saved session", async () => {
    const resumed = await resume("gone");
    expect(!resumed.ok && resumed.error.kind).toBe("unknown_saved");
  });

  it("says so when the harness has no saved sessions", async () => {
    await fx.close();
    fx = await createNodeFixture(new FakeHarness({ off: { terminal: "No saved sessions." } }));
    const resumed = await resume("any");
    expect(!resumed.ok && resumed.error.kind).toBe("unsupported");
  });
});
