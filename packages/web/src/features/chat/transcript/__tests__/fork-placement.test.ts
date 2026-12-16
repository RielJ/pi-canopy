import { forkGroup } from "@/mocks/fork-fixtures";
import { earlierRow, gapRow, liveRow, noticeRow, textPart } from "@/mocks/row-builder";
import { assistantEntry, userEntry } from "@/mocks/thread-fixtures";
import { describe, expect, it } from "vitest";
import { NO_PLACEMENT, placeGroups } from "../fork-placement";
import type { TranscriptRow } from "../transcript-model";

const rows: TranscriptRow[] = [
  earlierRow({ seq: 0, before: "u3" }),
  userEntry(3, "Which router?"),
  assistantEntry(4, { parts: [textPart("Two options.")], turnEnd: true }),
  noticeRow({ seq: 5, notice: "reset" }),
  gapRow({ seq: 6, before: "n5", after: "a9" }),
  assistantEntry(9, { parts: [textPart("Chose one.")], turnEnd: true }),
  liveRow({ seq: 10, parts: [textPart("Typing")] }),
];

/** A settled group: it draws at its anchor. */
const group = (id: string, anchorKey: string) =>
  forkGroup({ id, anchorKey, branches: [], state: "settled" });

describe("placeGroups", () => {
  it("returns the shared empty placement without groups", () => {
    expect(placeGroups(rows, [])).toBe(NO_PLACEMENT);
  });

  it("puts an open group under the last row, whatever its anchor", () => {
    const open = forkGroup({ id: "g-open", anchorKey: "u3", branches: [], state: "open" });
    const placement = placeGroups(rows, [open, group("g-done", "u3")]);
    expect(placement.open.map((g) => g.id)).toEqual(["g-open"]);
    expect(placement.byRow.get("u3")?.map((g) => g.id)).toEqual(["g-done"]);
    expect(placement.before).toEqual([]);
  });

  it("puts groups under the row whose key is their anchor, in creation order", () => {
    const placement = placeGroups(rows, [group("a", "a4"), group("b", "n5"), group("c", "a4")]);
    expect(placement.byRow.get("a4")?.map((g) => g.id)).toEqual(["a", "c"]);
    expect(placement.byRow.get("n5")?.map((g) => g.id)).toEqual(["b"]);
    expect(placement.before).toEqual([]);
  });

  it("puts groups whose anchor row is not loaded above the first row", () => {
    const placement = placeGroups(rows, [group("a", "u1"), group("b", "a40")]);
    expect(placement.before.map((g) => g.id)).toEqual(["a", "b"]);
    expect(placement.byRow.size).toBe(0);
  });
});
