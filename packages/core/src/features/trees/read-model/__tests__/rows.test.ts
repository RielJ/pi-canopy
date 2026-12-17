import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { describe, expect, it } from "vitest";
import { EARLIER_KEY, pageRows, withEarlier } from "../rows";

const rows: TranscriptRow[] = [0, 1, 2, 3].map((seq) => ({
  kind: "notice",
  key: `n${seq}`,
  seq,
  notice: "compaction",
  text: `notice ${seq}`,
}));

describe("snapshot rows", () => {
  it("puts an earlier row before a page that has older rows", () => {
    const page = pageRows({ rows, query: { limit: 2 } });
    if (page.kind !== "page") throw new Error("no page");
    expect(page.more).toBe(true);
    const shown = withEarlier(page);
    expect(shown[0]).toEqual({ kind: "earlier", key: EARLIER_KEY, seq: 1.5, before: "n2" });
    expect(shown.slice(1).map((row) => row.key)).toEqual(["n2", "n3"]);
  });

  it("adds nothing when the page holds the whole transcript", () => {
    expect(withEarlier({ rows, more: false })).toEqual(rows);
    expect(withEarlier({ rows: [], more: true })).toEqual([]);
  });
});
