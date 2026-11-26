import { describe, expect, it } from "vitest";
import { openTurns, outlineTurns } from "./outline-turns";
import type { OutlineItem } from "./transcript-model";

function line(kind: "user" | "reply", key: string, row: number): OutlineItem {
  return { kind, id: key, key, row, label: key, depth: kind === "user" ? 0 : 1 };
}

function heading(key: string, row: number, index: number): OutlineItem {
  return {
    kind: "heading",
    id: `${key}#${index}`,
    key,
    row,
    label: `${key} h${index}`,
    depth: 2,
    index,
  };
}

const ITEMS: OutlineItem[] = [
  line("user", "u1", 0),
  line("reply", "a1", 1),
  heading("a1", 1, 0),
  line("user", "u2", 2),
  line("reply", "a2", 3),
  line("user", "u3", 4),
];

describe("outlineTurns", () => {
  it("starts a turn at each user line and puts the reply and its headings under it", () => {
    const turns = outlineTurns(ITEMS);
    expect(turns.map((turn) => turn.head.id)).toEqual(["u1", "u2", "u3"]);
    expect(turns[0]?.children.map((item) => item.id)).toEqual(["a1", "a1#0"]);
    expect(turns[1]?.children.map((item) => item.id)).toEqual(["a2"]);
    expect(turns[2]?.children).toEqual([]);
  });

  it("gives a reply with no question above it a turn of its own", () => {
    const turns = outlineTurns([line("reply", "a0", 0), line("user", "u1", 1)]);
    expect(turns.map((turn) => [turn.head.id, turn.children.length])).toEqual([
      ["a0", 0],
      ["u1", 0],
    ]);
  });
});

describe("openTurns", () => {
  const turns = outlineTurns(ITEMS);

  it("opens only the turn that holds the active line", () => {
    expect(openTurns(turns, "a1#0", new Map())).toEqual(new Set(["u1"]));
    expect(openTurns(turns, "u2", new Map())).toEqual(new Set(["u2"]));
  });

  it("lets a turn the reader opened or closed by hand stay that way", () => {
    const overrides = new Map([
      ["u1", false],
      ["u3", true],
    ]);
    expect(openTurns(turns, "a1", overrides)).toEqual(new Set(["u3"]));
  });

  it("opens nothing on its own when no line is active", () => {
    expect(openTurns(turns, undefined, new Map())).toEqual(new Set());
  });
});
