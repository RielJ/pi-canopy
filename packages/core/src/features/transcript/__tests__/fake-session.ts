import type { Capabilities } from "@pi-canopy/shared/harness";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { capabilityFlags } from "@/features/harness/port/capabilities";
import { EventLog } from "@/features/harness/port/event-log";
import { RequestIdSchema, type SessionId } from "@/features/harness/port/ids";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { FakeHarness, type FakeHarnessOptions } from "@/features/harness/fake/fake-harness";

export const say = (markdown: string): UserPart[] => [{ type: "text", markdown }];

/** A fake harness with one started session and a log of everything it emits. */
export async function fakeSession(options?: FakeHarnessOptions) {
  const harness = new FakeHarness(options);
  const started = await harness.start({
    cwd: "/repo",
    systemPrompt: "You are a node.",
    tools: [],
    guard: { folder: "/repo", writes: true },
    process: "shared",
  });
  if (!started.ok) throw new Error("start failed");
  const sessionId: SessionId = started.value;
  const capabilities: Capabilities = capabilityFlags(harness.capabilities);
  const log = new EventLog({ harness, sessionId });

  async function transcript(): Promise<readonly TranscriptEntry[]> {
    const result = await harness.transcript({ sessionId });
    if (!result.ok) throw new Error(`transcript failed: ${result.error.kind}`);
    return result.value;
  }

  /** Delivers to an idle session and waits for the turn to end. */
  async function runTurn(text: string, requestId: string) {
    const delivered = await harness.deliver({
      sessionId,
      requestId: RequestIdSchema.parse(requestId),
      parts: say(text),
      whenBusy: "followUp",
    });
    if (!delivered.ok || delivered.value.kind !== "started") throw new Error("no turn started");
    const { turnId } = delivered.value;
    await log.waitFor("turnEnded", (event) => event.turnId === turnId);
  }

  return { harness, sessionId, capabilities, log, transcript, runTurn };
}
