/** A harness's own asks and approvals as cards, on the fake harness. */
import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedStep } from "@/features/harness/port/contract-fixture";
import { TurnIdSchema } from "@/features/harness/port/ids";
import { createReadModel } from "../../read-model/read-model";
import {
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createCardStore } from "../card-store";
import { createHarnessCards } from "../harness-cards";

const ASK: ScriptedStep = { kind: "ask", question: "Which port?", options: ["80", "8080"] };
const RUN: ScriptedStep[] = [
  { kind: "requireApproval" },
  {
    kind: "toolCall",
    name: "bash",
    toolKind: "shell",
    paths: ["deploy.sh"],
    args: {},
    output: "deployed",
  },
];

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 });
const cards = (on: Pick<NodeFixture, "nodes"> = fx) => on.nodes.waits.cardsOf(fx.headId);
const last = (on: Pick<NodeFixture, "fake"> = fx) =>
  messagesTo({ fake: on.fake, records: fx.records }, fx.headId).at(-1);
const status = async () =>
  (await createReadModel({ ...fx, waits: fx.nodes.waits }).header(fx.headId))?.status;

/** Runs a turn of the head that stops at its card, and returns the card's id. */
async function hold(...steps: ScriptedStep[]): Promise<string> {
  fx.fake.script([{ steps, usage: null }]);
  fx.records.batch(() => fx.nodes.outbox.post({ key: "go", threadId: fx.headId, text: "Go." }));
  await fx.nodes.outbox.flush(fx.headId);
  return vi.waitFor(() => {
    const [card] = cards();
    if (card?.kind !== "prompt" && card?.kind !== "approval") throw new Error("no card yet");
    return card.id;
  });
}

function sessionId() {
  const id = fx.records.getThread(fx.headId)?.sessionId;
  if (id === null || id === undefined) throw new Error("expected a session");
  return id;
}

/** The finished tool call in the head's transcript. */
const toolCall = () =>
  fx.fake.store.sessions
    .get(sessionId())
    ?.entries.flatMap((entry) => (entry.kind === "assistant" ? entry.parts : []))
    .find((part) => part.type === "toolCall");

const answer = (cardId: string, value: CardAnswer, on: Pick<NodeFixture, "nodes"> = fx) =>
  on.nodes.answers.answer({ cardId, answer: value });

describe("a harness's ask", () => {
  it("is a card, and its answer goes on with the turn that waits", async () => {
    const id = await hold(ASK);
    expect(cards()).toEqual([
      expect.objectContaining({
        kind: "prompt",
        origin: "harness",
        prompt: {
          kind: "select",
          title: "Which port?",
          options: [{ label: "80" }, { label: "8080" }],
          multiSelect: false,
        },
      }),
    ]);
    expect(await status()).toEqual({ kind: "needs_you", cause: "ask_user" });
    const choice: CardAnswer = { kind: "select", choices: ["8080"] };
    expect(await answer(id, choice)).toEqual({ answer: choice, delivery: "now" });
    await eventually(() => expect(toolCall()).toMatchObject({ result: { text: "8080" } }));
    expect(cards()).toEqual([]);
    expect(await answer(id, { kind: "text", text: "1" })).toEqual({
      answer: choice,
      delivery: "now",
    });
    await eventually(async () => expect(await status()).toEqual({ kind: "idle" }));
    expect(messagesTo(fx, fx.headId)).toEqual(["Go."]);
  });

  it("ends as cancelled for the harness when the user declines (F140)", async () => {
    const id = await hold(ASK);
    const { nativeAsks } = fx.fake.capabilities;
    if (!nativeAsks.on) throw new Error("the fake has asks on");
    const taken = vi.spyOn(nativeAsks, "answerAsk");
    expect(await answer(id, { kind: "reject" })).toMatchObject({ delivery: "now" });
    expect(taken.mock.calls.map(([args]) => args.answer)).toEqual([null]);
  });

  it("says the user declined in a message when nothing waits for the answer", async () => {
    const id = await hold(ASK);
    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    expect(await answer(id, { kind: "reject" }, after)).toMatchObject({ delivery: "queued" });
    await eventually(() => expect(last(after)).toContain("(The user declined to answer.)"));
  });

  it("puts options a card cannot hold in its text", async () => {
    await hold({ ...ASK, options: Array.from({ length: 101 }, (_, index) => `port ${index}`) });
    expect(cards()).toMatchObject([
      { prompt: { kind: "input", title: expect.stringContaining("- port 100") } },
    ]);
  });

  it("goes away when its turn is stopped", async () => {
    const id = await hold(ASK);
    await fx.nodes.sessions.stopRun(fx.headId);
    await eventually(() => expect(fx.nodes.waits.isParked(fx.headId)).toBe(false));
    await expect(answer(id, { kind: "text", text: "1" })).rejects.toMatchObject({ status: 409 });
  });

  it("keeps an answer that is on its way when the turn stops", async () => {
    const id = await hold(ASK);
    const { nativeAsks } = fx.fake.capabilities;
    if (!nativeAsks.on) throw new Error("the fake has asks on");
    const take = nativeAsks.answerAsk;
    vi.spyOn(nativeAsks, "answerAsk").mockImplementation(async (args) => {
      await fx.nodes.sessions.stopRun(fx.headId);
      return take(args);
    });
    expect(await answer(id, { kind: "text", text: "81" })).toMatchObject({ delivery: "queued" });
    await eventually(() => expect(last()).toContain("**Which port?**\n81"));
  });

  it("stays over a restart, and its answer arrives as a message", async () => {
    const id = await hold(ASK);
    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    expect(cards(after)).toHaveLength(1);
    const text = { kind: "text", text: "81" } as const;
    expect(await answer(id, text, after)).toEqual({ answer: text, delivery: "queued" });
    await eventually(() =>
      expect(last(after)).toBe("[canopy] The user answered:\n\n**Which port?**\n81"),
    );
  });
});

