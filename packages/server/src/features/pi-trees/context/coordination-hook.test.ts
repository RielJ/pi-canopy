import { describe, expect, it } from "vitest";
import { memoryTreeStore } from "@/features/engine/ports/testing/memory-ports";
import { AskDocs, type OpenAsk, treeDoc } from "@/features/journal/node-messages/node-message-docs";
import {
  COORDINATION_CHARS_MAX,
  COORDINATION_HEADER,
  readCoordination,
  renderCoordination,
} from "./coordination-hook";

const ask = (askId: string, from: string, to: string, at: number, answer?: string): OpenAsk => ({
  askId,
  from,
  to,
  question: `q ${askId}`,
  at,
  ...(answer === undefined ? {} : { answer: { text: answer, by: to, at: at + 1 } }),
});

const title = (id: string) => `"${id.toUpperCase()}" (${id})`;

describe("renderCoordination", () => {
  it("lists the node's asks oldest first, answered or pending, and skips other nodes' asks", () => {
    const text = renderCoordination({
      nodeId: "a",
      asks: [ask("k2", "b", "a", 20), ask("k1", "a", "h", 10, "use JWT"), ask("k3", "b", "h", 5)],
      title,
    });
    expect(text).toBe(
      [
        COORDINATION_HEADER,
        '- You asked "H" (h) (ask k1): q k1',
        "  Answer: use JWT",
        '- "B" (b) asked you (ask k2): q k2',
        '  Pending: answer with reply({ askId: "k2", answer }).',
        "[/Coordination]",
      ].join("\n"),
    );
  });

  it("gives nothing for a node with no asks", () => {
    expect(renderCoordination({ nodeId: "a", asks: [ask("k", "b", "h", 1)], title })).toBe(
      undefined,
    );
  });

  it("over the limit drops the oldest answered asks and keeps every open one", () => {
    const long = "x".repeat(1_100);
    const asks = Array.from({ length: 10 }, (_, index) =>
      ask(`k${index}`, "a", "h", index, index === 0 ? undefined : long),
    );
    const text = renderCoordination({ nodeId: "a", asks, title }) ?? "";
    expect(text.length).toBeLessThanOrEqual(COORDINATION_CHARS_MAX);
    expect(text).toContain("(ask k0)");
    expect(text).toContain("Pending: the answer arrives as a message.");
    expect(text).not.toContain("(ask k1)");
    expect(text).toContain("(ask k9)");
    expect(text).toMatch(/\(\d+ older answered asks left out\)/);
  });
});

describe("readCoordination", () => {
  it("reads the tree's asks and names nodes by title", async () => {
    const store = memoryTreeStore();
    for (const [id, parentId] of [
      ["h", undefined],
      ["a", "h"],
    ] as const) {
      store.addNode({
        id,
        treeId: "h",
        parentId,
        projectId: "p",
        title: `T${id}`,
        role: "plain_build",
      });
    }
    await store.transact((tx) => tx.put(AskDocs, treeDoc("h", "k1"), ask("k1", "a", "h", 1)));
    expect(await readCoordination(store, "a")).toContain('- You asked "Th" (h) (ask k1): q k1');
    expect(await readCoordination(store, "h")).toContain('- "Ta" (a) asked you (ask k1)');
    expect(await readCoordination(store, "zz")).toBeUndefined();
  });
});
