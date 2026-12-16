/**
 * C5a end to end on a real SQLite harness: a child asks its parent, the parent replies, and the
 * child's parked call wakes with the answer. Also: a user cancel, and a reply that asks back.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  createRegistry,
  defineExtension,
  type Harness,
} from "@earendil-works/pi-durable";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  ChildQuestionEntryDataSchema,
  QuestionAnsweredEntryDataSchema,
} from "@pi-canopy/shared/threads/transcript-entries";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJournalStore, type JournalStore } from "@/features/journal/journal-store";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { NodeAskSignal } from "./ask-signal";
import { type AskTracker, createAskTracker } from "./ask-tracker";
import type { CheapAnswer } from "./cheap-answer";
import { createOpenReplyConversation, ReplyForDocs } from "./reply-for";
import {
  createMessaging,
  type DriverHooks,
  type IdleAttention,
  type Messaging,
  type NodeState,
} from "./messaging";
import { createMessagingTools } from "./messaging-tools";
import type { RouteNode, RouteView, TreeEnd } from "./routing";

const ctx = BACKGROUND_CONTEXT;

function textOf(message: Message): string {
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("");
}

/** The text of every distinct `tool` result the model saw, in order. */
function resultsOf(provider: ScriptedProvider, tool: string): string[] {
  const seen = new Map<string, string>();
  for (const request of provider.requests) {
    for (const message of request.messages) {
      if (message.role === "toolResult" && message.toolName === tool) {
        seen.set(message.toolCallId, textOf(message));
      }
    }
  }
  return [...seen.values()];
}

/** The `details` of each `tool` result the provider saw, by call. */
function detailsOf(provider: ScriptedProvider, tool: string): unknown[] {
  const seen = new Map<string, unknown>();
  for (const request of provider.requests) {
    for (const message of request.messages) {
      if (message.role === "toolResult" && message.toolName === tool) {
        seen.set(message.toolCallId, message.details);
      }
    }
  }
  return [...seen.values()];
}

/** The newest message of a request. */
function last(request: CapturedRequest): Message | undefined {
  return request.messages.at(-1);
}

type Tree = {
  harness: Harness;
  provider: ScriptedProvider;
  parent: Conversation;
  child: Conversation;
  /** A second child of the parent: "Docs". */
  sibling: Conversation;
  asks: AskTracker;
  journal: JournalStore;
  messaging: Messaging;
  states: Map<string, NodeState>;
  /** What an idle node waits for; unset reads as "other". */
  attention: Map<string, IdleAttention>;
  /** The driver hooks called, as `wave:<driverId>` or `reopen:<rootId>`. */
  driverCalls: string[];
  /** What the driver sent to the pi HEAD "Search". */
  piDelivered: { headId: string; requestId: string; text: string }[];
};

let dir: string;
let tree: Tree | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "messaging-"));
});

