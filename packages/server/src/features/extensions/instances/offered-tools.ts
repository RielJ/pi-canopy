/**
 * Tree-roles FR-T5 (I23): a thread is offered a pi-extension tool only when it enabled an
 * extension that provides it. The dispatcher registers one tool per catalog tool name for every
 * thread, and Pi Durable has no per-conversation tool predicate. Two layers hide the rest:
 * - `withoutTools` strips them from every request's transcript, the first one included, so the
 *   tool list the provider sees never changes during a run. A mid-run tool change costs a full
 *   prompt-cache rewrite on Anthropic (24 of 27 recorded removals missed the cache).
 * - The stored `modelTools.remove` (`applyHiddenTools` in `@/features/runs/agent-for`) records
 *   the set. A thread's set is fixed at creation (FR-E8); a call to a tool it did not enable
 *   still refuses, as before.
 */
import type { Message } from "@earendil-works/pi-ai";

/** Which catalog extensions provide each dispatcher tool name. */
export type ToolProviders = ReadonlyMap<string, ReadonlySet<string>>;

/** The dispatcher tools no extension in `enabled` provides, sorted so equal sets compare equal. */
export function hiddenTools(providers: ToolProviders, enabled: ReadonlySet<string>): string[] {
  const hidden: string[] = [];
  for (const [name, ids] of providers) {
    if (![...ids].some((id) => enabled.has(id))) hidden.push(name);
  }
  return hidden.sort();
}

/**
 * `messages` with every tool named in `hidden` taken out of the system messages' tool changes.
 * A later system message left with no change at all is dropped. Returns `messages` itself when
 * nothing matched, so a request with nothing hidden is untouched.
 */
export function withoutTools(
  messages: readonly Message[],
  hidden: ReadonlySet<string>,
): readonly Message[] {
  if (hidden.size === 0) return messages;
  let changed = false;
  const out: Message[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role !== "system") {
      out.push(message);
      continue;
    }
    const added = message.toolsAdded?.filter((tool) => !hidden.has(tool.name));
    const removed = message.toolsRemoved?.filter((tool) => !hidden.has(tool.name));
    if (
      added?.length === message.toolsAdded?.length &&
      removed?.length === message.toolsRemoved?.length
    ) {
      out.push(message);
      continue;
    }
    changed = true;
    const { toolsAdded: _added, toolsRemoved: _removed, ...rest } = message;
    const next = {
      ...rest,
      ...(added === undefined || added.length === 0 ? {} : { toolsAdded: added }),
      ...(removed === undefined || removed.length === 0 ? {} : { toolsRemoved: removed }),
    };
    if (index > 0 && isEmptyPatch(next)) continue;
    out.push(next);
  }
  return changed ? out : messages;
}

function isEmptyPatch(message: Message & { readonly role: "system" }): boolean {
  const text =
    typeof message.content === "string"
      ? message.content
      : message.content.map((part) => part.text).join("");
  return (
    text.length === 0 &&
    Object.keys(message.sections ?? {}).length === 0 &&
    (message.toolsAdded?.length ?? 0) === 0 &&
    (message.toolsRemoved?.length ?? 0) === 0
  );
}
