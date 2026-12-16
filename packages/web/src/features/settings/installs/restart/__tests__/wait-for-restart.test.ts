import { describe, expect, it } from "vitest";
import { waitForRestart } from "../wait-for-restart";

/** A fake clock that `sleep` advances, and a probe that answers from a script. */
function harness(answers: boolean[]) {
  let time = 0;
  let probes = 0;
  return {
    get probes() {
      return probes;
    },
    options: {
      intervalMs: 500,
      upTimeoutMs: 2_000,
      timeoutMs: 5_000,
      sleep: async (ms: number) => {
        time += ms;
      },
      now: () => time,
      probe: async () => answers[Math.min(probes++, answers.length - 1)] ?? false,
    },
  };
}

describe("waitForRestart (W7)", () => {
  it("returns once the server went down and answers again", async () => {
    const run = harness([true, false, false, true]);
    await waitForRestart(run.options);
    expect(run.probes).toBe(4);
  });

  it("takes a server that never seemed down as restarted after upTimeoutMs", async () => {
    const run = harness([true]);
    await waitForRestart(run.options);
    expect(run.probes).toBe(4);
  });

  it("rejects when the server stays down past timeoutMs", async () => {
    const run = harness([false]);
    // `rejects.toThrow` reads an empty message here (jsdom's Error realm), so check the text.
    let error: unknown;
    try {
      await waitForRestart(run.options);
    } catch (caught) {
      error = caught;
    }
    expect(String(error)).toContain("has not come back");
    expect(run.probes).toBe(10);
  });
});