afterEach(async () => {
  tree?.asks.stop();
  await tree?.harness.close(ctx);
  tree = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function createNodes(harness: Harness, provider: ScriptedProvider) {
  const parent = await harness.root(ctx, { agent: { model: provider.model } });
  const first = await (await parent.submit({ type: "input", content: "hello" }, ctx)).wait(ctx);
  if (first.status !== "done" || first.type !== "input") throw new Error("parent did not answer");
  const child = await parent.fork(first.answer, { ownership: { kind: "ownerless" } }, ctx);
  const sibling = await parent.fork(first.answer, { ownership: { kind: "ownerless" } }, ctx);
  return { parent, child, sibling };
}

async function openNodes(harness: Harness, ids: Reopen) {
  const open = async (id: ConversationId) => {
    const found = await harness.conversation(id, ctx);
    if (found === undefined) throw new Error(`no conversation ${String(id)}`);
    return found;
  };
  return {
    parent: await open(ids.parent),
    child: await open(ids.child),
    sibling: await open(ids.sibling),
  };
}

type Reopen = {
  readonly parent: ConversationId;
  readonly child: ConversationId;
  readonly sibling: ConversationId;
};

async function openTree(
  script: (request: CapturedRequest) => AssistantMessage,
  timeoutMs?: number,
  reopen?: Reopen,
  extra: {
    cheapAnswer?: CheapAnswer;
    replyForks?: boolean;
    /** Multi-tree Grow: "Docs" is not a sibling but the driver of the tree "Theme" heads. */
    driver?: { ended?: TreeEnd; capReason?: string };
    /** Slice 39f: the driver "Docs" also launched "Search", a pi tree. */
    piHead?: true;
  } = {},
): Promise<Tree> {
  const provider = createScriptedProvider();
  const registry = createRegistry();
  let messaging: Messaging | undefined;
  const tools = () =>
    createMessagingTools(() => {
      if (messaging === undefined) throw new Error("messaging not ready");
      return messaging;
    });
  const messagingExtension = defineExtension({ name: "messaging-test", tools: tools() });
  // Installed but not selected by default, as the server's `canopy-reply`.
  const replyExtension = defineExtension({
    name: "reply-test",
    tools: tools().filter((tool) => tool.name === "reply"),
  });
  registry.install(messagingExtension);
  registry.install(replyExtension);
  const { harness, storage } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: {
      models: provider.models,
      registry,
      settings: { extensions: [messagingExtension] },
    },
    context: ctx,
  });
  harness.resume();
  // Every request runs the script; enqueue plenty, since every conversation draws from one queue.
  provider.enqueue(...Array.from({ length: 30 }, () => script));
  const { parent, child, sibling } =
    reopen === undefined ? await createNodes(harness, provider) : await openNodes(harness, reopen);
  const rootId = String(parent.id);
  const conversations = new Map(
    [parent, child, sibling].map((each) => [String(each.id), each.id] as const),
  );
  const siblingId = String(sibling.id);
  const driver = extra.driver;
  const nodes = new Map<string, RouteNode>([
    [rootId, { id: rootId, title: "Theme", rootId, parentId: null }],
    [String(child.id), { id: String(child.id), title: "Tokens", rootId, parentId: rootId }],
    [
      siblingId,
      driver === undefined
        ? { id: siblingId, title: "Docs", rootId, parentId: rootId }
        : { id: siblingId, title: "Docs", rootId: "improve", parentId: "improve" },
    ],
  ]);
  const piHead: RouteNode = {
    id: "pt_search",
    title: "Search",
    rootId: "pt_search",
    parentId: null,
  };
  if (extra.piHead === true) nodes.set(piHead.id, piHead);
  const head = nodes.get(rootId);
  const docsNode = nodes.get(siblingId);
  const view: RouteView = {
    thread: (id) => nodes.get(id),
    members: (root) => [...nodes.values()].filter((node) => node.rootId === root),
    shortId: (id) => id.slice(0, 6),
    ownsOf: () => [],
    lastChangedBy: async () => undefined,
    driverOf: (root) => (driver !== undefined && root === rootId ? docsNode : undefined),
    treesOf: (id) =>
      driver !== undefined && id === siblingId && head !== undefined
        ? [head, ...(extra.piHead === true ? [piHead] : [])]
        : [],
    endedOf: (root) => (root === rootId ? driver?.ended : undefined),
  };
  const driverCalls: string[] = [];
  const drivers: DriverHooks = {
    capReason: async () => driver?.capReason,
    countWave: async (_tx, id) => {
      driverCalls.push(`wave:${id}`);
    },
    reopen: async (_tx, id) => {
      driverCalls.push(`reopen:${id}`);
    },
  };
  const piDelivered: { headId: string; requestId: string; text: string }[] = [];
  const states = new Map<string, NodeState>();
  const attention = new Map<string, IdleAttention>();
  const asks = createAskTracker({ harness, log: pino({ level: "silent" }), context: ctx });
  await asks.ready();
  const journal = createJournalStore({ harness, storage, context: ctx });
  messaging = createMessaging({
    view,
    asks,
    journal: () => journal,
    state: (id) => states.get(id) ?? "idle",
    attention: (id) => attention.get(id) ?? "other",
    conversationOf: (id) => conversations.get(id),
    buildRequestOf: () => undefined,
    signal: (task, key, value) => harness.signal(task, NodeAskSignal, key, value, ctx),
    drivers,
    ...(extra.piHead === true
      ? {
          piHeads: {
            isHead: (id: string) => id === piHead.id,
            deliver: async (message: { headId: string; requestId: string; text: string }) => {
              piDelivered.push(message);
            },
          },
        }
      : {}),
    ...(extra.cheapAnswer === undefined ? {} : { cheapAnswer: extra.cheapAnswer }),
    ...(extra.replyForks === true
      ? {
          openReplyConversation: createOpenReplyConversation({
            harness,
            conversationOf: (id) => conversations.get(id),
            extension: () => replyExtension,
            context: ctx,
          }),
        }
      : {}),
    context: ctx,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return {
    harness,
    provider,
    parent,
    child,
    sibling,
    asks,
    journal,
    messaging,
    states,
    attention,
    driverCalls,
    piDelivered,
  };
}

describe("ask and reply between two nodes", () => {
  it("parks the child's ask and wakes it with the parent's answer", async () => {
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role === "user" && text === "start") {
        return callTools(
          toolCall("ask", { to: "parent", kind: "code", question: "Which token names?" }, "ask-1"),
        );
      }
      const askId = /reply\(\{ askId: "([^"]+)"/.exec(text)?.[1];
      if (message?.role === "user" && askId !== undefined) {
        return callTools(toolCall("reply", { askId, answer: "Use --color-*." }, "reply-1"));
      }
      return answer("ok");
    });
    tree = t;
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    const settled = await run.wait(ctx);
    expect(settled.status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toEqual([
      '[Answer from "Theme" (thread:1)]\n\nUse --color-*.',
    ]);
    expect(resultsOf(t.provider, "reply")).toEqual([
      'Answer delivered. "Tokens" (thread:12) continues with it.',
    ]);
    expect(t.asks.all()).toEqual([]);
  }, 20_000);

  it("refuses a reply that asks back, and the user's cancel wakes the parked ask", async () => {
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role === "user" && text === "start") {
        return callTools(
          toolCall("ask", { to: "parent", kind: "code", question: "Which token names?" }, "ask-1"),
        );
      }
      const askId = /reply\(\{ askId: "([^"]+)"/.exec(text)?.[1];
      if (message?.role === "user" && askId !== undefined) {
        return callTools(
          toolCall("reply", { askId, answer: "Which palette do you mean?" }, "reply-1"),
        );
      }
      return answer("ok");
    });
    tree = t;
    const childId = String(t.child.id);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    const open = await t.asks.waitFor(`${childId}:ask-1`, 5000);
    expect(open?.from).toBe(childId);
    await vi.waitFor(() => expect(resultsOf(t.provider, "reply")).toHaveLength(1));
    expect(resultsOf(t.provider, "reply")[0]).toContain("A reply cannot ask a question");
    await t.messaging.cancel(childId);
    const settled = await run.wait(ctx);
    expect(settled.status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toEqual([
      "Your ask was cancelled: the user wrote to you. Their message comes next; follow it.",
    ]);
  }, 20_000);

  it("lets the user answer an open ask in the node's place (C5b)", async () => {
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role === "user" && text === "start") {
        return callTools(
          toolCall("ask", { to: "parent", kind: "code", question: "Which token names?" }, "ask-1"),
        );
      }
      // The parent is busy and does not reply.
      return answer("later");
    });
    tree = t;
    const childId = String(t.child.id);
    const askId = `${childId}:ask-1`;
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await t.asks.waitFor(askId, 5000))?.from).toBe(childId);
    expect(await t.messaging.answerAsUser({ threadId: childId, askId: "other", answer: "x" })).toBe(
      false,
    );
    expect(
      await t.messaging.answerAsUser({ threadId: childId, askId, answer: "Use --color-*." }),
    ).toBe(true);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toEqual(["[Answer from the user]\n\nUse --color-*."]);
    expect(t.asks.all()).toEqual([]);
  }, 20_000);

  it("hands a timed-out ask to the parent, and the late answer arrives as a message", async () => {
    let docs = "";
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role !== "user") return answer("ok");
      if (text === "start") {
        return callTools(
          toolCall("ask", { to: docs, kind: "code", question: "Where do docs go?" }, "ask-1"),
        );
      }
      const askId = /reply\(\{ askId: "([^"]+)"/.exec(text)?.[1];
      // The parent gets the handed-over ask; Docs ignores it, then answers late when told to.
      if (askId !== undefined && text.includes("has not answered")) {
        return callTools(toolCall("reply", { askId, answer: "Under docs/." }, "reply-1"));
      }
      const late = /^late (\S+)$/.exec(text)?.[1];
      if (late !== undefined) {
        return callTools(toolCall("reply", { askId: late, answer: "docs/ folder." }, "reply-2"));
      }
      return answer("ok");
    }, 300);
    tree = t;
    docs = String(t.sibling.id);
    const childId = String(t.child.id);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toEqual([
      '[Answer from "Theme" (thread:1)]\n\nUnder docs/.',
    ]);
    const askId = `${childId}:ask-1`;
    const before = t.provider.requests.length;
    const late = await t.sibling.submit({ type: "input", content: `late ${askId}` }, ctx);
    expect((await late.wait(ctx)).status).toBe("done");
    const replies = resultsOf(t.provider, "reply");
    expect(replies.at(-1)).toContain("already answered, handed over or cancelled");
    expect(replies.at(-1)).toContain(
      `went to "Tokens" (thread:${childId.slice(0, 6)}) as a message`,
    );
    // Tokens got its answer from the parent and waits on nothing: the late answer waits in its
    // conversation for its next turn and starts none. Docs' two requests are the only new ones.
    expect(replies.at(-1)).toContain("reads it at its next turn");
    expect(t.provider.requests.length - before).toBe(2);
  }, 20_000);

  it("wakes an asker that waits on the user when a late answer arrives", async () => {
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role !== "user") return answer("ok");
      if (text === "start") {
        return callTools(
          toolCall("ask", { to: "you", kind: "product", question: "Which palette?" }, "ask-1"),
        );
      }
      const late = /^late (\S+)$/.exec(text)?.[1];
      if (late !== undefined) {
        return callTools(toolCall("reply", { askId: late, answer: "Use the warm one." }, "r-1"));
      }
      return answer("acting on it");
    });
    tree = t;
    const childId = String(t.child.id);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    // The ask went to the user, so Tokens shows Needs you.
    t.attention.set(childId, "waits_on_you");
    const askId = `${childId}:ask-1`;
    const late = await t.parent.submit({ type: "input", content: `late ${askId}` }, ctx);
    expect((await late.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "reply").at(-1)).toContain("it runs a turn to act on it");
    await vi.waitFor(() =>
      expect(
        t.provider.requests.some((request) => {
          const message = last(request);
          return message !== undefined && textOf(message).includes("Use the warm one.");
        }),
      ).toBe(true),
    );
  }, 20_000);

  it("stores a send to a Done node without delivering it", async () => {
    let docs = "";
    const t = await openTree((request) => {
      const message = last(request);
      if (message?.role === "user" && textOf(message) === "start") {
        return callTools(toolCall("send", { to: docs, text: "Tokens moved to src/theme." }, "s-1"));
      }
      return answer("ok");
    });
    tree = t;
    docs = String(t.sibling.id);
    t.states.set(docs, "done");
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "send")).toEqual([
      `Stored in the journal. "Docs" (thread:${docs.slice(0, 6)}) is Done: it reads it only if it is reopened.`,
    ]);
    const sent = await t.journal.query({ rootId: String(t.parent.id), types: ["send"] });
    expect(sent.map((entry) => entry.type === "send" && entry.text)).toEqual([
      "Tokens moved to src/theme.",
    ]);
    // Docs got no turn: only the parent's first turn and Tokens' two requests reached the model.
    expect(t.provider.requests).toHaveLength(3);
  }, 20_000);

  it("wakes a child that waits on the user when its parent sends it a message", async () => {
    let tokens = "";
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role === "user" && text === "start") {
        return callTools(toolCall("send", { to: tokens, text: "Commit the fixtures." }, "s-1"));
      }
      return answer(text.includes("Commit the fixtures.") ? "committed" : "ok");
    });
    tree = t;
    tokens = String(t.child.id);
    t.attention.set(tokens, "waits_on_you");
    const run = await t.parent.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "send")).toEqual([
      `Delivered to "Tokens" (thread:${tokens.slice(0, 6)}); it runs a turn to act on it.`,
    ]);
    await vi.waitFor(() =>
      expect(
        t.provider.requests.some(
          (request) =>
            request.messages.length > 0 &&
            textOf(last(request) ?? { role: "user", content: "", timestamp: 0 }).startsWith(
              '[Message from "Theme"',
            ),
        ),
      ).toBe(true),
    );
    // Delivered in the conversation, so a later digest does not repeat it.
    const sent = await t.journal.query({ rootId: String(t.parent.id), types: ["send"] });
    expect(sent.map((entry) => entry.type === "send" && entry.delivered)).toEqual([true]);
  }, 20_000);

  it("puts a sibling's message in an idle node's conversation without waking it", async () => {
    let docs = "";
    const t = await openTree((request) => {
      const message = last(request);
      if (message?.role === "user" && textOf(message) === "start") {
        return callTools(toolCall("send", { to: docs, text: "Tokens moved to src/theme." }, "s-1"));
      }
      return answer("ok");
    });
    tree = t;
    docs = String(t.sibling.id);
    // A sibling's message never wakes a node, even one that waits on the user.
    t.attention.set(docs, "waits_on_you");
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "send")).toEqual([
      `Delivered to "Docs" (thread:${docs.slice(0, 6)}); it reads it at its next turn, which this message does not start.`,
    ]);
    expect(t.provider.requests).toHaveLength(3);
    // The next turn, whoever starts it, sees the message before its own input.
    const next = await t.sibling.submit({ type: "input", content: "go" }, ctx);
    expect((await next.wait(ctx)).status).toBe("done");
    const texts = (t.provider.requests.at(-1)?.messages ?? []).map(textOf);
    expect(texts.slice(-2)).toEqual([
      '[Message from "Tokens" (thread:' +
        String(t.child.id).slice(0, 6) +
        ")]\n\nTokens moved to src/theme.",
      "go",
    ]);
  }, 20_000);

  it("holds an ask's timer while its recipient waits on the user", async () => {
    let docs = "";
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role !== "user") return answer("ok");
      if (text === "start") {
        return callTools(
          toolCall("ask", { to: docs, kind: "code", question: "Where do docs go?" }, "ask-1"),
        );
      }
      const askId = /reply\(\{ askId: "([^"]+)"/.exec(text)?.[1];
      // Docs ignores the question; the parent answers the handover.
      if (askId !== undefined && text.includes("has not answered")) {
        return callTools(toolCall("reply", { askId, answer: "Under docs/." }, "reply-1"));
      }
      return answer("later");
    }, 300);
    tree = t;
    docs = String(t.sibling.id);
    t.attention.set(docs, "waits_on_you");
    const childId = String(t.child.id);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await t.asks.waitFor(`${childId}:ask-1`, 5000))?.to).toBe(docs);
    // Three timeouts pass while Docs waits on the user: the ask stays with Docs.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(t.asks.open(childId)?.to).toBe(docs);
    // Docs stops waiting on the user: the next timeout hands the ask to the parent.
    t.attention.delete(docs);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toEqual([
      '[Answer from "Theme" (thread:1)]\n\nUnder docs/.',
    ]);
  }, 20_000);

  it("keeps a parked ask open across a restart, and the reply still wakes it", async () => {
    const script = (request: CapturedRequest): AssistantMessage => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role !== "user") return answer("ok");
      if (text === "start") {
        return callTools(
          toolCall("ask", { to: "parent", kind: "code", question: "Which token names?" }, "ask-1"),
        );
      }
      const askId = /^answer (\S+)$/.exec(text)?.[1];
      if (askId !== undefined) {
        return callTools(toolCall("reply", { askId, answer: "Use --color-*." }, "reply-1"));
      }
      // The posted question: the parent waits to answer until after the restart.
      return answer("later");
    };
    const first = await openTree(script);
    tree = first;
    const childId = String(first.child.id);
    const askId = `${childId}:ask-1`;
    await first.child.submit({ type: "input", content: "start" }, ctx);
    expect((await first.asks.waitFor(askId, 5000))?.to).toBe(String(first.parent.id));
    // Let the parent's turn on the posted question finish before the restart.
    await vi.waitFor(() =>
      expect(first.provider.requests.filter((r) => last(r)?.role === "user")).toHaveLength(3),
    );
    const ids = { parent: first.parent.id, child: first.child.id, sibling: first.sibling.id };
    first.asks.stop();
    await first.harness.close(ctx);
    tree = undefined;

    const second = await openTree(script, undefined, ids);
    tree = second;
    expect(second.asks.all().map((ask) => ask.askId)).toEqual([askId]);
    const reply = await second.parent.submit({ type: "input", content: `answer ${askId}` }, ctx);
    expect((await reply.wait(ctx)).status).toBe("done");
    await vi.waitFor(() =>
      expect(resultsOf(second.provider, "ask")).toEqual([
        '[Answer from "Theme" (thread:1)]\n\nUse --color-*.',
      ]),
    );
    await vi.waitFor(() => expect(second.asks.all()).toEqual([]));
  }, 20_000);

  it("ends the turn on an ask to the user, and on a secret ask whatever its target", async () => {
    const t = await openTree((request) => {
      const message = last(request);
      if (message?.role === "user" && textOf(message) === "start") {
        return callTools(
          toolCall(
            "ask",
            { to: "parent", kind: "secret", question: "What is the API key?" },
            "a-1",
          ),
        );
      }
      return answer("ok");
    });
    tree = t;
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toHaveLength(0);
    // The tool result terminated the run: the hello turn and the ask, nothing after.
    expect(t.provider.requests).toHaveLength(2);
    expect(t.asks.all()).toEqual([]);
  }, 20_000);

  it("sends the fourth ask in a pair to the parent", async () => {
    let docs = "";
    const t = await openTree((request) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      const asked = request.messages.filter(
        (each) => each.role === "toolResult" && each.toolName === "ask",
      ).length;
      if (message?.role === "user" && text === "start") {
        return callTools(toolCall("ask", { to: docs, kind: "code", question: "Q1?" }, "a-1"));
      }
      if (message?.role === "toolResult" && message.toolName === "ask" && asked < 4) {
        const question = `Q${asked + 1}?`;
        return callTools(toolCall("ask", { to: docs, kind: "code", question }, `a-${asked + 1}`));
      }
      const askId = /reply\(\{ askId: "([^"]+)"/.exec(text)?.[1];
      if (message?.role === "user" && askId !== undefined) {
        const who = text.includes("already asked") ? "parent" : "docs";
        return callTools(toolCall("reply", { askId, answer: `from ${who}` }, `r-${askId}`));
      }
      return answer("ok");
    });
    tree = t;
    docs = String(t.sibling.id);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    const answers = resultsOf(t.provider, "ask").map((text) => text.split("\n\n")[1]);
    expect(answers).toEqual(["from docs", "from docs", "from docs", "from parent"]);
  }, 20_000);
});