describe("a read outside the worktree", () => {
  const READ: ScriptedStep[] = [
    { kind: "requireApproval", readFolders: ["/docs"] },
    {
      kind: "toolCall",
      name: "read",
      toolKind: "read",
      paths: ["/docs/a.md"],
      args: {},
      output: "hello",
    },
  ];
  let allowed: Set<string>;
  let hasRoom: boolean;
  beforeEach(async () => {
    allowed = new Set();
    hasRoom = true;
    await fx.close();
    fx = await createNodeFixture(undefined, {
      allowedReads: {
        covers: (_, folders) => folders.every((folder) => allowed.has(folder)),
        allow: (_, folders) => {
          if (hasRoom) for (const folder of folders) allowed.add(folder);
          return hasRoom;
        },
      },
    });
  });
  const always = { kind: "approval", approve: true, always: true } as const;

  it("runs without a card once the project allows its folder", async () => {
    const id = await hold(...READ);
    expect(cards()).toMatchObject([{ kind: "approval", readFolders: ["/docs"] }]);
    expect(await answer(id, always)).toMatchObject({ delivery: "now" });
    await eventually(() => expect(toolCall()).toMatchObject({ status: "done" }));
    expect([...allowed]).toEqual(["/docs"]);

    fx.fake.script([{ steps: [...READ, { kind: "text", text: "Read it." }], usage: null }]);
    fx.records.batch(() => fx.nodes.outbox.post({ key: "2", threadId: fx.headId, text: "More." }));
    await fx.nodes.outbox.flush(fx.headId);
    await eventually(() =>
      expect(JSON.stringify(fx.fake.store.sessions.get(sessionId())?.entries)).toContain(
        "Read it.",
      ),
    );
    expect(cards()).toEqual([]);
  });

  it("approves the other open cards that wait for the same folder", async () => {
    const id = await hold(...READ);
    const store = createCardStore({ store: fx.store, records: fx.records });
    const first = store.get(id);
    if (first?.card.kind !== "approval" || first.purpose.kind !== "harnessApproval") {
      throw new Error("no approval");
    }
    // Another turn's, so the end of this one leaves them open.
    const purpose = { ...first.purpose, turnId: TurnIdSchema.parse("another") };
    const [same, other] = ["/docs", "/other"].map((folder) => {
      const opened = store.open({
        threadId: fx.headId,
        sourceKey: `test:${folder}`,
        content: {
          kind: "approval",
          callId: folder,
          tool: "read",
          reason: "r",
          detail: folder,
          readFolders: [folder],
          grants: [],
        },
        purpose,
      });
      if (opened === undefined) throw new Error("no card");
      return opened;
    });
    if (same === undefined || other === undefined) throw new Error("no cards");
    await answer(id, always);
    expect(store.get(same)?.state).toMatchObject({ kind: "answered" });
    expect(store.get(other)?.state).toEqual({ kind: "open" });
  });

  it("keeps the card when the folder cannot be saved", async () => {
    hasRoom = false;
    const id = await hold(...READ);
    await expect(answer(id, always)).rejects.toMatchObject({ status: 409 });
    await expect(answer(id, { ...always, approve: false })).rejects.toMatchObject({ status: 400 });
    expect(cards()).toHaveLength(1);
  });

  /** The head's call waits on a card that names no folder; `again` is the harness's next ask. */
  async function heldWithoutFolders() {
    const id = await hold({ kind: "requireApproval" }, ...READ.slice(1));
    const store = createCardStore({ store: fx.store, records: fx.records });
    const card = store.get(id)?.card;
    const purpose = store.get(id)?.purpose;
    if (card?.kind !== "approval" || purpose?.kind !== "harnessApproval") {
      throw new Error("no approval");
    }
    expect(card.readFolders).toBeUndefined();
    const harnessCards = createHarnessCards({
      cards: store,
      answers: fx.nodes.answers,
      opened: () => {},
      records: fx.records,
      sessions: fx.nodes.sessions,
      allowedReads: { covers: (_, folders) => folders.every((folder) => allowed.has(folder)) },
      log: pino({ level: "silent" }),
    });
    const { sessionId: heldBy, turnId, callId } = purpose;
    const call = toolCall();
    if (call?.type !== "toolCall") throw new Error("no call");
    const again = () =>
      harnessCards.onEvent(fx.headId, {
        type: "approvalRequested",
        sessionId: heldBy,
        turnId,
        call: { ...call, id: callId },
        readFolders: ["/docs"],
      });
    return { id, store, again };
  }

  it("offers the folder on the open card of a call that asks again with one", async () => {
    const { id, again } = await heldWithoutFolders();
    again();
    expect(cards()).toMatchObject([{ id, readFolders: ["/docs"] }]);
    expect(await answer(id, always)).toMatchObject({ delivery: "now" });
    await eventually(() => expect(toolCall()).toMatchObject({ status: "done" }));
    expect([...allowed]).toEqual(["/docs"]);
  });

  it("answers the open card when the call asks again and the folder is allowed", async () => {
    const { id, store, again } = await heldWithoutFolders();
    allowed.add("/docs");
    again();
    await eventually(() => expect(toolCall()).toMatchObject({ status: "done" }));
    expect(store.get(id)?.state).toMatchObject({
      kind: "answered",
      answer: { kind: "approval", approve: true },
    });
  });

  it("keeps a denial when the call asks again and the folder is allowed", async () => {
    const { id, again } = await heldWithoutFolders();
    const { toolApprovals } = fx.fake.capabilities;
    if (!toolApprovals.on) throw new Error("no approvals");
    vi.spyOn(toolApprovals, "resolveApproval").mockResolvedValueOnce({
      ok: false,
      error: { kind: "not_pending" },
    });
    await answer(id, { kind: "approval", approve: false });
    allowed.add("/docs");
    again();
    await eventually(() => expect(toolCall()).toMatchObject({ status: "error" }));
  });

  it("has nothing to always allow on any other call", async () => {
    const id = await hold(...RUN);
    await expect(answer(id, always)).rejects.toMatchObject({ status: 400 });
  });
});

