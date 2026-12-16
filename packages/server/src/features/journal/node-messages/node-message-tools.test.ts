import { JournalEntrySchema } from "@pi-canopy/shared/journal/journal";
import { beforeEach, describe, expect, it } from "vitest";
import {
  memoryNodeEngine,
  memoryTreeStore,
  type MemoryTreeStore,
} from "@/features/engine/ports/testing/memory-ports";
import type { NodeRecord } from "@/features/engine/ports/tree-store";
import type { CanopyToolResult } from "@/features/engine/tools/canopy-tool";
import { childKey, PiChildDocs } from "@/features/pi-trees/children/children";
import { PiDriverMailDocs } from "@/features/pi-trees/driver/driver-mail";
import { driverKey, PiDriverDocs } from "@/features/pi-trees/milestones/pi-milestones";
import { AskDocs, JournalDocs, treeDoc } from "./node-message-docs";
import { createNodeMessageTools } from "./node-message-tools";

let store: MemoryTreeStore;

function node(id: string, over: Partial<NodeRecord> = {}): NodeRecord {
  const record: NodeRecord = {
    id,
    treeId: "pt_head",
    parentId: "pt_head",
    projectId: "p1",
    title: id,
    role: "plain_build",
    ...over,
  };
  store.addNode(record);
  return record;
}

beforeEach(() => {
  store = memoryTreeStore();
  node("pt_head", { parentId: undefined, title: "Auth", role: "feature_head" });
  node("pt_api", { title: "API" });
  node("pt_ui", { title: "UI" });
  node("pt_other", {
    treeId: "pt_other",
    parentId: undefined,
    title: "Billing",
    role: "feature_head",
  });
  node("pt_far", { treeId: "pt_far", parentId: undefined, projectId: "p2", title: "Elsewhere" });
});

const tools = createNodeMessageTools();

async function call(
  name: string,
  args: unknown,
  nodeId: string,
  toolCallId = "c1",
): Promise<CanopyToolResult> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  return tool.run(
    args,
    { nodeId, toolCallId, now: () => 5 },
    { store, engine: memoryNodeEngine() },
  );
}

function text(result: CanopyToolResult): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("report", () => {
  it("journals the report and queues it for the parent after its turn", async () => {
    const result = await call("report", { text: "Login route done." }, "pt_api");

    expect(result.isError).toBe(false);
    expect(text(result)).toBe("Reported to Auth (pt_head).");
    expect(store.outbox).toEqual([
      {
        nodeId: "pt_head",
        requestId: "msg:pt_api:c1",
        kind: "prompt",
        text: "[report from API (pt_api)]\n\nLogin route done.",
        whenBusy: "followUp",
      },
    ]);
    expect(await store.read(JournalDocs, treeDoc("pt_head", "report:pt_api:c1"))).toMatchObject({
      type: "send",
      nodeId: "pt_api",
      to: { kind: "parent" },
      delivered: true,
    });
  });

  it("keeps a HEAD's report in the journal for the user and wakes nobody", async () => {
    const result = await call("report", { text: "Feature ready." }, "pt_head");

    expect(text(result)).toBe("Reported to the user.");
    expect(store.outbox).toEqual([]);
    const entry = JournalEntrySchema.parse(
      await store.read(JournalDocs, treeDoc("pt_head", "report:pt_head:c1")),
    );
    expect(entry).toMatchObject({ type: "send", to: { kind: "you" }, text: "Feature ready." });
  });

  it("queues nothing more when the call is replayed", async () => {
    await call("report", { text: "Once." }, "pt_api");
    const again = await call("report", { text: "Once." }, "pt_api");

    expect(text(again)).toBe("Reported to Auth (pt_head).");
    expect(store.outbox).toHaveLength(1);
  });

  it("clips the journal copy and delivers the full text", async () => {
    const long = "x".repeat(1000);
    await call("report", { text: long }, "pt_api");

    const entry = JournalEntrySchema.parse(
      await store.read(JournalDocs, treeDoc("pt_head", "report:pt_api:c1")),
    );
    expect(entry.type === "send" && entry.text.length).toBe(400);
    expect(store.outbox[0]?.text.endsWith(long)).toBe(true);
  });
});

describe("message_node", () => {
  it("reaches another tree's HEAD in the project by title", async () => {
    const result = await call("message_node", { to: "billing", text: "Invoices use v2." }, "pt_ui");

    expect(text(result)).toBe("Sent to Billing (pt_other).");
    expect(store.outbox).toEqual([
      expect.objectContaining({
        nodeId: "pt_other",
        kind: "prompt",
        whenBusy: "followUp",
        text: "[message from UI (pt_ui), in another tree]\n\nInvoices use v2.",
      }),
    ]);
  });

  it("refuses nodes that are not another tree's HEAD in the project", async () => {
    for (const to of ["pt_api", "pt_head", "Elsewhere"]) {
      const result = await call("message_node", { to, text: "hi" }, "pt_ui");
      expect({ to, isError: result.isError }).toEqual({ to, isError: true });
      expect({ to, text: text(result) }).toEqual({
        to,
        text: expect.stringContaining("other trees' HEADs only"),
      });
    }
    expect(store.outbox).toEqual([]);
  });
});

