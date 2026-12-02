/**
 * M3.12 placeholder guard: a tool call whose argument is a masking placeholder never runs. Masking
 * (`mask-message.ts`) replaces old tool results and long tool-call arguments with one-line
 * placeholders; a model that copies one into a new call (an `edit` whose `oldText` is a placeholder,
 * a `write` whose content is one) fails the edit or replaces a real file with the placeholder. The
 * blocked call comes back as the tool result, naming `recall` and the id.
 *
 * Rule: vendored condensed-milk CM-ADR-007. Only a whole string value that is a placeholder is
 * blocked; prose, docs and tests that mention `[cm-masked` among other text pass.
 *
 * Hook: `ToolTask.beforeTool`. Not registered here; the caller adds `createPlaceholderGuard()` to
 * its hooks.
 */
import { hook, type HookRegistration, ToolTask } from "@earendil-works/pi-durable";
import { RECALL_TOOL_NAME } from "../sections";
import { blockReason, findPlaceholderArgument } from "../vendor/condensed-milk/placeholder-guard";

/** The reason a call is blocked, or `undefined` when it may run. Pure. */
export function placeholderBlockReason(call: {
  readonly name: string;
  readonly arguments: unknown;
}): string | undefined {
  // The recall call itself carries ids, never content.
  if (call.name === RECALL_TOOL_NAME) return undefined;
  const found = findPlaceholderArgument(call.arguments);
  if (found === null) return undefined;
  return blockReason({ found, recallTool: RECALL_TOOL_NAME });
}

export function createPlaceholderGuard(): HookRegistration {
  return hook(ToolTask, {
    beforeTool: async (call) => {
      const reason = placeholderBlockReason(call);
      return reason === undefined ? undefined : { block: reason };
    },
  });
}
