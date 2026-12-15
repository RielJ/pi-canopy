/**
 * What the web draws from a `ConversationView`, without ids, timestamps, usage or provider
 * fields, so a view folded from a pi session compares with one captured from Pi Durable
 * (`durable-views.json`). Mirrors what `packages/web/src/features/chat/transcript/transcript-model.ts`
 * reads: entry kinds, message text, tool calls and results, stop reasons, and the run failure.
 * `pi.system` entries are dropped: the web draws nothing for them.
 */
import type { Message } from "@earendil-works/pi-ai";
import { z } from "zod";

/** What both Durable's `ConversationView` and the pi fold's `PiThreadView` provide. */
export interface ViewLike {
  readonly entries: readonly { readonly kind: string; readonly model?: readonly Message[] }[];
  readonly docs: Readonly<Record<string, unknown>>;
}

/**
 * The prompts of each golden scenario, in order. The scripted model answers them as
 * `packages/host/src/features/testing/scripted-extension.ts` describes; `compaction` then
 * compacts the session, and its prompts are long so the cut point falls after the first turn.
 */
export const GOLDEN_SCENARIOS = {
  text: ["say hello"],
  tool: ["use the probe"],
  error: ["fail now"],
  compaction: ["a".repeat(400), "b".repeat(400), "c".repeat(400)],
} as const satisfies Record<string, readonly string[]>;

export type GoldenScenario = keyof typeof GOLDEN_SCENARIOS;

export const GOLDEN_SCENARIO_NAMES = [
  "text",
  "tool",
  "error",
  "compaction",
] as const satisfies readonly GoldenScenario[];

export type NormalMessage =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      toolCalls: { id: string; name: string; arguments: unknown }[];
      stopReason: string;
      errorMessage?: string;
    }
  | { role: "toolResult"; toolCallId: string; toolName: string; text: string; isError: boolean };

export interface NormalEntry {
  kind: string;
  messages?: NormalMessage[];
}

export interface NormalView {
  entries: NormalEntry[];
  busy: boolean;
  runFailure?: { reason: string; detail?: string };
}

function textOf(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("");
}

function normalMessage(message: Message): NormalMessage | undefined {
  switch (message.role) {
    case "user":
      return { role: "user", text: textOf(message.content) };
    case "assistant":
      return {
        role: "assistant",
        text: textOf(message.content),
        toolCalls: message.content.flatMap((part) =>
          part.type === "toolCall"
            ? [{ id: part.id, name: part.name, arguments: part.arguments }]
            : [],
        ),
        stopReason: message.stopReason,
        ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
      };
    case "toolResult":
      return {
        role: "toolResult",
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        text: textOf(message.content),
        isError: message.isError,
      };
    default:
      return undefined;
  }
}

const LiveFields = z.object({
  run: z.unknown().optional(),
  runFailure: z.object({ reason: z.string(), detail: z.string().optional() }).optional(),
});

function liveOf(view: ViewLike): z.infer<typeof LiveFields> {
  return LiveFields.parse(view.docs["pi.live"] ?? {});
}

export function normalizeView(view: ViewLike): NormalView {
  const entries = view.entries.flatMap((entry): NormalEntry[] => {
    if (entry.kind === "pi.system") return [];
    // The summary text and its wrapping differ by design; the web draws a fixed line.
    if (entry.kind === "pi.compaction") return [{ kind: entry.kind }];
    const messages = (entry.model ?? []).flatMap((message) => {
      const normal = normalMessage(message);
      return normal ? [normal] : [];
    });
    return [{ kind: entry.kind, ...(messages.length > 0 ? { messages } : {}) }];
  });
  const live = liveOf(view);
  return {
    entries,
    busy: live.run !== undefined,
    ...(live.runFailure
      ? {
          runFailure: {
            reason: live.runFailure.reason,
            ...(live.runFailure.detail ? { detail: live.runFailure.detail } : {}),
          },
        }
      : {}),
  };
}
