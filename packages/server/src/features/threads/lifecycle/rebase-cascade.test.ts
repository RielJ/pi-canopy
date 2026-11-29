/**
 * The reopen cascade (thread-structure FR-R3, AC-B6) through a real server and Harness on temp
 * SQLite: reopening a blocker marks its Done waiter, and the waiter is reopened with the merge
 * message once the blocker is Done again.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadDocs } from "../thread-docs";
import type { MergeCheck } from "@/features/build/history";
import { createAutoStart, type StartSend } from "./auto-start";
import { type Booted, complete, headLedTesting } from "./head-led-testing";
import { rebaseText } from "./rebase-cascade";
import type { RippleRerun, RippleVerdict } from "./ripple-rerun";

const ctx = BACKGROUND_CONTEXT;
const { setUp, tearDown, boot, post, feature, addSibling } = headLedTesting("rebase");

beforeEach(setUp);
afterEach(tearDown);

type Sent = Parameters<StartSend>[0];

function watch(booted: Booted, conflict?: MergeCheck, ripple?: RippleRerun) {
  const sent: Sent[] = [];
  const autoStart = createAutoStart({
    ripple,
    branches: booted.threads.branches(),
    checkMerge: async () => conflict ?? { kind: "clean" },
    harness: booted.server.harness,
    projection: booted.threads.projection(),
    send: async (input) => {
      sent.push(input);
      return { kind: "accepted" };
    },
    log: pino({ level: "silent" }),
    context: ctx,
  });
  return { sent, autoStart };
}

const docOf = (booted: Booted, id: string): ThreadDoc => {
  const doc = booted.threads.projection().thread(id)?.doc;
  if (doc === undefined) throw new Error(`no thread ${id}`);
  return doc;
};

/** Area > Blocker (the feature's Child) and Waiter, which depends on it; both Done. */
async function doneChain(booted: Booted) {
  const { area, child: blocker } = await feature(booted);
  const waiter = await addSibling(booted, area, "Waiter", { dependsOn: [blocker] });
  await complete(booted, blocker);
  await complete(booted, waiter);
  return { area, blocker, waiter };
}

describe("reopen cascade (thread-structure FR-R3, AC-B6)", () => {
  it("marks a Done waiter, then reopens it with the merge message once the blocker is Done", async () => {
    const booted = await boot();
    const { blocker, waiter } = await doneChain(booted);
    const { sent, autoStart } = watch(booted);

    expect((await post(booted, `/threads/${blocker}/reopen`, {})).status).toBe(200);
    await autoStart.settled();
    expect(docOf(booted, waiter).rebaseOn).toEqual([blocker]);
    expect(docOf(booted, waiter).lifecycle).toBe("completed");
    expect(sent).toEqual([]);

    await complete(booted, blocker);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await autoStart.settled();
    autoStart.stop();

    const fix = docOf(booted, blocker).reopenRequestId;
    expect(sent[0]).toEqual({
      threadId: waiter,
      mode: "build",
      requestId: `rebase:${waiter}:${fix}`,
      text: rebaseText([docOf(booted, blocker)]),
    });
    const doc = docOf(booted, waiter);
    expect(doc.lifecycle).toBe("active");
    expect(doc.rebaseOn).toBeUndefined();
    expect(doc.rebaseMessage).toBeUndefined();
  });

  it("sends the message without reopening a waiter you reopened yourself", async () => {
    const booted = await boot();
    const { blocker, waiter } = await doneChain(booted);
    const { sent, autoStart } = watch(booted);
    await post(booted, `/threads/${blocker}/reopen`, {});
    await autoStart.settled();
    await post(booted, `/threads/${waiter}/reopen`, {});
    const ownReopen = docOf(booted, waiter).reopenRequestId;

    await complete(booted, blocker);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    autoStart.stop();
    expect(docOf(booted, waiter).reopenRequestId).toBe(ownReopen);
    expect(sent[0]?.threadId).toBe(waiter);
  });

  // Tree 841: README (872) shared CLI's (860) chain branch and was woken to `git merge` it, its own
  // branch. The fix is already on that branch, so there is nothing to merge and no wake.
  it("does not wake a waiter on the blocker's own chain branch", async () => {
    const booted = await boot();
    const { blocker, waiter } = await doneChain(booted);
    const chain = { branch: "pi-canopy/chain-000001", worktree: "/w/chain", startSha: "a" };
    await booted.server.harness.commit(async (tx) => {
      for (const id of [blocker, waiter]) {
        (await tx.doc(ThreadDocs, id, docOf(booted, id))).build = { ...chain };
      }
    }, ctx);
    const { sent, autoStart } = watch(booted);

    await post(booted, `/threads/${blocker}/reopen`, {});
    await autoStart.settled();
    await complete(booted, blocker);
    await vi.waitFor(() => expect(docOf(booted, waiter).rebaseOn).toBeUndefined());
    await autoStart.settled();
    autoStart.stop();
    expect(sent).toEqual([]);
    expect(docOf(booted, waiter).lifecycle).toBe("completed");
  });

  it("forgets the mark when the blocker is dropped instead", async () => {
    const booted = await boot();
    const { blocker, waiter } = await doneChain(booted);
    const { sent, autoStart } = watch(booted);
    await post(booted, `/threads/${blocker}/reopen`, {});
    await autoStart.settled();

    const thread = booted.threads.projection().thread(blocker);
    if (thread === undefined) throw new Error("no blocker");
    await booted.server.harness.commit(async (tx) => {
      (await tx.doc(ThreadDocs, blocker, thread.doc)).lifecycle = "dropped";
    }, ctx);
    await vi.waitFor(() => expect(docOf(booted, waiter).rebaseOn).toBeUndefined());
    autoStart.stop();
    expect(docOf(booted, waiter).lifecycle).toBe("completed");
    expect(sent).toEqual([]);
  });
});

