/** The head asks where it builds, and the user's choice opens its guard or moves it. */
import type { BuildCard, BuildOption, CardAnswer } from "@pi-canopy/shared/cards/cards";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema } from "@/features/harness/port/ids";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
  toolNames,
} from "../../sessions/__tests__/node-testing";
import { shortThreadId } from "../../worktrees/worktrees";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 });

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture(undefined, { headMode: "discuss" });
  calls = 0;
});
afterEach(() => fx.close());

const propose = (recommend: BuildOption = "own_worktree") =>
  callTool(fx, {
    threadId: fx.headId,
    name: "propose_build",
    input: { recommend, reason: "It touches the sync code." },
    callId: `c${(calls += 1)}`,
  });

function openCards(on: Pick<NodeFixture, "nodes"> = fx): BuildCard[] {
  return on.nodes.waits.cardsOf(fx.headId).flatMap((card) => (card.kind === "build" ? [card] : []));
}
function answer(value: CardAnswer) {
  const [card] = openCards();
  if (card === undefined) throw new Error("no build card");
  return fx.nodes.answers.answer({ cardId: card.id, answer: value });
}

function session() {
  const sessionId = fx.records.getThread(fx.headId)?.sessionId;
  const record =
    sessionId === null || sessionId === undefined
      ? undefined
      : fx.fake.store.sessions.get(sessionId);
  if (sessionId === null || sessionId === undefined || record === undefined) {
    throw new Error("the head has no session");
  }
  return { sessionId, cwd: record.cwd, guard: record.guard };
}
const choice = () => fx.records.getTree(fx.headId)?.buildChoice;
const last = () => messagesTo(fx, fx.headId).at(-1) ?? "";

describe("propose_build", () => {
  it("keeps the head from writing, and opens one card with both places", async () => {
    expect(await propose()).toMatchObject({
      kind: "ok",
      text: expect.stringContaining("End your turn"),
    });
    expect(openCards()).toMatchObject([
      {
        reason: "It touches the sync code.",
        options: ["own_worktree", "project_folder"],
        recommended: "own_worktree",
        folderUsedBy: null,
      },
    ]);
    expect(session().guard).toMatchObject({
      writes: false,
      writeRefusal: expect.stringContaining("propose_build"),
    });
    expect(await propose()).toMatchObject({ kind: "error" });
    expect(openCards()).toHaveLength(1);
  });

  it("lets the head write in the project folder, in the same session", async () => {
    await propose("project_folder");
    const before = session();
    await answer({ kind: "build", choice: "project_folder" });
    await eventually(() => expect(last()).toContain("chose the project folder"));
    expect(choice()).toBe("project_folder");
    const scratch = join(before.cwd, ".pi/canopy/tmp", shortThreadId(fx.headId));
    expect(last()).toContain(`temporary files in \`${scratch}\``);
    expect(existsSync(scratch)).toBe(true);
    const shared = join(before.cwd, ".pi/canopy/shared", shortThreadId(fx.headId));
    expect(last()).toContain(`another node needs in \`${shared}\``);
    expect(existsSync(shared)).toBe(true);
    expect(session()).toMatchObject({
      sessionId: before.sessionId,
      cwd: before.cwd,
      guard: { folder: before.cwd, writes: true },
    });
    expect(await propose()).toMatchObject({ kind: "error" });
  });

  it("opens the project folder to a head that was still in its turn", async () => {
    fx.fake.script([HELD]);
    await fx.nodes.sessions.ensureSession(fx.headId);
    const { sessionId } = session();
    await fx.fake.deliver({
      sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "Change it" }],
      whenBusy: "followUp",
    });
    await propose();
    await answer({ kind: "build", choice: "project_folder" });
    fx.fake.release({ sessionId });
    await eventually(() => expect(last()).toContain("chose the project folder"));
    expect(session()).toMatchObject({ sessionId, guard: { writes: true } });
  });

  it("moves the head into its own worktree once its turn ends", async () => {
    fx.fake.script([HELD]);
    await fx.nodes.sessions.ensureSession(fx.headId);
    const old = session();
    await fx.fake.deliver({
      sessionId: old.sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "Change it" }],
      whenBusy: "followUp",
    });
    await propose();
    await answer({ kind: "build", choice: "own_worktree" });
    expect(session().sessionId).toBe(old.sessionId);

    fx.fake.release({ sessionId: old.sessionId });
    await eventually(() => expect(last()).toContain("You are now in your own worktree"));
    const head = fx.records.getThread(fx.headId);
    expect(head).toMatchObject({ role: "lead", mode: "build" });
    expect(session().cwd).toBe(head?.worktreePath);
    expect(session().guard).toMatchObject({ folder: head?.worktreePath, writes: true });
    expect(choice()).toBe("own_worktree");
    const prompt = fx.fake.store.sessions.get(session().sessionId)?.systemPrompt;
    expect(prompt).toContain(join(head?.worktreePath ?? "", ".pi/canopy/tmp"));
  });

  it("lets the user choose again when git gives the head no worktree", async () => {
    await propose();
    vi.spyOn(fx.worktrees, "ensure").mockResolvedValue({ kind: "failed", message: "disk full" });
    await answer({ kind: "build", choice: "own_worktree" });
    await eventually(() => expect(last()).toContain("disk full"));
    expect(last()).toContain("propose_build");
    expect(choice()).toBeNull();
    expect(await propose()).toMatchObject({ kind: "ok" });
  });

  it("changes nothing on Not now, and the head can ask again", async () => {
    await propose();
    await answer({ kind: "reject" });
    await eventually(() => expect(last()).toContain("does not want to build now"));
    expect(choice()).toBeNull();
    expect(session().guard.writes).toBe(false);
    expect(await propose()).toMatchObject({ kind: "ok" });
  });

  it("names the session that already uses the project folder, and recommends nothing", async () => {
    const tree = fx.records.getTree(fx.headId);
    if (tree === undefined) throw new Error("no tree");
    const other = "pt_00000000-0000-4000-8000-0000000000aa";
    fx.records.createTree({
      tree: {
        harness: tree.harness,
        projectId: tree.projectId,
        repo: tree.repo,
        title: "Sync rewrite",
        buildChoice: "project_folder",
      },
      head: { id: other, title: "Sync rewrite", mode: "discuss", role: "lead", brief: null },
    });
    await propose("project_folder");
    expect(openCards()).toMatchObject([{ folderUsedBy: "Sync rewrite", recommended: null }]);
  });

  it("is the head's alone", async () => {
    fx.fake.script([HELD]);
    await callTool(fx, {
      threadId: fx.headId,
      name: "propose_children",
      callId: "kids",
      input: { children: [{ title: "a", brief: "Look.", mode: "discuss" }] },
    });
    await eventually(() => expect(fx.started.mock.calls.length).toBeGreaterThan(1));
    const child = fx.started.mock.calls.at(-1)?.[0].tools;
    expect(toolNames(child)).toContain("start_editing");
    expect(toolNames(child)).not.toContain("propose_build");
  });
});
