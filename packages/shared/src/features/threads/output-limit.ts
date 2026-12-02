/**
 * A reply that stops at the model's output limit (`stopReason: "length"`) is retried: the server
 * continues the run with a user message that starts with {@link OUTPUT_LIMIT_NOTICE}. The web shows
 * that message as a notice, not as something the user typed.
 */
export const OUTPUT_LIMIT_NOTICE = "[Output limit]";

/** Whether a user message's text is a retry notice the server sent. */
export function isOutputLimitNotice(text: string): boolean {
  return text.startsWith(OUTPUT_LIMIT_NOTICE);
}
