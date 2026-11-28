/**
 * The Discuss judge's `reopen_child` (thread-structure FR-R1, FR-R2, FR-R5, AC-B5) through a real
 * server and Harness on temp SQLite.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { VerdictTag } from "@pi-canopy/shared/threads/thread-doc";
import { CANOPY_NOTICE_KIND } from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiOf, type Booted, complete, entriesOfKind, headLedTesting } from "./head-led-testing";
import { createJudge } from "./judge";

const ctx = BACKGROUND_CONTEXT;
const { setUp, tearDown, boot, post, feature } = headLedTesting("judge");

beforeEach(setUp);
afterEach(tearDown);

function judgeOf(booted: Booted) {
  const judge = createJudge({
    projection: booted.threads.projection(),
    context: ctx,
    now: () => 7,
  });
  return (threadId: string, childId: string, tag: VerdictTag, callId: string) =>
    judge({
      threadId,
      childId,
      tag,
      feedback: `fix ${tag}`,
      callId,
      api: apiOf(booted.server.harness),
    });
}

const docOf = (booted: Booted, id: string) => booted.threads.projection().thread(id)?.doc;

describe("reopen_child (thread-structure FR-R1, AC-B5)", () => {
  it("reopens a Done Build child with a verdict, once per call", async () => {
    const booted = await boot();
    const { area, child } = await feature(booted);
    await complete(booted, child);
    const judge = judgeOf(booted);

    expect(await judge(area, child, "tests", "call-1")).toEqual({
      ok: true,
      stopped: null,
      title: "Child",
    });
    expect(await judge(area, child, "tests", "call-1")).toEqual({
      ok: true,
      stopped: null,
      title: "Child",
    });
    const doc = docOf(booted, child);
    expect(doc?.lifecycle).toBe("active");
    expect(doc?.verdicts).toEqual([
      { tag: "tests", feedback: "fix tests", at: 7, requestId: `verdict:${child}:call-1` },
    ]);
  });

  it("takes the roster's thread:<id> link and names an unknown id plainly", async () => {
    const booted = await boot();
    const { area, child } = await feature(booted);
    await complete(booted, child);
    const judge = judgeOf(booted);

    expect(await judge(area, `thread:${child}`, "tests", "call-link")).toEqual({
      ok: true,
      stopped: null,
      title: "Child",
    });
    expect(await judge(area, "thread:nope", "tests", "call-nope")).toEqual({
      ok: false,
      message: "thread:nope is not a node below you. Call list_nodes for the ids.",
    });
  });

  it("refuses a node it does not judge, a Discuss node, a node not Done, and driver-led nodes", async () => {
    const booted = await boot();
    const led = await feature(booted);
    const driverLed = await feature(booted, { headLed: false });
    const judge = judgeOf(booted);

    expect(await judge(led.area, led.child, "tests", "c-active")).toEqual({
      ok: false,
      message: '"Child" is not Done; judge it once it is.',
    });
    await complete(booted, led.child);
    expect(await judge(led.rootId, led.child, "tests", "c-head")).toEqual({
      ok: false,
      message: 'You do not judge "Child": its nearest Discuss ancestor does.',
    });
    expect(await judge(led.rootId, led.area, "tests", "c-area")).toEqual({
      ok: false,
      message: '"Area" is not a Build node; only Build nodes are judged.',
    });
    await complete(booted, driverLed.child);
    expect(await judge(driverLed.area, driverLed.child, "tests", "c-driver")).toEqual({
      ok: false,
      message: "Only nodes of a HEAD-led feature are judged with reopen_child.",
    });
  });

  it("stops at the third failed judgment and leaves a notice listing every verdict", async () => {
    const booted = await boot();
    const { area, child } = await feature(booted);
    const judge = judgeOf(booted);
    const tags: VerdictTag[] = ["tests", "scope", "build"];
    const results = [];
    for (const [n, tag] of tags.entries()) {
      await complete(booted, child);
      results.push(await judge(area, child, tag, `call-${n}`));
    }
    expect(results.map((result) => result.ok && result.stopped)).toEqual([
      null,
      null,
      "reopen_cap",
    ]);
    expect(docOf(booted, child)?.lifecycle).toBe("completed");
    const notices = await entriesOfKind(booted.server.harness, child, CANOPY_NOTICE_KIND);
    expect(notices.map((entry) => entry.data)).toEqual([
      {
        cause: "reopen_stopped",
        text: "The parent judged it failed 3 times. You decide what happens next.",
        verdicts: tags.map((tag) => ({ tag, feedback: `fix ${tag}` })),
      },
    ]);
  });

  it("stops as Looping on the second verdict with the same tag (FR-R2)", async () => {
    const booted = await boot();
    const { area, child } = await feature(booted);
    const judge = judgeOf(booted);
    await complete(booted, child);
    await judge(area, child, "tests", "call-a");
    await complete(booted, child);
    const second = await judge(area, child, "tests", "call-b");
    expect(second).toEqual({ ok: true, stopped: "looping", title: "Child" });
    expect(docOf(booted, child)?.lifecycle).toBe("completed");
  });

  it("starts judging again from zero after your own Reopen", async () => {
    const booted = await boot();
    const { area, child } = await feature(booted);
    const judge = judgeOf(booted);
    await complete(booted, child);
    await judge(area, child, "tests", "call-a");
    await complete(booted, child);
    await judge(area, child, "tests", "call-b");
    expect(docOf(booted, child)?.verdicts).toHaveLength(2);

    const reopened = await post(booted, `/threads/${child}/reopen`, {});
    expect(reopened.status).toBe(200);
    expect(docOf(booted, child)?.lifecycle).toBe("active");
    expect(docOf(booted, child)?.verdicts).toBeUndefined();
  });
});
