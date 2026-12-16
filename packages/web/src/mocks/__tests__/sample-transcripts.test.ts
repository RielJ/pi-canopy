import { ComposerStateSchema } from "@pi-canopy/shared/contract/transcript/composer";
import { ToolOutputTailSchema } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { TranscriptRowSchema } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import { describe, expect, it } from "vitest";
import { sampleTranscripts } from "../sample-transcripts";

describe("sample transcripts", () => {
  const transcripts = Object.entries(sampleTranscripts());

  it("has one transcript per sample chat", () => {
    expect(transcripts.length).toBeGreaterThanOrEqual(9);
  });

  it.each(transcripts)("%s parses with the contract schemas", (_id, view) => {
    for (const row of view.rows) expect(TranscriptRowSchema.parse(row)).toEqual(row);
    expect(ComposerStateSchema.parse(view.composer)).toEqual(view.composer);
    for (const tail of view.toolOutput) ToolOutputTailSchema.parse(tail);
    const keys = view.rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
    const seqs = view.rows.map((row) => row.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it("joins results into tool calls and keeps the live row's running call", () => {
    const views = Object.fromEntries(transcripts);
    const auth = views["t-auth"]?.rows.flatMap((row) =>
      row.kind === "assistant" ? row.parts : [],
    );
    const shell = auth?.find((part) => part.type === "toolCall" && part.id === "c3");
    expect(shell).toMatchObject({ kind: "shell", status: "error", exitCode: 1 });

    const docs = views["t-docs-build"];
    const live = docs?.rows.find((row) => row.kind === "live");
    expect(live?.parts.find((part) => part.type === "toolCall" && part.id === "e2")).toMatchObject({
      status: "running",
    });
    expect(docs?.rows.filter((row) => row.kind === "queued")).toHaveLength(2);
    expect(docs?.toolOutput[0]?.callId).toBe("e2");
    expect(docs?.composer.running).toBe(true);
  });
});
