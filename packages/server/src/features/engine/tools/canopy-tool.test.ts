import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { tempDir } from "@/features/build/testing/git-fixture";
import { docKind } from "@/features/engine/ports/tree-store";
import {
  type MemoryNodeEngine,
  type MemoryTreeStore,
  memoryNodeEngine,
  memoryTreeStore,
} from "@/features/engine/ports/testing/memory-ports";
import {
  openToolHarness,
  resultText,
  type ToolHarness,
} from "@/features/runs/tools/testing/tool-harness";
import { ToolDescriptor } from "@pi-canopy/host/protocol/messages";
import {
  type CanopyPorts,
  type CanopyTool,
  callKey,
  defineCanopyTool,
  runCanopyToolCall,
  toolError,
  toolText,
  toToolDescriptor,
} from "./canopy-tool";
import { toDurableTool } from "./to-durable-tool";

/**
 * The sample: leaves a note in the caller's tree and tells its parent, in one transaction. Written
 * once against the ports; the tests below run it on Durable and through the pi host descriptor.
 */
const Note = docKind("sample.note", z.object({ text: z.string(), by: z.string() }));

const leaveNote: CanopyTool = defineCanopyTool({
  name: "leave_note",
  label: "Leave note",
  description: "Leave a note for your parent node.",
  args: z.object({ text: z.string().min(1) }),
  replay: "safe",
  execute: async ({ text }, call, { store }) => {
    const node = await store.node(call.nodeId);
    if (node === undefined) return toolError("This conversation is not a node of a tree.");
    const parent = node.parentId === undefined ? undefined : await store.node(node.parentId);
    await store.transact(async (tx) => {
      await tx.put(Note, { scope: node.treeId, key: callKey(call) }, { text, by: node.title });
      if (parent !== undefined) {
        await tx.send({
          nodeId: parent.id,
          requestId: `note:${callKey(call)}`,
          kind: "followUp",
          text: `${node.title} left a note: ${text}`,
        });
      }
    });
    return toolText(parent === undefined ? "Noted." : `Noted for ${parent.title}.`, {
      parentId: parent?.id ?? null,
    });
  },
});

function fakePorts(childId: string): {
  ports: CanopyPorts;
  store: MemoryTreeStore;
  engine: MemoryNodeEngine;
} {
  const store = memoryTreeStore();
  const engine = memoryNodeEngine();
  store.addNode({
    id: "head",
    treeId: "head",
    parentId: undefined,
    projectId: "p1",
    title: "HEAD",
    role: "feature_head",
  });
  store.addNode({
    id: childId,
    treeId: "head",
    parentId: "head",
    projectId: "p1",
    title: "Parser",
    role: "feature_build",
  });
  return { ports: { store, engine }, store, engine };
}

let dir: string | undefined;
let h: ToolHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("a canopy tool on Pi Durable", () => {
  it("runs through toDurableTool against the ports", async () => {
    dir = await tempDir("canopy-tool-");
    let fake: ReturnType<typeof fakePorts> | undefined;
    h = await openToolHarness({
      dir,
      tools: [
        toDurableTool(leaveNote, {
          ports: () => {
            if (fake === undefined) throw new Error("ports read before the test set them");
            return fake.ports;
          },
        }),
      ],
    });
    const nodeId = String(h.conversation.id);
    fake = fakePorts(nodeId);

    const result = await h.call("leave_note", { text: "tokens are ready" });

    expect(result.isError).toBe(false);
    expect(resultText(result)).toBe("Noted for HEAD.");
    expect(result.details).toEqual({ parentId: "head" });
    const callId = result.toolCallId;
    expect([...fake.store.dump().values()]).toEqual([{ text: "tokens are ready", by: "Parser" }]);
    expect(fake.store.outbox).toEqual([
      {
        nodeId: "head",
        requestId: `note:${nodeId}:${callId}`,
        kind: "followUp",
        text: "Parser left a note: tokens are ready",
      },
    ]);
  });

  it("returns invalid arguments to the model and writes nothing", async () => {
    dir = await tempDir("canopy-tool-");
    const fake = fakePorts("unused");
    h = await openToolHarness({
      dir,
      tools: [toDurableTool(leaveNote, { ports: () => fake.ports })],
    });

    const result = await h.call("leave_note", { text: "" });

    expect(result.isError).toBe(true);
    expect(fake.store.dump().size).toBe(0);
  });
});

describe("a canopy tool through the pi host descriptor", () => {
  it("describes itself in the host protocol's shape", () => {
    const descriptor = toToolDescriptor(leaveNote);
    expect(ToolDescriptor.parse(descriptor)).toEqual(descriptor);
    expect(descriptor.parameters).toMatchObject({
      type: "object",
      properties: { text: { type: "string", minLength: 1 } },
      required: ["text"],
    });
    expect(descriptor.parameters).not.toHaveProperty("$schema");
  });

  it("runs a canopy.tool call with the same effects as on Durable", async () => {
    const fake = fakePorts("pt_child");
    const call = { nodeId: "pt_child", toolCallId: "toolu_1", now: () => 0 };

    const result = await runCanopyToolCall({
      tools: [leaveNote],
      name: "leave_note",
      rawArgs: { text: "tokens are ready" },
      call,
      ports: fake.ports,
    });

    expect(result).toEqual(toolText("Noted for HEAD.", { parentId: "head" }));
    expect([...fake.store.dump().values()]).toEqual([{ text: "tokens are ready", by: "Parser" }]);
    expect(fake.store.outbox).toEqual([
      {
        nodeId: "head",
        requestId: "note:pt_child:toolu_1",
        kind: "followUp",
        text: "Parser left a note: tokens are ready",
      },
    ]);
  });

  it("refuses a tool the node was not given", async () => {
    const fake = fakePorts("pt_child");
    const result = await runCanopyToolCall({
      tools: [],
      name: "leave_note",
      rawArgs: { text: "x" },
      call: { nodeId: "pt_child", toolCallId: "toolu_1", now: () => 0 },
      ports: fake.ports,
    });
    expect(result).toEqual(toolError("Tool leave_note is not available to this node."));
    expect(fake.store.outbox).toEqual([]);
  });
});
