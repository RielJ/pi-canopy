/**
 * The auto-complete watch's boot sweep (W10.3, K2) over a fake projection: it judges a stop only
 * once the run state is loaded, not from the idle default.
 */
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { IDLE_RUNTIME, type ThreadRuntime } from "./derive-status";
import { watchAutoComplete } from "./auto-complete-watch";
import type { LifecycleService } from "./lifecycle-service";
import { fakeProjection, fakeThread } from "../views/testing";

type StopNudge = LifecycleService["stopNudge"];
type AutoComplete = LifecycleService["autoComplete"];

/** The harness surface the watch uses: no commits arrive in these tests. */
const harness = { observeCommits: () => ({ detach: () => undefined }) };

/** The HEAD-led root of 881's tree: only its Build nodes have a judging parent (FR-P4). */
const head = fakeThread("1", { kind: "head", parentId: null, rootId: "1", lead: "head" });

/** A plan node whose launch `launch-1` settled without `finish`, as 881 was before the restart. */
const parked = fakeThread("7", {
  mode: "build",
  rootId: "1",
  parentId: "1",
  planId: "p1",
  build: { branch: "b", worktree: "/w", startSha: "a", requestId: "launch-1" },
});

describe("watchAutoComplete boot sweep", () => {
  // Tree 841: 881 waited on its routed ask, yet was nudged 1.6 s after a restart. The sweep read
  // the idle default because the run tracker had not loaded the thread yet.
  it("waits for the run state before judging a stop", async () => {
    let loaded = false;
    let release = () => {};
    const runtimeLoaded = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waiting: ThreadRuntime = { ...IDLE_RUNTIME, needsYou: "ask_user" };
    const projection = {
      ...fakeProjection([head, parked]),
      runtime: () => (loaded ? waiting : IDLE_RUNTIME),
      runtimeReady: () => runtimeLoaded,
    };
    const stopNudge = vi.fn<StopNudge>();
    const autoComplete = vi.fn<AutoComplete>();
    const watch = watchAutoComplete({
      harness,
      projection,
      lifecycle: { stopNudge, autoComplete },
      enabled: () => true,
      log: pino({ level: "silent" }),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    loaded = true;
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    watch.stop();

    expect(stopNudge).not.toHaveBeenCalled();
    expect(autoComplete).not.toHaveBeenCalled();
  });

  it("nudges a silent stop once the run state is loaded", async () => {
    const projection = { ...fakeProjection([head, parked]), runtimeReady: async () => undefined };
    const stopNudge = vi.fn<StopNudge>();
    const watch = watchAutoComplete({
      harness,
      projection,
      lifecycle: { stopNudge, autoComplete: vi.fn<AutoComplete>() },
      enabled: () => true,
      log: pino({ level: "silent" }),
    });
    await vi.waitFor(() => expect(stopNudge).toHaveBeenCalledWith({ threadId: "7" }));
    watch.stop();
  });
});
