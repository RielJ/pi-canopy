/**
 * The `project_context` section: the AGENTS.md (or CLAUDE.md) files the pi CLI puts in its system
 * prompt, so a thread follows the same project rules as a pi session in that folder. pi's own
 * loader picks the files: the agent dir's, then every one from the filesystem root down to `cwd`.
 * The rendering matches pi's `renderProjectContext` (pi-coding-agent 1.6.0
 * `dist/core/system-prompt.js`).
 *
 * `cwd` is the thread's build worktree, else its repository, so a build node reads the AGENTS.md
 * at the commit it works on. The text changes only when a file does, so the prompt cache holds.
 */
import { homedir } from "node:os";
import type { Context } from "@earendil-works/chord/context";
import { type DocumentReader, type PromptSection, section } from "@earendil-works/pi-durable";
import { loadProjectContextFiles } from "@earendil-works/pi-coding-agent";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { resolveAgentDir } from "@/features/models/paths";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { isDirectory } from "@/lib/is-directory";

export const PROJECT_CONTEXT_SECTION_KEY = "project_context";

export type ContextFile = { readonly path: string; readonly content: string };

/** pi's rendering of the context files; `undefined` when there are none. */
export function renderProjectContext(files: readonly ContextFile[]): string | undefined {
  if (files.length === 0) return undefined;
  return [
    "Project-specific instructions and guidelines:",
    ...files.map(
      ({ path, content }) =>
        `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
    ),
  ].join("\n\n");
}

const MAX_DEPTH = 64;

/**
 * The folder a thread's context files are read from: its own build worktree while it is on disk
 * (a Done build's is removed), else the repository of the nearest ancestor that has one (the
 * root). `undefined` for a thread with neither.
 */
export async function threadCwd(
  threadId: string,
  lookup: (id: string) => Promise<ThreadDoc | undefined>,
  exists: (path: string) => Promise<boolean> = isDirectory,
): Promise<string | undefined> {
  const own = await lookup(threadId);
  const worktree = own?.build?.worktree;
  if (worktree !== undefined && (await exists(worktree))) return worktree;
  let doc = own;
  for (let depth = 0; doc !== undefined && depth < MAX_DEPTH; depth += 1) {
    if (doc.repo !== undefined) return doc.repo.path;
    if (doc.parentId === null) return undefined;
    doc = await lookup(doc.parentId);
  }
  return undefined;
}

async function readThread(
  read: DocumentReader,
  id: string,
  context: Context,
): Promise<ThreadDoc | undefined> {
  const parsed = ThreadDocSchema.safeParse(await read.snapshot(ThreadDocs, id, context));
  return parsed.success ? parsed.data : undefined;
}

export function createProjectContextSection(
  options: { readonly agentDir?: string; readonly load?: typeof loadProjectContextFiles } = {},
): PromptSection {
  const agentDir = options.agentDir ?? resolveAgentDir({ home: homedir(), env: process.env });
  const load = options.load ?? loadProjectContextFiles;
  return section(PROJECT_CONTEXT_SECTION_KEY, async (input, context) => {
    const cwd = await threadCwd(String(input.conversationId), (id) =>
      readThread(input.read, id, context),
    );
    if (cwd === undefined) return undefined;
    return renderProjectContext(load({ cwd, agentDir }));
  });
}
