/**
 * The `canopy.context` system prompt section (FR-19): where the agent is in the thread graph.
 *
 * M1 shows the root (title, repo, base commit), the lineage titles, the thread's kind, mode and
 * brief. Fork-group siblings with their statuses and summaries arrive in M2 through
 * {@link CanopyContextInput.siblings}; build fields (worktree, branch) arrive in M4.
 *
 * Byte stability: Durable re-sends a section only when its rendered text changes
 * (`PromptInput.shown`, pi-durable `dist/harness/types.d.ts:396-418`; the section patches in
 * `dist/harness/prompt.js`), and a changed system prompt breaks the provider's cache prefix. The
 * text therefore holds only values that change on a user action (a rename, a mode switch), never
 * clocks, counts, or run state. Siblings' statuses (M2) change on their own; M2 must render them
 * so that a change is rare, or move them out of this section.
 */
import type { Context } from "@earendil-works/chord/context";
import { type DocumentReader, type PromptSection, section } from "@earendil-works/pi-durable";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared";
import { ThreadDocs } from "@/features/threads";

/**
 * The spec calls this section `canopy.context`, but Durable section keys must match
 * `/^[a-z][a-z0-9_-]*$/` (harness/registry.ts), so the key uses `_` instead of `.`.
 */
export const CANOPY_CONTEXT_SECTION_KEY = "canopy_context";

/** A fork-group sibling as the section shows it. Filled in M2; M1 always passes `[]`. */
export type CanopyContextSibling = {
  readonly title: string;
  readonly status: string;
  readonly summary: string | null;
};

export type CanopyContextInput = {
  readonly thread: ThreadDoc;
  /** Root first, the thread's parent last; empty for a root. */
  readonly lineage: readonly ThreadDoc[];
  readonly siblings: readonly CanopyContextSibling[];
};

const MAX_LINEAGE = 32;

/** Pure: the section text for one thread. */
export function renderCanopyContext(input: CanopyContextInput): string {
  const { thread, lineage, siblings } = input;
  const root = lineage[0] ?? thread;
  const lines = [`You are working in a pi-canopy thread: "${thread.title}".`];
  lines.push(`Thread kind: ${thread.kind}. Mode: ${thread.mode}.`);
  if (root.repo !== undefined) {
    lines.push(
      `Root: "${root.title}", repository ${root.repo.path}, base branch ${root.repo.baseBranch} at ${root.repo.baseSha}.`,
    );
  }
  if (lineage.length > 0) {
    lines.push(`Lineage: ${[...lineage, thread].map((doc) => `"${doc.title}"`).join(" > ")}.`);
  }
  if (thread.brief !== null) lines.push(`Brief: ${thread.brief}`);
  if (siblings.length > 0) {
    lines.push("Fork-group siblings:");
    for (const sibling of siblings) {
      const summary = sibling.summary === null ? "" : ` — ${sibling.summary}`;
      lines.push(`- "${sibling.title}" (${sibling.status})${summary}`);
    }
  }
  if (thread.mode === "discuss") {
    lines.push(
      "Discuss mode: tools are read-only. read, ls and grep see the repository at the base commit; " +
        "run executes allowlisted commands in a scratch checkout of that commit. " +
        "Call ask_user when you need the user's decision.",
    );
  }
  return lines.join("\n");
}

async function readThread(
  read: DocumentReader,
  id: string,
  context: Context,
): Promise<ThreadDoc | undefined> {
  const parsed = ThreadDocSchema.safeParse(await read.snapshot(ThreadDocs, id, context));
  return parsed.success ? parsed.data : undefined;
}

/** The section. Renders nothing for a conversation without a `canopy.threads` row. */
export function createCanopyContextSection(): PromptSection {
  return section(CANOPY_CONTEXT_SECTION_KEY, async (input, context) => {
    const thread = await readThread(input.read, String(input.conversationId), context);
    if (thread === undefined) return undefined;
    const lineage: ThreadDoc[] = [];
    let parentId = thread.parentId;
    while (parentId !== null && lineage.length < MAX_LINEAGE) {
      const parent = await readThread(input.read, parentId, context);
      if (parent === undefined) break;
      lineage.unshift(parent);
      parentId = parent.parentId;
    }
    return renderCanopyContext({ thread, lineage, siblings: [] });
  });
}