describe("a HEAD and its driver (slice 39f)", () => {
  async function launchedBy(driverId: string): Promise<void> {
    await store.transact((tx) => tx.put(PiDriverDocs, driverKey("pt_head"), { driverId }));
  }

  it("sends a HEAD's report to the driver that launched its tree", async () => {
    await launchedBy("77");

    const result = await call("report", { text: "Feature ready." }, "pt_head");

    expect(text(result)).toBe("Reported to the driver.");
    // The driver is a thread: the report waits in the mailbox, not the pi outbox.
    expect(store.outbox).toEqual([]);
    expect(await store.list(PiDriverMailDocs, "driver-mail")).toEqual([
      {
        key: "report:pt_head:c1",
        value: {
          driverId: "77",
          fromId: "pt_head",
          fromTitle: "Auth",
          text: "Feature ready.",
          at: 5,
        },
      },
    ]);
    expect(await store.read(JournalDocs, treeDoc("pt_head", "report:pt_head:c1"))).toMatchObject({
      to: { kind: "node", nodeId: "77" },
      delivered: true,
    });

    await call("report", { text: "Feature ready." }, "pt_head");
    expect(await store.list(PiDriverMailDocs, "driver-mail")).toHaveLength(1);
  });

  it("lets only the HEAD message the driver", async () => {
    await launchedBy("77");

    const head = await call("message_node", { to: "Driver", text: "Need a decision." }, "pt_head");
    const child = await call("message_node", { to: "driver", text: "Me too." }, "pt_api");

    expect(text(head)).toBe("Sent to the driver.");
    expect(child.isError).toBe(true);
    expect(text(child)).toContain("Only the HEAD reaches the driver");
    expect(
      (await store.list(PiDriverMailDocs, "driver-mail")).map((mail) => mail.value.text),
    ).toEqual(["Need a decision."]);
  });

  it("tells a HEAD with no driver so", async () => {
    const result = await call("message_node", { to: "driver", text: "hi" }, "pt_head");

    expect(result.isError).toBe(true);
    expect(text(result)).toBe("No driver launched this tree.");
  });
});

describe("ask and reply", () => {
  it("steers the question into the node asked and the answer back to the asker", async () => {
    const asked = await call(
      "ask",
      { to: "UI", kind: "code", question: "Which route serves login?" },
      "pt_api",
      "q1",
    );
    expect(text(asked)).toBe(
      "Asked UI (pt_ui) (ask id pt_api:q1). The answer arrives as a message.",
    );
    expect(store.outbox[0]).toMatchObject({ nodeId: "pt_ui", kind: "prompt", whenBusy: "steer" });
    expect(store.outbox[0]?.text).toContain('reply({ askId: "pt_api:q1", answer })');

    const answered = await call(
      "reply",
      { askId: "pt_api:q1", answer: "/auth/login" },
      "pt_ui",
      "r1",
    );

    expect(text(answered)).toBe("Answer sent to API (pt_api).");
    expect(store.outbox[1]).toEqual({
      nodeId: "pt_api",
      requestId: "msg:pt_ui:r1",
      kind: "prompt",
      text: "[answer to pt_api:q1 from UI (pt_ui)]\n\n/auth/login",
      whenBusy: "steer",
    });
    expect(await store.read(AskDocs, treeDoc("pt_head", "pt_api:q1"))).toMatchObject({
      answer: { text: "/auth/login", by: "pt_ui" },
    });
  });

  it("asks the parent", async () => {
    await call("ask", { to: "parent", kind: "brief", question: "Mock the mailer?" }, "pt_api");
    expect(store.outbox[0]?.nodeId).toBe("pt_head");
  });

  it("refuses to ask a node remove_node dropped", async () => {
    await store.transact((tx) =>
      tx.put(PiChildDocs, childKey("pt_head", "pt_ui"), {
        parentId: "pt_head",
        title: "UI",
        brief: "x",
        dependsOn: [],
        state: "dropped",
        order: 1,
      }),
    );
    const result = await call("ask", { to: "UI", kind: "brief", question: "q?" }, "pt_api");
    expect(result.isError).toBe(true);
    expect(text(result)).toBe("UI (pt_ui) was removed from the tree and takes no questions.");
    expect(store.outbox).toEqual([]);
  });

  it("sends questions for the user to ask_user", async () => {
    for (const args of [
      { to: "you", kind: "brief", question: "q?" },
      { to: "parent", kind: "secret", question: "Token?" },
    ]) {
      const result = await call("ask", args, "pt_api");
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("ask_user");
    }
    const fromHead = await call("ask", { to: "parent", kind: "brief", question: "q?" }, "pt_head");
    expect(text(fromHead)).toContain("ask_user");
    expect(store.outbox).toEqual([]);
  });

  it("lets only the node asked reply, once", async () => {
    await call("ask", { to: "UI", kind: "code", question: "q?" }, "pt_api", "q1");

    const stranger = await call("reply", { askId: "pt_api:q1", answer: "a" }, "pt_head", "r1");
    expect(text(stranger)).toBe("Ask pt_api:q1 was not asked of you.");
    await call("reply", { askId: "pt_api:q1", answer: "a" }, "pt_ui", "r1");
    const replay = await call("reply", { askId: "pt_api:q1", answer: "a" }, "pt_ui", "r1");
    expect(replay.isError).toBe(false);
    const second = await call("reply", { askId: "pt_api:q1", answer: "b" }, "pt_ui", "r2");
    expect(text(second)).toBe("Ask pt_api:q1 is already answered.");
    expect(store.outbox.map((delivery) => delivery.nodeId)).toEqual(["pt_ui", "pt_api"]);
  });
});
