import { describe, expect, it } from "vitest";
import { FinishArgsSchema, noteFrom, noteGaps, noteSummaryText, outsideOwns } from "../finish";

const args = FinishArgsSchema.parse({
  summary: "Added the parser",
  decisions: [{ decision: "Use zod", reason: "the repo already does" }],
  verify: "pnpm test parser",
});

describe("outsideOwns", () => {
  it("keeps files that are not an owned path or under one", () => {
    expect(outsideOwns(["src/a/x.ts", "src/a", "src/ab/y.ts", "README.md"], ["src/a"])).toEqual([
      "src/ab/y.ts",
      "README.md",
    ]);
  });
});

describe("noteFrom", () => {
  it("fills in the files from the diff and version 1 for each contract", () => {
    const note = noteFrom({
      args: FinishArgsSchema.parse({
        ...args,
        contracts: [{ name: "parse", path: "src/a/parse.ts", signature: "(s: string) => Ast" }],
      }),
      filesChanged: ["src/b.ts", "src/a/parse.ts"],
      owns: ["src/a"],
    });
    expect(note.filesChanged).toEqual(["src/a/parse.ts", "src/b.ts"]);
    expect(note.filesOutsideOwns).toEqual(["src/b.ts"]);
    expect(note.contracts[0]?.version).toBe(1);
    expect(note.gaps).toEqual([]);
  });

  it("counts nothing as outside when the node has no plan entry", () => {
    expect(noteFrom({ args, filesChanged: ["x.ts"], owns: undefined }).filesOutsideOwns).toEqual(
      [],
    );
  });
});

describe("noteSummaryText", () => {
  it("lists only the sections that have items", () => {
    const text = noteSummaryText(noteFrom({ args, filesChanged: [], owns: [] }));
    expect(text).toBe(
      "Added the parser\n\nDecisions:\n- Use zod (the repo already does)\n\nVerify: pnpm test parser",
    );
  });
});

describe("noteGaps", () => {
  it("reads back the gaps noteSummaryText wrote, and nothing from other summaries", () => {
    const withGaps = FinishArgsSchema.parse({ ...args, gaps: ["No e2e test", "Docs"] });
    const text = noteSummaryText(noteFrom({ args: withGaps, filesChanged: [], owns: [] }));
    expect(noteGaps(text)).toEqual(["No e2e test", "Docs"]);
    expect(noteGaps("Done by hand.")).toEqual([]);
  });
});
