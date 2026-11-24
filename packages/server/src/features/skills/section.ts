/**
 * The `skills` system prompt section (loop factory FR-S3): the thread's enabled skills (name,
 * description, absolute `SKILL.md` path) in pi's own format, `formatSkillsForPrompt` from
 * `@earendil-works/pi-coding-agent` 1.6.0 (`dist/core/skills.js:281`). The agent reads a skill
 * with its read tool when the task matches.
 *
 * Byte stability (context-economy-port skill): the text is computed once per run and reused for
 * every request of that run, so a skill added, removed or switched mid-run changes nothing until
 * the next run. The snapshot is taken at the run's first render and dropped in `afterRun`. A run
 * that fails or is aborted has no `afterRun`; its snapshot then serves the next run as well and is
 * dropped at that run's end. A server restart drops every snapshot.
 */
import type { Context } from "@earendil-works/chord/context";
import { formatSkillsForPrompt } from "@earendil-works/pi-coding-agent";
import {
  defineExtension,
  type DocumentReader,
  type Extension,
  GenerationTask,
  hook,
  section,
} from "@earendil-works/pi-durable";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { type CatalogSkill, enabledSkills, type SkillCatalog } from "./catalog";

/** Section keys must match `/^[a-z][a-z0-9_-]*$/` (Durable `harness/registry.ts`). */
export const SKILLS_SECTION_KEY = "skills";
export const SKILLS_EXTENSION = "canopy-skills";

/** Pure: the section text for `skills`, `undefined` when none is visible to the model. */
export function renderSkillsSection(skills: readonly CatalogSkill[]): string | undefined {
  // pi prefixes "\n\n" to append to a prompt; a section needs none.
  const text = formatSkillsForPrompt(skills.map((skill) => skill.skill)).replace(/^\n+/, "");
  return text === "" ? undefined : text;
}

async function readThread(
  read: DocumentReader,
  id: string,
  context: Context,
): Promise<ThreadDoc | undefined> {
  const parsed = ThreadDocSchema.safeParse(await read.snapshot(ThreadDocs, id, context));
  return parsed.success ? parsed.data : undefined;
}

export type SkillsSectionOptions = {
  /** The catalog of a thread's root, read from disk now. */
  catalogForRoot(rootId: string, root: ThreadDoc): Promise<SkillCatalog>;
};

/**
 * The extension holding the section and the `afterRun` hook that ends a run's snapshot. Renders
 * nothing for a conversation without a `canopy.threads` row (as `canopy_context`).
 */
export function createSkillsExtension({ catalogForRoot }: SkillsSectionOptions): Extension {
  const snapshots = new Map<string, Promise<string | undefined>>();

  async function render(threadId: string, read: DocumentReader, context: Context) {
    const doc = await readThread(read, threadId, context);
    if (doc === undefined) return undefined;
    const root = doc.rootId === threadId ? doc : await readThread(read, doc.rootId, context);
    if (root === undefined) return undefined;
    return renderSkillsSection(enabledSkills(await catalogForRoot(doc.rootId, root)));
  }

  return defineExtension({
    name: SKILLS_EXTENSION,
    sections: [
      section(SKILLS_SECTION_KEY, (input, context) => {
        const threadId = String(input.conversationId);
        let text = snapshots.get(threadId);
        if (text === undefined) {
          text = render(threadId, input.read, context);
          snapshots.set(threadId, text);
          text.catch(() => snapshots.delete(threadId));
        }
        return text;
      }),
    ],
    hooks: [
      hook(GenerationTask, {
        afterRun(_run, api) {
          snapshots.delete(String(api.conversationId));
          return undefined;
        },
      }),
    ],
  });
}
