/**
 * Skills (loop factory §5.5): detection with pi's loader (`detect.ts`), switches and Settings rows
 * (`catalog.ts`), the per-run `skills` prompt section (`section.ts`) and the thread-skill renderers
 * (`thread-skills.ts`).
 *
 * The project registry is injected, not imported:
 * - `projectFor(rootId)`: the project a root belongs to. Unwired or `undefined`: the root's
 *   `repo.path` is the project path and no project switches apply.
 * - `projectById(projectId)`: for `GET /projects/:id/skills`. Unwired: every id is unknown (404).
 * - `switches(projectId)`: the effective switches (project over global). Unwired: none, all on.
 *
 * The feature is the runs feature's skills participant (`participants.skills`): the runs feature
 * installs {@link SkillsFeature.extension} after the context-economy extension, calls
 * {@link SkillsFeature.runEnded} after every run, and its message service takes
 * {@link SkillsFeature.skillsAtSend} (FR-S5, FR-S7).
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { Extension } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import {
  apiRoutes,
  type ListSkillsResponse,
  type SkillFileResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { Logger } from "pino";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import {
  applySwitches,
  loadable,
  NO_SWITCHES,
  type SkillCatalog,
  type SkillSwitches,
  skillViews,
} from "./catalog";
import { detectProjectSkills } from "./detect";
import { createLastSeenStore, type ForgetSeenSkill } from "./last-seen";
import { NO_SEND_SKILLS, type SkillsAtSend, type UnloadedSkill } from "./send-skills";
import { createSkillsExtension } from "./section";
import { skillRefs } from "./skill-refs";
import { threadSkillsView } from "./thread-skills-view";
import type { ThreadSkillsView } from "@pi-canopy/shared/tree-metrics/thread-stats";
import { type ReadSkillFile, runFirstPrefix } from "./thread-skills";

type MaybePromise<T> = T | Promise<T>;

export type SkillsProject = { readonly id: string; readonly path: string };

export type SkillsFeatureOptions = {
  readonly projectFor?: (rootId: string) => MaybePromise<SkillsProject | undefined>;
  readonly projectById?: (projectId: string) => MaybePromise<SkillsProject | undefined>;
  readonly switches?: (projectId: string | undefined) => MaybePromise<SkillSwitches>;
  /** Default `os.homedir()`; tests use a temp directory. */
  readonly homeDir?: string;
  /** Reads a picked skill's file. Default: `readFileSync` as UTF-8; tests inject one. */
  readonly readSkillFile?: ReadSkillFile;
};

export type SkillsFeature = ServerFeature & {
  /**
   * The `canopy-skills` extension: the `skills` section (enabled skills of the thread's project,
   * one snapshot per run) and the `afterRun` hook that ends the snapshot.
   */
  readonly extension: Extension;
  /**
   * Ends a thread's run snapshot. Durable runs no `afterRun` after a failed or aborted run, so the
   * runs feature calls it after every run (F15).
   */
  runEnded(threadId: string): void;
  /**
   * Every skill of a project, read from disk now, switches applied (`enabled`). `undefined`, or
   * an id the registry does not know: global skills and global switches only.
   */
  skillCatalog(projectId: string | undefined): Promise<SkillCatalog>;
  /** Drops an uninstalled skill from the last-seen store, so it gets no missing row (FR-28). */
  forgetLastSeen(input: ForgetSeenSkill): Promise<void>;
  /**
   * A thread's picks at send time, read from disk now: the run-first prefix for its first user turn
   * (FR-S5) and the picks gone from disk (FR-S7).
   */
  readonly skillsAtSend: SkillsAtSend;
  /**
   * A thread's skills for the side panel (SP-11), read from disk now. `readPaths` are the read
   * tool's paths in the thread's own entries.
   */
  threadSkills(input: {
    readonly thread: ThreadDoc;
    readonly root: ThreadDoc;
    readonly readPaths: readonly string[];
  }): Promise<ThreadSkillsView>;
};