describe("the cheap pass (C5b)", () => {
  /** The child asks `to` once; whoever sees an ask replies "From the node." */
  function askOnce(to: () => string, question: string, escalate?: boolean) {
    return (request: CapturedRequest) => {
      const message = last(request);
      const text = message === undefined ? "" : textOf(message);
      if (message?.role === "user" && text === "start") {
        const args = { to: to(), kind: "code", question, ...(escalate ? { escalate } : {}) };
        return callTools(toolCall("ask", args, "ask-1"));
      }
      const askId = /reply\(\{ askId: "([^"]+)"/.exec(text)?.[1];
      if (message?.role === "user" && askId !== undefined) {
        return callTools(toolCall("reply", { askId, answer: "From the node." }, "reply-1"));
      }
      return answer("ok");
    };
  }

  async function recordDecision(t: Tree) {
    await t.journal.append({
      id: "d/docs/1",
      rootId: String(t.parent.id),
      nodeId: String(t.sibling.id),
      at: 1,
      type: "decision",
      decision: "Sessions expire after 30 minutes idle",
      reason: "matches the auth token lifetime",
    });
  }

  it("answers from the recipient's records without waking it", async () => {
    let docs = "";
    const cheap = vi.fn<CheapAnswer>(async () => ({
      kind: "answer",
      text: "After 30 minutes idle.",
      source: "d/docs/1",
    }));
    const t = await openTree(
      askOnce(() => docs, "When do sessions expire?"),
      undefined,
      undefined,
      { cheapAnswer: cheap },
    );
    tree = t;
    docs = String(t.sibling.id);
    await recordDecision(t);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(cheap).toHaveBeenCalledTimes(1);
    expect(cheap.mock.calls[0]?.[0].records.map((r) => r.id)).toEqual(["d/docs/1"]);
    expect(resultsOf(t.provider, "ask")[0]).toContain("After 30 minutes idle.");
    expect(resultsOf(t.provider, "ask")[0]).toContain("was not woken");
    // Docs got no turn: the parent's first turn and Tokens' two requests only.
    expect(t.provider.requests).toHaveLength(3);
    const answers = await t.journal.query({ rootId: String(t.parent.id), types: ["answer"] });
    expect(answers.map((e) => e.type === "answer" && [e.nodeId, e.source])).toEqual([
      [docs, "d/docs/1"],
    ]);
    expect(t.asks.all()).toEqual([]);
    // Docs' own chat still shows the question and the answer from its records, display only.
    const docsEntries = await t.sibling.entries({}, 50, undefined, ctx);
    const own = docsEntries.items.filter((entry) => entry.conversationId === t.sibling.id);
    expect(own.filter((entry) => (entry.model ?? []).length > 0)).toEqual([]);
    const shown = own.toSorted((a, b) => Number(a.id) - Number(b.id));
    expect(shown.map((entry) => [entry.kind, entry.data])).toEqual([
      [
        "canopy.child_question",
        {
          fromThreadId: String(t.child.id),
          title: "Tokens",
          summary: "When do sessions expire?",
          askId: expect.any(String),
        },
      ],
      [
        "canopy.question_answered",
        { askId: expect.any(String), answer: "After 30 minutes idle.", source: "d/docs/1" },
      ],
    ]);
    const asked = ChildQuestionEntryDataSchema.parse(shown[0]?.data);
    const answered = QuestionAnsweredEntryDataSchema.parse(shown[1]?.data);
    expect(answered.askId).toBe(asked.askId);
  }, 20_000);

  it("makes no model call when no record matches, and the node answers", async () => {
    const cheap = vi.fn<CheapAnswer>(async () => ({ kind: "unknown" }));
    const t = await openTree(
      askOnce(() => "parent", "Which color is the login button?"),
      undefined,
      undefined,
      { cheapAnswer: cheap },
    );
    tree = t;
    await recordDecision(t);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(cheap).not.toHaveBeenCalled();
    expect(resultsOf(t.provider, "ask")[0]).toContain("From the node.");
  }, 20_000);

  it("skips the search and the model on escalate: true", async () => {
    let docs = "";
    const cheap = vi.fn<CheapAnswer>(async () => ({
      kind: "answer",
      text: "After 30 minutes idle.",
      source: "d/docs/1",
    }));
    const t = await openTree(
      askOnce(() => docs, "When do sessions expire? The note did not say for refresh.", true),
      undefined,
      undefined,
      { cheapAnswer: cheap },
    );
    tree = t;
    docs = String(t.sibling.id);
    await recordDecision(t);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(cheap).not.toHaveBeenCalled();
    expect(resultsOf(t.provider, "ask")[0]).toContain("From the node.");
  }, 20_000);

  it("tries a Done recipient's records first, then sends the ask to its parent", async () => {
    let docs = "";
    const cheap = vi.fn<CheapAnswer>(async () => ({ kind: "unknown" }));
    const t = await openTree(
      askOnce(() => docs, "When do sessions expire?"),
      undefined,
      undefined,
      { cheapAnswer: cheap },
    );
    tree = t;
    docs = String(t.sibling.id);
    t.states.set(docs, "done");
    await recordDecision(t);
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(cheap).toHaveBeenCalledTimes(1);
    expect(resultsOf(t.provider, "ask")[0]).toBe(
      '[Answer from "Theme" (thread:1)]\n\nFrom the node.',
    );
    expect(detailsOf(t.provider, "ask")[0]).toMatchObject({
      answeredBy: { kind: "node", title: "Theme", shortId: "1" },
      answer: "From the node.",
    });
  }, 20_000);
});

