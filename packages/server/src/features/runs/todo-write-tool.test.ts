import { describe, expect, it } from "vitest";
import { todoWriteResult } from "./todo-write-tool";

const item = (content: string, status: string) => ({ content, status });
const text = (result: ReturnType<typeof todoWriteResult>) =>
  (result.output ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");

describe("todo_write", () => {
  it("acknowledges a valid list in one line with the done count", () => {
    const result = todoWriteResult({
      items: [item("Parse", "done"), item("Render", "in_progress"), item("Test", "pending")],
    });
    expect(result.isError).toBeUndefined();
    expect(text(result)).toBe("Checklist saved: 1/3 done.");
  });

  it("accepts an empty list, which clears the checklist", () => {
    expect(text(todoWriteResult({ items: [] }))).toBe("Checklist saved: 0/0 done.");
  });

  it("rejects 21 items", () => {
    const items = Array.from({ length: 21 }, (_, n) => item(`Step ${n}`, "pending"));
    const result = todoWriteResult({ items });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^Checklist not saved: .*20/s);
  });

  it("rejects two in_progress items", () => {
    const result = todoWriteResult({
      items: [item("A", "in_progress"), item("B", "in_progress")],
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("At most one item can be in_progress.");
  });

  it("rejects empty or 201-character content and an unknown status", () => {
    for (const items of [
      [item("  ", "pending")],
      [item("x".repeat(201), "pending")],
      [item("A", "blocked")],
    ]) {
      expect(todoWriteResult({ items }).isError).toBe(true);
    }
  });
});