describe("a harness's approval", () => {
  it.each([
    [true, { status: "done", result: { text: "deployed" } }],
    [false, { status: "error", error: "Denied: The user denied this call." }],
  ])("runs or refuses the held call: %s", async (approve, ended) => {
    const id = await hold(...RUN);
    expect(cards()).toEqual([
      expect.objectContaining({
        kind: "approval",
        tool: "bash",
        detail: "deploy.sh",
        grants: [],
      }),
    ]);
    expect(await status()).toEqual({ kind: "needs_you", cause: "approval" });
    await expect(
      answer(id, { kind: "approval", approve: true, grant: "15m" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await answer(id, { kind: "approval", approve })).toMatchObject({ delivery: "now" });
    await eventually(() => expect(toolCall()).toMatchObject(ended));
  });

  it("tells the agent why a call was denied, and takes no reason on an approval", async () => {
    const id = await hold(...RUN);
    await expect(
      answer(id, { kind: "approval", approve: true, note: "Fine." }),
    ).rejects.toMatchObject({ status: 400 });
    await answer(id, { kind: "approval", approve: false, note: "Deploy on Monday." });
    await eventually(() =>
      expect(toolCall()).toMatchObject({
        status: "error",
        error: "Denied: The user denied this call. Their reason: Deploy on Monday.",
      }),
    );
  });

  it("gives a call that asks again the answer that came while nothing waited", async () => {
    const id = await hold(...RUN);
    const store = createCardStore({ store: fx.store, records: fx.records });
    const purpose = store.get(id)?.purpose;
    const { toolApprovals } = fx.fake.capabilities;
    if (!toolApprovals.on || purpose?.kind !== "harnessApproval") throw new Error("no approval");
    const resolve = vi
      .spyOn(toolApprovals, "resolveApproval")
      .mockResolvedValueOnce({ ok: false, error: { kind: "not_pending" } });
    const yes = { kind: "approval", approve: true } as const;
    expect(await answer(id, yes)).toMatchObject({ delivery: "queued" });
    fx.nodes.answers.askedAgain(fx.headId, purpose);
    await eventually(() => expect(toolCall()).toMatchObject({ status: "done" }));
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it.each([
    [true, "The user approved your `bash` call (deploy.sh)"],
    [false, "The user denied your `bash` call (deploy.sh)"],
  ])("tells the node what was decided when the call no longer waits: %s", async (approve, text) => {
    const id = await hold(...RUN);
    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    expect(await answer(id, { kind: "approval", approve }, after)).toMatchObject({
      delivery: "queued",
    });
    await eventually(() => expect(last(after)).toContain(text));
  });
});
