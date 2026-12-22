/** A model's reply as JSON (a Markdown code fence around it is allowed), or undefined. */
export function jsonReply(reply: string): unknown {
  const bare = reply
    .trim()
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "");
  try {
    const parsed: unknown = JSON.parse(bare);
    return parsed;
  } catch {
    return undefined;
  }
}