describe("a Done recipient (C5b)", () => {
  it("answers from a reply-only fork: not reopened, no worktree, only reply", async () => {
    let docs = "";
    const t = await openTree(
      (request) => {
        const message = last(request);
        const text = message === undefined ? "" : textOf(message);
        if (message?.role === "user" && text === "start") {
          return callTools(
            toolCall("ask", { to: docs, kind: "code", question: "Where do docs live?" }, "ask-1"),
          );
        }
        // A tool change adds a system note after the question, so read the last user message.
        const question = request.messages.findLast((each) => each.role === "user");
        const askId = /reply\(\{ askId: "([^"]+)"/.exec(
          question === undefined ? "" : textOf(question),
        )?.[1];
        if (message?.role !== "toolResult" && askId !== undefined) {
          return callTools(toolCall("reply", { askId, answer: "Under docs/guide." }, "reply-1"));
        }
        return answer("ok");
      },
      undefined,
      undefined,
      { replyForks: true },
    );
    tree = t;
    docs = String(t.sibling.id);
    t.states.set(docs, "done");
    const run = await t.child.submit({ type: "input", content: "start" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toEqual([
      `[Answer from "Docs" (thread:${docs.slice(0, 6)})]\n\nUnder docs/guide.`,
    ]);
    expect(detailsOf(t.provider, "ask")).toEqual([
      {
        answeredBy: { kind: "node", threadId: docs, shortId: docs.slice(0, 6), title: "Docs" },
        answer: "Under docs/guide.",
      },
    ]);
    // The question reached a fork: offered only `reply`, told it is Done, no cwd.
    const forkRequest = t.provider.requests.find((request) =>
      request.messages.some(
        (message) => message.role === "user" && textOf(message).includes("You are Done"),
      ),
    );
    expect(forkRequest?.toolNames).toEqual(["reply"]);
    // Docs itself got no turn: its own chat only shows the question and its answer, display only.
    const docsEntries = await t.sibling.entries({}, 50, undefined, ctx);
    const own = docsEntries.items.filter((entry) => entry.conversationId === t.sibling.id);
    expect(own.filter((entry) => (entry.model ?? []).length > 0)).toEqual([]);
    const shown = own.toSorted((a, b) => Number(a.id) - Number(b.id));
    expect(shown.map((entry) => [entry.kind, entry.data])).toEqual([
      [
        "canopy.child_question",
        expect.objectContaining({ summary: "Where do docs live?", askId: expect.any(String) }),
      ],
      ["canopy.question_answered", { askId: expect.any(String), answer: "Under docs/guide." }],
    ]);
    // The answer is journaled as Docs'.
    const answers = await t.journal.query({ rootId: String(t.parent.id), types: ["answer"] });
    expect(answers.map((e) => e.nodeId)).toEqual([docs]);
    expect(t.asks.all()).toEqual([]);
  }, 20_000);

  it("names the node in the fork's replyFor doc", async () => {
    const t = await openTree(() => answer("ok"), undefined, undefined, { replyForks: true });
    tree = t;
    const open = createOpenReplyConversation({
      harness: t.harness,
      conversationOf: () => t.sibling.id,
      extension: () => undefined,
      context: ctx,
    });
    expect(await open({ nodeId: "x", askId: "a" })).toBeUndefined();
    const withExtension = createOpenReplyConversation({
      harness: t.harness,
      conversationOf: () => t.parent.id,
      extension: () => defineExtension({ name: "reply-test" }),
      context: ctx,
    });
    const forkId = await withExtension({ nodeId: String(t.parent.id), askId: "a" });
    if (forkId === undefined) throw new Error("no fork");
    expect(await t.harness.snapshot(ReplyForDocs, forkId, ctx)).toEqual({
      nodeId: String(t.parent.id),
      askId: "a",
    });
  }, 20_000);
});

describe("messages between a driver and its trees (multi-tree Grow FR-X)", () => {
  function script(request: CapturedRequest) {
    const message = last(request);
    const text = message === undefined ? "" : textOf(message);
    if (message?.role !== "user") return answer("ok");
    if (text === "head asks") {
      return callTools(
        toolCall("ask", { to: "driver", kind: "brief", question: "Split the API?" }, "ask-1"),
      );
    }
    if (text === "driver sends") {
      return callTools(toolCall("send", { to: "Theme", text: "Rename the tokens." }, "send-1"));
    }
    const askId = /reply\(\{ askId: "([^"]+)"/.exec(text)?.[1];
    if (askId !== undefined) {
      return callTools(toolCall("reply", { askId, answer: "Yes, two trees." }, "reply-1"));
    }
    return answer("ok");
  }

  it("a HEAD's ask wakes its driver, counts a wave, and gets the driver's reply", async () => {
    const t = await openTree(script, undefined, undefined, { driver: {} });
    tree = t;
    const run = await t.parent.submit({ type: "input", content: "head asks" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "ask")).toEqual([
      `[Answer from "Docs" (thread:${String(t.sibling.id).slice(0, 6)})]\n\nYes, two trees.`,
    ]);
    expect(t.driverCalls).toEqual([`wave:${String(t.sibling.id)}`]);
  }, 20_000);

  it("at the wave cap, the ask goes to the user with the reason, and nothing wakes the driver", async () => {
    const t = await openTree(script, undefined, undefined, {
      driver: { capReason: "the driver used its 3 waves" },
    });
    tree = t;
    const before = t.provider.requests.length;
    const run = await t.parent.submit({ type: "input", content: "head asks" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    // The tool result ends the run, so only the HEAD's conversation shows it.
    const seen = (await t.parent.context(ctx)).messages.flatMap((message) =>
      message.role === "toolResult" && message.toolName === "ask" ? [textOf(message)] : [],
    );
    expect(seen[0]).toContain("This went to the user: the driver used its 3 waves.");
    expect(t.driverCalls).toEqual([]);
    // The HEAD's ask request, which the tool result ended; the driver ran none.
    expect(t.provider.requests.length - before).toBe(1);
  }, 20_000);

  it("the driver's send to a Done HEAD reopens the feature and wakes the HEAD", async () => {
    const t = await openTree(script, undefined, undefined, { driver: { ended: { kind: "done" } } });
    tree = t;
    const run = await t.sibling.submit({ type: "input", content: "driver sends" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "send")[0]).toContain("it runs a turn to act on it");
    expect(t.driverCalls).toEqual([`reopen:${String(t.parent.id)}`]);
  }, 20_000);

  it("the driver's send to a merged tree is refused with the plan to follow", async () => {
    const t = await openTree(script, undefined, undefined, {
      driver: { ended: { kind: "merged", planId: "plan-1" } },
    });
    tree = t;
    const run = await t.sibling.submit({ type: "input", content: "driver sends" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "send")).toEqual([
      '"Theme" is merged. Propose a new tree with after: ["plan-1"].',
    ]);
    expect(t.driverCalls).toEqual([]);
  }, 20_000);
});

describe("a driver and its pi trees (option1-rewrite slice 39f)", () => {
  function script(request: CapturedRequest) {
    const message = last(request);
    const text = message === undefined ? "" : textOf(message);
    if (message?.role !== "user") return answer("ok");
    if (text === "driver sends") {
      return callTools(toolCall("send", { to: "Search", text: "Index titles too." }, "send-1"));
    }
    if (text === "driver asks") {
      return callTools(
        toolCall("ask", { to: "Search", kind: "brief", question: "Done yet?" }, "ask-1"),
      );
    }
    return answer("ok");
  }

  it("the driver's send to a pi HEAD goes through the pi engine and is journaled", async () => {
    const t = await openTree(script, undefined, undefined, { driver: {}, piHead: true });
    tree = t;
    const run = await t.sibling.submit({ type: "input", content: "driver sends" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "send")[0]).toContain('Delivered to "Search"');
    expect(t.piDelivered).toEqual([
      {
        headId: "pt_search",
        requestId: expect.stringMatching(/^node-send:/),
        text: `[Message from "Docs" (thread:${String(t.sibling.id).slice(0, 6)})]\n\nIndex titles too.`,
      },
    ]);
    const sent = await t.journal.query({ rootId: "improve", types: ["send"] });
    expect(sent).toEqual([
      expect.objectContaining({
        to: { kind: "node", nodeId: "pt_search" },
        delivered: true,
      }),
    ]);
  }, 20_000);

  it("the driver's ask to a pi HEAD is refused", async () => {
    const t = await openTree(script, undefined, undefined, { driver: {}, piHead: true });
    tree = t;
    const run = await t.sibling.submit({ type: "input", content: "driver asks" }, ctx);
    expect((await run.wait(ctx)).status).toBe("done");
    expect(resultsOf(t.provider, "ask")[0]).toContain("runs on pi and takes no ask");
    expect(t.piDelivered).toEqual([]);
  }, 20_000);
});
