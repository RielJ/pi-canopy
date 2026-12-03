import { describe, expect, it } from "vitest";
import { longTranscript, TranscriptBuilder } from "./vcc-fixtures";
import { vccInput } from "./vcc-input";
import { calibration, capSummary, SUMMARY_CHARS_MAX, vccSummary } from "./vcc-summary";

function smallNode() {
  const t = new TranscriptBuilder(700);
  t.user("Fix the login redirect after sign-in");
  const readId = t.call({
    name: "read",
    args: { path: "src/auth/login.ts" },
    result: "export function login() { redirect('/'); }",
    text: "Reading the login handler.",
    contextTokens: 12_000,
  });
  t.call({
    name: "edit",
    args: { path: "src/auth/login.ts", oldText: "'/'", newText: "next" },
    result: "ok",
  });
  return { t, readId };
}

describe("vccSummary", () => {
  it("keeps the goal, the touched file and entry-id refs", () => {
    const { t, readId } = smallNode();
    const summary = vccSummary(vccInput(t.entries));
    expect(summary).toContain("Fix the login redirect");
    expect(summary).toContain("src/auth/login.ts");
    expect(summary).toContain(`(#${readId})`);
    expect(summary).toMatch(/`vcc_recall`/);
  });

  it("is deterministic", () => {
    const input = vccInput(smallNode().t.entries);
    expect(vccSummary(input)).toBe(vccSummary(input));
  });

  it("folds an earlier summary in", () => {
    const first = vccSummary(vccInput(smallNode().t.entries));
    const t = new TranscriptBuilder(900);
    t.add("pi.compaction", [
      {
        role: "user",
        content: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${first}\n</summary>`,
        timestamp: 0,
      },
    ]);
    t.call({ name: "write", args: { path: "src/auth/next.ts", content: "x" }, result: "ok" });
    const merged = vccSummary(vccInput(t.entries));
    expect(merged).toContain("src/auth/login.ts");
    expect(merged).toContain("src/auth/next.ts");
    expect(merged.match(/Use `vcc_recall` to search/g)).toHaveLength(1);
  });

  it("summarizes a 720k-char transcript under the cap in under 500 ms", () => {
    const input = vccInput(longTranscript(720_000).entries);
    // Warm the JIT once: a cold first run on a loaded machine measured 800 ms; warm runs take < 10 ms.
    vccSummary(input);
    const start = performance.now();
    const summary = vccSummary(input);
    const elapsed = performance.now() - start;
    expect(summary.length).toBeLessThanOrEqual(SUMMARY_CHARS_MAX);
    expect(summary).toContain("export-to-CSV");
    expect(elapsed).toBeLessThan(500);
  });
});

describe("calibration", () => {
  it("is calibrated on the newest assistant usage", () => {
    expect(calibration(vccInput(smallNode().t.entries)).mode).toBe("calibrated");
  });

  it("falls back to the heuristic without usage", () => {
    const t = new TranscriptBuilder();
    t.user("hi");
    expect(calibration(vccInput(t.entries)).mode).toBe("heuristic");
  });
});

describe("capSummary", () => {
  const SEP = "\n\n---\n\n";
  const brief = Array.from({ length: 50 }, (_, i) => `[assistant] line ${i}`).join("\n");
  const summary = `[Files And Changes]\n- a.ts${SEP}${brief}${SEP}Use recall.`;

  it("returns a summary under the cap unchanged", () => {
    expect(capSummary(summary, summary.length)).toBe(summary);
  });

  it("drops the oldest brief lines and keeps the sections and the note", () => {
    const capped = capSummary(summary, summary.length - 200);
    expect(capped.length).toBeLessThanOrEqual(summary.length - 200);
    expect(capped).toMatch(/^\[Files And Changes\]/);
    expect(capped).toMatch(/Use recall\.$/);
    expect(capped).toContain("[assistant] line 49");
    expect(capped).not.toContain("[assistant] line 0\n");
    expect(capped).toMatch(/\.\.\.\(\d+ earlier lines omitted\)/);
  });
});
