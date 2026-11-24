/**
 * The skills system prompt sections:
 * - `skills` (loop factory FR-S3): the thread's enabled skills (name, description, absolute
 *   `SKILL.md` path) in pi's own format, `formatSkillsForPrompt` from
 *   `@earendil-works/pi-coding-agent` 1.6.0 (`dist/core/skills.js:281`). The agent reads a skill
 *   with its read tool when the task matches.
 * - `thread_skills` (FR-S4): the skills the thread picked, inlined up to the budget
 *   (`renderThreadSkills`). It follows `skills`.
 * - `/skill:name` in a user message (F26): a `beforeRequest` hook puts the skill's block before
 *   that message's text, for the model only (`skill-refs.ts`); the stored message is unchanged.
 *
 * Byte stability (context-economy-port skill): both texts are computed once per run and reused for
 * every request of that run, so a skill added, removed or switched mid-run changes nothing until
 * the next run. A `/skill:` block is read once per run, at the first request that needs it, and
 * reused, so one history expands to the same bytes on every request of a run. A later run expands
 * every earlier message again from its own snapshot: when a `SKILL.md` changed in between, the
 * first request of that run misses the prompt cache from the oldest message naming it. The snapshot is taken at the run's first render and dropped in `afterRun`. A run
 * that fails or is aborted has no `afterRun`, so the runs feature also calls `runEnded` after every
 * run (`skillsRunEnded`), which drops it too. A server restart drops every snapshot.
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
import { type CatalogSkill, loadable, type SkillCatalog } from "./catalog";
import { expandSkillRefs, skillRefs, userMessageText } from "./skill-refs";
import {
  type ReadSkillFile,
  renderThreadSkills,
  runFirstPrefix,
  THREAD_SKILLS_SECTION_KEY,
} from "./thread-skills";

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
  /** Reads a picked skill's file; tests inject one. Default: `readFileSync` as UTF-8. */
  readSkillFile?: ReadSkillFile;
};

/** One run's section texts (`undefined` renders no section) and its `/skill:` blocks. */
type RunSnapshot = {
  readonly skills: string | undefined;
  readonly threadSkills: string | undefined;
  /** The skills a `/skill:` reference may load; `undefined` for a conversation with no thread. */
  readonly enabled: SkillCatalog | undefined;
  /** `/skill:` blocks read so far this run, by name; `undefined` for a name that does not load. */
  readonly refBlocks: Map<string, string | undefined>;
};

function emptySnapshot(): RunSnapshot {
  return { skills: undefined, threadSkills: undefined, enabled: undefined, refBlocks: new Map() };
}

export type SkillsExtension = {
  readonly extension: Extension;
  /** Drops a thread's run snapshot; call after every run end, failed and aborted ones too. */
  runEnded(threadId: string): void;
};

/**
 * The extension holding the section and the `afterRun` hook that ends a run's snapshot. Renders
 * nothing for a conversation without a `canopy.threads` row (as `canopy_context`).
 */
export function createSkillsExtension({
  catalogForRoot,
  readSkillFile,
}: SkillsSectionOptions): SkillsExtension {
  const snapshots = new Map<string, Promise<RunSnapshot>>();

  async function render(
    threadId: string,
    read: DocumentReader,
    context: Context,
  ): Promise<RunSnapshot> {
    const doc = await readThread(read, threadId, context);
    if (doc === undefined) return emptySnapshot();
    const root = doc.rootId === threadId ? doc : await readThread(read, doc.rootId, context);
    if (root === undefined) return emptySnapshot();
    const catalog = loadable(await catalogForRoot(doc.rootId, root));
    // F18: the switch wins; a pick switched off in settings does not load (its notice is sent by
    // the message service, `skillsAtSend`).
    const picked =
      doc.skills === undefined
        ? undefined
        : renderThreadSkills(doc.skills, catalog.enabled, readSkillFile);
    return {
      skills: renderSkillsSection(catalog.enabled.skills),
      threadSkills: picked?.text,
      enabled: catalog.enabled,
      refBlocks: new Map(),
    };
  }

  /** `name`'s block for this run: read at its first use in the run, then reused. */
  function refBlock(run: RunSnapshot, name: string): string | undefined {
    if (run.enabled === undefined) return undefined;
    if (!run.refBlocks.has(name)) {
      run.refBlocks.set(name, runFirstPrefix([name], run.enabled, readSkillFile).text);
    }
    return run.refBlocks.get(name);
  }

  /** The run's snapshot: taken at its first section render, shared by both sections. */
  function snapshot(threadId: string, read: DocumentReader, context: Context) {
    let taken = snapshots.get(threadId);
    if (taken === undefined) {
      taken = render(threadId, read, context);
      snapshots.set(threadId, taken);
      taken.catch(() => snapshots.delete(threadId));
    }
    return taken;
  }

  function runEnded(threadId: string): void {
    snapshots.delete(threadId);
  }

  const extension = defineExtension({
    name: SKILLS_EXTENSION,
    sections: [
      section(
        SKILLS_SECTION_KEY,
        async (input, context) =>
          (await snapshot(String(input.conversationId), input.read, context)).skills,
      ),
      section(
        THREAD_SKILLS_SECTION_KEY,
        async (input, context) =>
          (await snapshot(String(input.conversationId), input.read, context)).threadSkills,
      ),
    ],
    hooks: [
      hook(GenerationTask, {
        async beforeRequest(request, api, context) {
          const names = request.messages.some(
            (message) => message.role === "user" && skillRefs(userMessageText(message)).length > 0,
          );
          if (!names) return undefined;
          const run = await snapshot(String(api.conversationId), api, context);
          let changed = false;
          const messages = request.messages.map((message) => {
            if (message.role !== "user") return message;
            const expanded = expandSkillRefs(message, (name) => refBlock(run, name));
            if (expanded !== message) changed = true;
            return expanded;
          });
          return changed ? { messages } : undefined;
        },
        afterRun(_run, api) {
          runEnded(String(api.conversationId));
          return undefined;
        },
      }),
    ],
  });
  return { extension, runEnded };
}