describe("reopen ripple reruns (tree workflow U5)", () => {
  /** A ripple that answers `verdict` and records which waiters it ran for. */
  function fakeRipple(verdict: RippleVerdict) {
    const ran: string[] = [];
    const ripple: RippleRerun = async (waiter, blockers) => {
      ran.push(`${waiter.id}<-${blockers.map((blocker) => blocker.id).join(",")}`);
      return verdict;
    };
    return { ran, ripple };
  }

  async function fixBlocker(booted: Booted, verdict: RippleVerdict) {
    const chain = await doneChain(booted);
    const fake = fakeRipple(verdict);
    const watched = watch(booted, undefined, fake.ripple);
    await post(booted, `/threads/${chain.blocker}/reopen`, {});
    await watched.autoStart.settled();
    expect(fake.ran).toEqual([]);
    await complete(booted, chain.blocker);
    await vi.waitFor(() => expect(fake.ran).toHaveLength(1));
    await watched.autoStart.settled();
    return { ...chain, ...fake, ...watched };
  }

  it("keeps a dependent Done and sends nothing when its rerun passes", async () => {
    const booted = await boot();
    const t = await fixBlocker(booted, { kind: "pass" });
    await vi.waitFor(() => expect(docOf(booted, t.waiter).rebaseOn).toBeUndefined());
    t.autoStart.stop();
    expect(t.ran).toEqual([`${t.waiter}<-${t.blocker}`]);
    expect(docOf(booted, t.waiter).lifecycle).toBe("completed");
    expect(t.sent).toEqual([]);
  });

  it("reopens a dependent with only the delta when its rerun fails", async () => {
    const booted = await boot();
    const t = await fixBlocker(booted, { kind: "fail", text: "DELTA: pnpm test fails" });
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    t.autoStart.stop();
    expect(t.sent[0]).toMatchObject({ threadId: t.waiter, text: "DELTA: pnpm test fails" });
    expect(docOf(booted, t.waiter).lifecycle).toBe("active");
  });

  it("reopens with the merge message when the rerun does not apply", async () => {
    const booted = await boot();
    const t = await fixBlocker(booted, { kind: "skip" });
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    t.autoStart.stop();
    expect(t.sent[0]?.text).toBe(rebaseText([docOf(booted, t.blocker)]));
  });
});

