/**
 * The bare one-shot (SC-2): the small model, a system prompt and the input text, through pi-ai. No
 * session, tools, extensions or skills load. Every failure is a value (SC-5).
 */
import type { Models } from "@earendil-works/pi-ai";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { OneShotRequest, OneShotResult } from "../../port/one-shot";
import { err, ok } from "../../port/result";

/** Side calls are titles and short summaries; this stops a runaway reply. */
const MAX_TOKENS = 2_000;

export async function runOneShot(args: {
  readonly models: Pick<Models, "getModel" | "completeSimple">;
  readonly model: ModelRef | undefined;
  readonly request: OneShotRequest;
}): Promise<OneShotResult> {
  const { models, model: ref, request } = args;
  // Aborted first: a caller that gave up hears that, whatever else is wrong (contract suite).
  if (request.signal.aborted) return err({ reason: "aborted" });
  if (ref === undefined) return err({ reason: "no_small_model" });
  const model = models.getModel(ref.provider, ref.id);
  if (model === undefined) {
    return err({ reason: "failed", message: `pi has no model ${ref.provider}/${ref.id}.` });
  }
  try {
    const reply = await models.completeSimple(
      model,
      {
        systemPrompt: request.system,
        messages: [{ role: "user", content: request.input, timestamp: Date.now() }],
      },
      { signal: request.signal, maxTokens: MAX_TOKENS },
    );
    if (reply.stopReason === "aborted" || request.signal.aborted) return err({ reason: "aborted" });
    if (reply.stopReason === "error") {
      return err({ reason: "failed", message: reply.errorMessage ?? "The model request failed." });
    }
    const text = reply.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    return text.trim() === ""
      ? err({ reason: "failed", message: "The model replied with no text." })
      : ok(text);
  } catch (error) {
    if (request.signal.aborted) return err({ reason: "aborted" });
    return err({
      reason: "failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
