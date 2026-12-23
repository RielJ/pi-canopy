import type { OrdinalEntry } from "@pi-canopy/host/protocol/session-entries";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { activeBranch } from "./pi-transcript";

const ModelChange = z.object({
  type: z.literal("model_change"),
  provider: z.string().min(1),
  modelId: z.string().min(1),
});
const Reply = z.object({
  type: z.literal("message"),
  message: z.object({
    role: z.literal("assistant"),
    provider: z.string().min(1),
    model: z.string().min(1),
  }),
});
const ThinkingChange = z.object({
  type: z.literal("thinking_level_change"),
  thinkingLevel: z.string().min(1),
});

export interface SessionSettings {
  readonly model?: ModelRef;
  readonly thinkingLevel?: ThinkingLevel;
}

/**
 * What pi opens the session with: the last model and thinking level on its branch, as in
 * `getSessionContextSettings` of pi's `session-manager.js`. Absent when the file does not say.
 */
export function settingsFromEntries(entries: readonly OrdinalEntry[]): SessionSettings {
  let model: ModelRef | undefined;
  let thinkingLevel: ThinkingLevel | undefined;
  for (const entry of activeBranch(entries)) {
    const change = ModelChange.safeParse(entry);
    if (change.success) model = { provider: change.data.provider, id: change.data.modelId };
    const reply = Reply.safeParse(entry);
    if (reply.success) {
      model = { provider: reply.data.message.provider, id: reply.data.message.model };
    }
    const thinking = ThinkingChange.safeParse(entry);
    if (thinking.success) thinkingLevel = thinking.data.thinkingLevel;
  }
  return {
    ...(model === undefined ? {} : { model }),
    ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
  };
}
