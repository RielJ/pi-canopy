// @ts-nocheck CP3a-2: retype to contract rows
import { forkGroup } from "@/mocks/fork-fixtures";
import { describe, expect, it } from "vitest";
import { NO_PLACEMENT, placeGroups } from "../fork-placement";
import type { TranscriptRow } from "../transcript-model";

const rows: TranscriptRow[] = [
  { kind: "earlier", key: "earlier" },
  { kind: "notice", key: "3", notice: "compaction", text: "compacted" },
  { kind: "notice", key: "5", notice: "reset", text: "reset" },
  { kind: "gap", key: "gap-5" },
  { kind: "notice", key: "9", notice: "reset", text: "reset" },
  { kind: "live", key: "live" },
];

/** A settled group: it draws at its anchor. */
const group = (id: string, anchorEntryId: string) =>
  forkGroup({ id, anchorEntryId, branches: [], state: "settled" });

describe("placeGroups", () => {
  it("returns the shared empty placement without groups", () => {
    expect(placeGroups(rows, [])).toBe(NO_PLACEMENT);
  });

  it("puts an open group under the last row, whatever its anchor", () => {
    const open = forkGroup({ id: "g-open", anchorEntryId: "3", branches: [], state: "open" });
    const placement = placeGroups(rows, [open, group("g-done", "3")]);
    expect(placement.open.map((g) => g.id)).toEqual(["g-open"]);
    expect(placement.byRow.get("3")?.map((g) => g.id)).toEqual(["g-done"]);
    expect(placement.before).toEqual([]);
  });

  it("puts a group under its anchor's row, or the last entry row before it", () => {
    const placement = placeGroups(rows, [group("a", "5"), group("b", "7"), group("c", "5")]);
    expect(placement.byRow.get("5")?.map((g) => g.id)).toEqual(["a", "b", "c"]);
    expect(placement.before).toEqual([]);
  });

  it("puts a group anchored past the last entry under that entry, never under the live row", () => {
    expect(
      placeGroups(rows, [group("a", "40")])
        .byRow.get("9")
        ?.map((g) => g.id),
    ).toEqual(["a"]);
  });

  it("puts groups anchored before the loaded window above the first row", () => {
    const placement = placeGroups(rows, [group("a", "1"), group("b", "not-an-entry")]);
    expect(placement.before.map((g) => g.id)).toEqual(["a", "b"]);
    expect(placement.byRow.size).toBe(0);
  });
});
