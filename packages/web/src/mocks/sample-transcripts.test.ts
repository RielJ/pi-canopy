import { describe, expect, it } from "vitest";
import { parseThreadValue } from "@/features/sync/thread-view";
import { sampleData } from "./fixtures";

describe("sampleData transcripts", () => {
  const data = sampleData(0);
  const views = data.threads.map((thread) => ({
    id: thread.id,
    view: parseThreadValue(data.threadViews[thread.id]),
  }));
  const entries = views.flatMap(({ view }) => view.entries);
  const json = JSON.stringify(entries);
  /** The serialized entries of one kind, so the checks need no narrowing of the message union. */
  const ofKind = (kind: string) =>
    entries.filter((entry) => entry.kind === kind).map((entry) => JSON.stringify(entry));

  it("gives every chat a transcript that parses like a server frame", () => {
    const empty = views.filter(({ view }) => view.entries.length === 0).map(({ id }) => id);
    expect(empty).toEqual([]);
  });

  it("covers markdown, images, tool calls (one failed) and a long chat", () => {
    expect(json).toMatch(/\\n## /);
    expect(json).toContain("```ts");
    expect(json).toContain("|---|");
    expect(json).toMatch(/\\n1\. /);
    expect(ofKind("pi.user").some((entry) => entry.includes('"type":"image"'))).toBe(true);
    const results = ofKind("pi.tool-result");
    expect(results.some((entry) => entry.includes('"isError":true'))).toBe(true);
    expect(results.some((entry) => entry.includes('"isError":false'))).toBe(true);
    expect(Math.max(...views.map(({ view }) => view.entries.length))).toBeGreaterThanOrEqual(40);
  });
});