describe("fresh branch on a rebase conflict (thread-structure FR-R4, AC-B6)", () => {
  /** Gives the root a repo and both threads a build branch, so the conflict check runs. */
  async function withBranches(booted: Booted, ids: readonly string[]) {
    const rootId = docOf(booted, ids[0] ?? "").rootId;
    await booted.server.harness.commit(async (tx) => {
      const root = await tx.doc(ThreadDocs, rootId, docOf(booted, rootId));
      root.repo = { path: "/repo", baseBranch: "main", baseSha: "a".repeat(40) };
      for (const id of ids) {
        const doc = await tx.doc(ThreadDocs, id, docOf(booted, id));
        doc.build = { branch: `pi-canopy/${id}`, worktree: `/w/${id}`, startSha: "a".repeat(40) };
      }
    }, ctx);
  }

  it("drops the waiter and starts a fresh branch with its brief and dependencies", async () => {
    const booted = await boot();
    const { area, blocker, waiter } = await doneChain(booted);
    const later = await addSibling(booted, area, "Later", { dependsOn: [waiter] });
    await complete(booted, later);
    await withBranches(booted, [blocker, waiter]);
    await booted.server.harness.commit(async (tx) => {
      const doc = await tx.doc(ThreadDocs, waiter, docOf(booted, waiter));
      doc.brief = "Wire the waiter.";
      doc.skills = { picked: ["design"], runFirst: [] };
      // Tree-roles FR-SH2: the rest of what a launch stamps.
      doc.extensions = ["pi-lens"];
      doc.modelTier = "large";
      doc.askUser = ["the palette"];
      doc.settings = { buildExecution: "off_queue" };
      doc.chain = { firstId: blocker, index: 1, length: 2 };
    }, ctx);
    const { sent, autoStart } = watch(booted, { kind: "conflicts", paths: ["src/a.ts"] });

    await post(booted, `/threads/${blocker}/reopen`, {});
    await autoStart.settled();
    await complete(booted, blocker);
    await vi.waitFor(() => expect(docOf(booted, waiter).lifecycle).toBe("dropped"), 5000);
    await autoStart.settled();
    autoStart.stop();

    const old = docOf(booted, waiter);
    const freshId = old.replacedBy;
    if (freshId === undefined) throw new Error("no replacement");
    expect(old.dropReason).toContain("src/a.ts");
    expect(old.rebaseOn).toBeUndefined();
    const fresh = docOf(booted, freshId);
    expect(fresh).toMatchObject({
      title: "Waiter",
      brief: "Wire the waiter.",
      mode: "build",
      dependsOn: [blocker],
      replaces: waiter,
      skills: { picked: ["design"], runFirst: [] },
      extensions: ["pi-lens"],
      modelTier: "large",
      askUser: ["the palette"],
      settings: { buildExecution: "off_queue" },
    });
    // Not the chain: its shared worktree holds the commits that conflicted (tree-roles FR-SH2).
    expect(fresh.chain).toBeUndefined();
    // A thread built on the old waiter now waits on the fresh branch, and merges it once Done.
    expect(docOf(booted, later)).toMatchObject({ dependsOn: [freshId], rebaseOn: [freshId] });
    expect(sent.some((input) => input.threadId === waiter)).toBe(false);
  });

  it("reopens the waiter in place when the merge is clean", async () => {
    const booted = await boot();
    const { blocker, waiter } = await doneChain(booted);
    await withBranches(booted, [blocker, waiter]);
    const { sent, autoStart } = watch(booted, { kind: "clean" });
    await post(booted, `/threads/${blocker}/reopen`, {});
    await autoStart.settled();
    await complete(booted, blocker);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    autoStart.stop();
    expect(docOf(booted, waiter).replacedBy).toBeUndefined();
    expect(docOf(booted, waiter).lifecycle).toBe("active");
  });
});

describe("rebaseText", () => {
  it("names each fixed blocker and how to merge it", () => {
    const blocker = (title: string, branch?: string): Pick<ThreadDoc, "title" | "build"> =>
      branch === undefined
        ? { title }
        : { title, build: { branch, worktree: "/w", startSha: "a" } };
    expect(rebaseText([blocker("Tokens", "pi-canopy/tokens"), blocker("Icons")])).toBe(
      '[Rebase on "Tokens" (pi-canopy/tokens), "Icons"\'s fix]\n\n' +
        "A thread you build on was reopened and fixed. Merge its fix into your branch " +
        "(git merge pi-canopy/tokens), check your work still passes, then finish as before.",
    );
  });
});
