/**
 * The `canopy.context` system prompt section (FR-19): where the agent is in the thread graph.
 *
 * It shows the root (title, repo, base commit), the lineage titles, the thread's kind, mode and
 * brief, and (M2) the fork-group siblings with their statuses and summaries
 * ({@link siblingsFromProjection}). For a build thread (M4.2) it adds the worktree path, the
 * branch and the start commit, and says what the run's tools may do: the `canopy` extension's
 * read-only discuss tools, or the build extension's coding tools ({@link ContextTools}).
 *
 * Byte stability: Durable re-sends a section only when its rendered text changes
 * (`PromptInput.shown`, pi-durable `dist/harness/types.d.ts:396-418`; the section patches in
 * `dist/harness/prompt.js`), and a changed system prompt breaks the provider's cache prefix. The
 * text therefore holds only values that change on a user action (a rename, a mode switch), never
 * clocks, counts, or run state. Siblings' statuses therefore come from their lifecycle (Draft,
 * Active, Done, Dropped), which changes a few times per branch, never from run state.
 */
import type { Context } from "@earendil-works/chord/context";
import { type DocumentReader, type PromptSection, section } from "@earendil-works/pi-durable";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { ThreadDocs } from "@/features/threads/thread-docs";

/**
 * The spec calls this section `canopy.context`, but Durable section keys must match
 * `/^[a-z][a-z0-9_-]*$/` (harness/registry.ts), so the key uses `_` instead of `.`.
 */
export const CANOPY_CONTEXT_SECTION_KEY = "canopy_context";

/** A fork-group sibling as the section shows it. */
export type CanopyContextSibling = {
  readonly title: string;
  readonly status: string;
  readonly summary: string | null;
};

/** Which tool set the conversation has: the discuss tools or the build coding tools. */
export type ContextTools = "discuss" | "build";

export type CanopyContextInput = {
  readonly thread: ThreadDoc;
  /** Default `discuss`. */
  readonly tools?: ContextTools;
  /** Root first, the thread's parent last; empty for a root. */
  readonly lineage: readonly ThreadDoc[];
  readonly siblings: readonly CanopyContextSibling[];
};

const MAX_LINEAGE = 32;

/** Pure: the section text for one thread. */
export function renderCanopyContext(input: CanopyContextInput): string {
  const { thread, lineage, siblings } = input;
  const tools = input.tools ?? "discuss";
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
  const build = thread.build;
  if (build !== undefined) {
    lines.push(
      `Build worktree: ${build.worktree}, branch ${build.branch}, started from ${build.startSha}.`,
    );
  }
  if (tools === "build") {
    lines.push(
      "Build mode: read, write, edit and bash work in the build worktree, which is the working directory. " +
        "Commit your work on the build branch as you go, with descriptive commit messages. " +
        "Never push, never add or change remotes, and never check out, reset or move the base branch " +
        "or another branch; write and edit outside the worktree are refused. " +
        "Call ask_user when you need the user's decision.",
    );
  } else if (build !== undefined) {
    lines.push(
      "Discuss mode: tools are read-only. read, ls and grep see the build branch at its latest commit; " +
        "run executes allowlisted commands in a scratch checkout of that commit. " +
        "Call ask_user when you need the user's decision.",
    );
  } else {
    lines.push(
      "Discuss mode: tools are read-only. read, ls and grep see the repository at the base commit; " +
        "run executes allowlisted commands in a scratch checkout of that commit. " +
        "Call ask_user when you need the user's decision.",
    );
  }
  return lines.join("\n");
}

/** A sibling's status as the section shows it: its lifecycle, so it changes rarely. */
export function siblingStatus(doc: ThreadDoc): string {
  if (doc.deletedAt !== undefined) return "Deleted";
  switch (doc.lifecycle) {
    case "draft":
      return "Draft";
    case "active":
      return "Active";
    case "completed":
      return "Done";
    case "dropped":
      return "Dropped";
    default: {
      const exhaustive: never = doc.lifecycle;
      return exhaustive;
    }
  }
}

/** The other branches of `threadId`'s fork group, in group order, from the projection. */
export function siblingsFromProjection(
  projection: ThreadProjection,
  threadId: string,
  thread: ThreadDoc,
): CanopyContextSibling[] {
  if (thread.forkGroupId === null) return [];
  const located = projection.forkGroup(thread.forkGroupId);
  return (located?.group.branchIds ?? []).flatMap((id) => {
    const sibling = id === threadId ? undefined : projection.thread(id);
    if (sibling === undefined) return [];
    return [
      {
        title: sibling.doc.title,
        status: siblingStatus(sibling.doc),
        summary: sibling.doc.lifecycle === "completed" ? sibling.doc.summary : null,
      },
    ];
  });
}

async function readThread(
  read: DocumentReader,
  id: string,
  context: Context,
): Promise<ThreadDoc | undefined> {
  const parsed = ThreadDocSchema.safeParse(await read.snapshot(ThreadDocs, id, context));
  return parsed.success ? parsed.data : undefined;
}

/**
 * The section. Renders nothing for a conversation without a `canopy.threads` row. `siblingsOf`
 * gives a thread's fork-group siblings; omitted, none are shown.
 */
export function createCanopyContextSection(
  siblingsOf: (threadId: string, thread: ThreadDoc) => readonly CanopyContextSibling[] = () => [],
  tools: ContextTools = "discuss",
): PromptSection {
  return section(CANOPY_CONTEXT_SECTION_KEY, async (input, context) => {
    const threadId = String(input.conversationId);
    const thread = await readThread(input.read, threadId, context);
    if (thread === undefined) return undefined;
    const lineage: ThreadDoc[] = [];
    let parentId = thread.parentId;
    while (parentId !== null && lineage.length < MAX_LINEAGE) {
      const parent = await readThread(input.read, parentId, context);
      if (parent === undefined) break;
      lineage.unshift(parent);
      parentId = parent.parentId;
    }
    return renderCanopyContext({
      thread,
      lineage,
      siblings: siblingsOf(threadId, thread),
      tools,
    });
  });
}