export function createSkillsFeature(options: SkillsFeatureOptions = {}): SkillsFeature {
  const homeDir = options.homeDir ?? homedir();
  const switchesFor = async (projectId: string | undefined): Promise<SkillSwitches> =>
    (await options.switches?.(projectId)) ?? NO_SWITCHES;
  // Skills seen per project (key "" for no project), for FR-S7's missing rows. Kept in
  // `<dataDir>/skills-last-seen.json` across restarts (F16); loaded in `harness`.
  const lastSeen = createLastSeenStore();
  let log: Logger | undefined;

  async function catalogAt(
    projectId: string | undefined,
    projectPath: string | undefined,
  ): Promise<SkillCatalog> {
    const detection = await detectProjectSkills({ homeDir, projectPath });
    // A failed write loses only the Settings row of a skill deleted later; the catalog still works.
    await lastSeen.record(projectId ?? projectPath ?? "", detection.skills).catch((error) => {
      log?.warn({ err: error }, "could not save the last-seen skills");
    });
    return applySwitches(detection, await switchesFor(projectId));
  }

  async function catalogForRoot(rootId: string, root: ThreadDoc): Promise<SkillCatalog> {
    const project = await options.projectFor?.(rootId);
    if (project !== undefined) return catalogAt(project.id, project.path);
    return catalogAt(undefined, root.repo?.path);
  }

  async function skillCatalog(projectId: string | undefined): Promise<SkillCatalog> {
    const project = projectId === undefined ? undefined : await options.projectById?.(projectId);
    return project === undefined
      ? catalogAt(undefined, undefined)
      : catalogAt(project.id, project.path);
  }

  const skillsAtSend: SkillsAtSend = async ({ thread, root, text }) => {
    const picked = thread.skills?.picked ?? [];
    const runFirst = thread.skills?.runFirst ?? [];
    // F26: the message's `/skill:` names; the extension inlines the ones that load.
    const refs = text === undefined ? [] : skillRefs(text);
    if (picked.length === 0 && runFirst.length === 0 && refs.length === 0) return NO_SEND_SKILLS;
    // F18: the switch wins; a pick switched off in settings does not load.
    const catalog = loadable(await catalogForRoot(thread.rootId, root));
    const run = runFirstPrefix(runFirst, catalog.enabled, options.readSkillFile);
    const unreadable = new Set(run.missing);
    const missing: UnloadedSkill[] = [];
    for (const name of new Set([...picked, ...runFirst, ...refs])) {
      if (!catalog.onDisk.has(name)) missing.push({ name, reason: "missing" });
      else if (catalog.switchedOff.has(name)) missing.push({ name, reason: "switched_off" });
      else if (unreadable.has(name)) missing.push({ name, reason: "missing" });
    }
    return { prefix: run.text, missing };
  };

  async function threadSkills(input: {
    readonly thread: ThreadDoc;
    readonly root: ThreadDoc;
    readonly readPaths: readonly string[];
  }): Promise<ThreadSkillsView> {
    const catalog = loadable(await catalogForRoot(input.thread.rootId, input.root));
    return threadSkillsView({
      skills: input.thread.skills,
      catalog,
      readPaths: input.readPaths,
      homeDir,
      read: options.readSkillFile ?? ((path) => readFileSync(path, "utf8")),
    });
  }

  const section = createSkillsExtension({ catalogForRoot, readSkillFile: options.readSkillFile });

  return {
    name: "skills",
    extension: section.extension,
    runEnded: section.runEnded,
    skillCatalog,
    skillsAtSend,
    threadSkills,
    forgetLastSeen: (input) => lastSeen.forget(input),
    async harness(ctx) {
      log = ctx.log;
      await lastSeen.load(ctx.paths.dataDir);
      return {};
    },
    routes({ api }) {
      const route = apiRoutes.listSkills;
      api.get(
        route.path,
        zValidator("param", route.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const project = await options.projectById?.(id);
          if (project === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such project" });
          }
          const catalog = await catalogAt(project.id, project.path);
          const switches = await switchesFor(project.id);
          const skills = skillViews({
            catalog,
            switches,
            lastSeen: lastSeen.get(project.id),
          });
          return c.json({
            skills,
            duplicates: [...catalog.duplicates],
          } satisfies ListSkillsResponse);
        },
      );

      const file = apiRoutes.readSkillFile;
      api.get(
        file.path,
        zValidator("param", file.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id, scope, name } = c.req.valid("param");
          const project = await options.projectById?.(id);
          if (project === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such project" });
          }
          // Detection picks the file, so only a skill the project can load is ever read.
          const catalog = await catalogAt(project.id, project.path);
          const skill = catalog.skills.find((s) => s.scope === scope && s.name === name);
          const text =
            skill === undefined
              ? undefined
              : await readFile(skill.path, "utf8").catch(() => undefined);
          if (text === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such skill" });
          }
          return c.json({ text } satisfies SkillFileResponse);
        },
      );
    },
  };
}
