/**
 * M3 masking as one extension: the cold-request trigger (`trigger.ts`) and the placeholder guard
 * (`placeholder-guard.ts`). Install it right after the context-economy extension, before any other
 * `beforeRequest` hook, so the trigger sees the request as Durable built it from storage.
 *
 * The trigger writes through the harness, which exists only after the extensions are built, so
 * the caller passes a function that opens the conversation.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  defineExtension,
  type Extension,
} from "@earendil-works/pi-durable";
import { createPlaceholderGuard } from "./placeholder-guard";
import { createMaskingTrigger, type MaskStep } from "./trigger";

export const MASKING_EXTENSION = "context-economy-masking";

/** `PI_CANOPY_MASKING=off` turns masking off; anything else (or unset) keeps it on. */
export function maskingEnabledFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["PI_CANOPY_MASKING"]?.trim().toLowerCase() !== "off";
}

export type MaskingLog = {
  readonly step: (step: MaskStep) => void;
  readonly writeFailed: (input: {
    readonly conversationId: number;
    readonly error: unknown;
  }) => void;
  readonly blocked: (input: { readonly conversationId: number; readonly tool: string }) => void;
};

export function createMaskingExtension(input: {
  /** Opens a conversation for the trigger's write; `undefined` until the harness exists. */
  readonly conversation: (
    id: ConversationId,
    context: Context,
  ) => Promise<Conversation | undefined>;
  readonly context: Context;
  readonly log: MaskingLog;
}): { readonly extension: Extension; readonly flush: () => Promise<void> } {
  const trigger = createMaskingTrigger({
    onStep: input.log.step,
    onWriteError: input.log.writeFailed,
    write: async ({ conversationId, entry }) => {
      const conversation = await input.conversation(conversationId, input.context);
      if (conversation === undefined) throw new Error(`conversation ${conversationId} not found`);
      const submission = await conversation.submit({ type: "write", entry }, input.context);
      const settled = await submission.wait(input.context);
      if (settled.status !== "done") throw new Error(`mask write ${settled.status}`);
    },
  });
  const extension = defineExtension({
    name: MASKING_EXTENSION,
    hooks: [trigger.hook, createPlaceholderGuard({ onBlock: input.log.blocked })],
  });
  return { extension, flush: trigger.flush };
}
