/**
 * pi extensions in pi-canopy runs (loop factory §5.6, FR-E2, E3, E7, E8, E10).
 *
 * - `GET /projects/:id/extensions` lists a project's extensions with their switch and, for enabled
 *   ones, the recorder's level (`catalog.ts`).
 * - {@link ExtensionsFeature.dispatcher} builds the `pi-extensions` dispatcher at server start, for
 *   the runs feature to install after the skills extension and before `canopy`.
 *
 * A thread's enabled set is its row's `extensions`. A row without one gets its project's enabled set
 * when its first run starts, stamped on the row so it stays fixed (FR-E8).
 */
import { homedir } from "node:os";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Extension, Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type ListExtensionsResponse } from "@pi-canopy/shared/api/endpoints";
import type { Project } from "@pi-canopy/shared/projects/project";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { Logger } from "pino";
import { readGlobalSettings, type ServerPaths } from "@/app/config";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { EffectiveSettings } from "@/features/projects/project-service";
import type { ThreadsFeature } from "@/features/threads/feature";
import { applyHiddenTools } from "@/features/runs/agent-for";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { projectIdOf } from "@/features/threads/views/views";
import { isDirectory } from "@/lib/is-directory";
import type { ThreadProjection } from "@/features/threads/views/projection";
import {
  buildCatalog,
  enabledAnywhere,
  enabledRefs,
  listExtensionViews,
  readProjectSwitches,
  readStartupState,
} from "./catalog";
import { detectExtensions } from "./detect";
import { migrateExtensionId, migrateExtensionSwitches } from "./package-id";
import {
  createExtensionInstances,
  type ExtensionInstances,
  type ThreadExtensions,
} from "./instances/instances";

/** The projects service as this feature reads it (`ProjectService`). */
export type ExtensionsProjects = {
  ready(): Promise<void>;
  get(id: string): Project | undefined;
  settings(id: string): Promise<Pick<EffectiveSettings, "isExtensionEnabled"> | undefined>;
};

export type ExtensionsFeatureOptions = {
  /** Called per request or run start, after `routes`. */
  readonly projects: { readonly service: () => ExtensionsProjects };
  readonly threads: Pick<ThreadsFeature, "projection">;
  /** Default `os.homedir()`; tests use a temp directory. */
  readonly homeDir?: string;
  /** How long a thread's instances outlive its last run. Default ten minutes. */
  readonly idleMs?: number;
};

/** `canopy.notice` data for an extension that failed in a run (FR-E10). */
type ExtensionFailedNotice = Extract<CanopyNoticeData, { cause: "extension_failed" }>;

/** What the runs feature needs from the dispatcher. */
export type RunExtensions = Pick<ExtensionInstances, "runEnded" | "dispose"> & {
  /** Install between the skills extension and `canopy`, selected by default. */
  readonly extension: Extension;
};

export type ExtensionsFeature = ServerFeature & {
  /**
   * Build the dispatcher from the catalog: the global extensions plus every live project's, kept
   * when switched on in the global settings, a live project's settings or a live thread row (read
   * from the harness file before it opens). Call once from the runs feature's `harness` hook.
   */
  dispatcher(input: {
    readonly paths: ServerPaths;
    readonly log: Logger;
    /** Tool names canopy and pi-durable provide; no extension tool may take one (`runs/feature.ts`). */
    readonly reservedToolNames?: ReadonlySet<string>;
    /**
     * The folder a thread without a build worktree runs its extensions in: its scratch worktree at
     * the commit its read tools see (`runs/feature.ts`). Undefined, or absent: the project folder.
     */
    readonly discussCwd?: (threadId: string) => Promise<string | undefined>;
  }): Promise<RunExtensions>;
};

type Ready = { readonly harness: Harness; readonly projection: ThreadProjection };

export function createExtensionsFeature(options: ExtensionsFeatureOptions): ExtensionsFeature {
  const context = BACKGROUND_CONTEXT;
  const homeDir = options.homeDir ?? homedir();
  // A resumed run can start before `routes` (`createServer` resumes the Harness first); it waits.
  let provide: (ready: Ready) => void = () => undefined;
  const ready = new Promise<Ready>((resolve) => {
    provide = resolve;
  });
  let log: Logger | undefined;
  let discussCwd: ((threadId: string) => Promise<string | undefined>) | undefined;
  // The dispatcher's tool names from server start; Settings flags newer tools (F19).
  let loadedTools: ReadonlySet<string> | undefined;

  /** The thread's project, or undefined for a pre-LF root with none. */
  function projectOfThread(projection: ThreadProjection, threadId: string): Project | undefined {
    const thread = projection.thread(threadId);
    if (thread === undefined) return undefined;
    const projectId = projectIdOf(projection, thread);
    return projectId === undefined ? undefined : options.projects.service().get(projectId);
  }

  /** FR-E8: stamp the set on the row, outside the hook that asked, unless one is there by now. */
  function stamp(harness: Harness, projection: ThreadProjection, threadId: string, ids: string[]) {
    const thread = projection.thread(threadId);
    if (thread === undefined) return;
    harness
      .commit(async (tx) => {
        const row = await tx.doc(ThreadDocs, threadId, thread.doc);
        if (row.extensions === undefined) row.extensions = ids;
      }, context)
      .catch((err: unknown) => log?.error({ err, threadId }, "could not stamp thread extensions"));
  }

  async function enabledFor(threadId: string): Promise<ThreadExtensions | undefined> {
    const { harness, projection } = await ready;
    await projection.ready();
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
    const projects = options.projects.service();
    await projects.ready();
    const project = projectOfThread(projection, threadId);
    if (project === undefined) return undefined;
    const detected = await detectExtensions({ homeDir, projectPath: project.path });
    let ids = thread.doc.extensions;
    if (ids === undefined) {
      const settings = await projects.settings(project.id);
      ids = enabledRefs(detected, (id) => settings?.isExtensionEnabled(id) ?? false).map(
        (ref) => ref.id,
      );
      stamp(harness, projection, threadId, ids);
    }
    // A row stamped before install FR-32 may name a package as `package:<source>`.
    const wanted = new Set(ids.map(migrateExtensionId));
    const extensions = enabledRefs(detected, (id) => wanted.has(id));
    // A discuss thread's extensions (fff's index, a linter) must see the commit its read tools see,
    // not the user's checkout. The scratch worktree is created only when some extension is on.
    // A Done build's worktree is removed (its branch stays), so it counts only while on disk.
    const worktree = thread.doc.build?.worktree;
    // Tree-roles FR-S4: never the live project folder. No scratch worktree: the tools refuse.
    const cwd =
      (worktree !== undefined && (await isDirectory(worktree)) ? worktree : undefined) ??
      (extensions.length === 0 ? undefined : await discussCwd?.(threadId));
    return { cwd, extensions };
  }

  /**
   * FR-T5 (I23): store the dispatcher tools this thread did not enable in its `modelTools.remove`,
   * outside the hook that asked. No commit when the list already matches.
   */
  function hideTools(
    conversationId: ConversationId,
    tools: { readonly dispatcherTools: ReadonlySet<string>; readonly hidden: readonly string[] },
  ): void {
    ready
      .then(({ harness }) =>
        harness.commit(async (tx) => {
          await applyHiddenTools(tx, conversationId, tools);
        }, context),
      )
      .catch((err: unknown) =>
        log?.error({ err, conversationId }, "could not hide extension tools"),
      );
  }

  /** FR-E10: a `canopy.notice` in the thread. Not awaited: hooks and tools cannot commit. */
  function postSystemEntry(entry: {
    readonly conversationId: ConversationId;
    readonly extensionId: string;
    readonly text: string;
  }): void {
    const data: ExtensionFailedNotice = {
      cause: "extension_failed",
      text: entry.text,
      extensionId: entry.extensionId,
    };
    ready
      .then(({ harness }) =>
        harness.commit(async (tx) => {
          await tx.appendEntry(entry.conversationId, { kind: CANOPY_NOTICE_KIND, data });
        }, context),
      )
      .catch((err: unknown) =>
        log?.error({ err, conversationId: entry.conversationId }, "could not post a notice"),
      );
  }

  return {
    name: "extensions",
    async dispatcher(input) {
      log = input.log;
      discussCwd = input.discussCwd;
      const startup = await readStartupState({ harnessDb: input.paths.harnessDb, context });
      const global = await readGlobalSettings({ paths: input.paths });
      const projectSwitches = await readProjectSwitches({
        projectSettingsDir: input.paths.projectSettingsDir,
        projectIds: startup.projects.map((project) => project.id),
      });
      const isEnabled = enabledAnywhere({
        global: { extensions: migrateExtensionSwitches(global.settings.extensions) },
        projects: projectSwitches,
        threadExtensions: startup.threadExtensions,
      });
      const catalog = await buildCatalog({
        homeDir,
        projectPaths: startup.projects.map((project) => project.path),
        isEnabled,
      });
      const reserved = input.reservedToolNames ?? new Set<string>();
      const instances = await createExtensionInstances({
        catalog,
        reservedToolNames: reserved,
        enabledFor,
        log: {
          info: (line) => input.log.info(line),
          warn: (line) => input.log.warn(line),
          debug: (line) => input.log.debug(line),
        },
        postSystemEntry,
        hideTools,
        ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
      });
      // A reserved name never becomes an extension tool, so it never needs a restart either.
      loadedTools = new Set([...instances.toolNames, ...reserved]);
      return {
        extension: instances.extension,
        runEnded: instances.runEnded,
        dispose: instances.dispose,
      };
    },
    routes({ api, harness, log: routeLog }) {
      log ??= routeLog;
      provide({ harness, projection: options.threads.projection() });
      const route = apiRoutes.listExtensions;
      api.get(
        route.path,
        zValidator("param", route.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const projects = options.projects.service();
          await projects.ready();
          const project = projects.get(id);
          const settings = project === undefined ? undefined : await projects.settings(id);
          if (project === undefined || settings === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such project" });
          }
          const extensions = await listExtensionViews({
            homeDir,
            projectPath: project.path,
            isEnabled: (extensionId) => settings.isExtensionEnabled(extensionId),
            loadedTools,
          });
          return c.json({ extensions } satisfies ListExtensionsResponse);
        },
      );
    },
  };
}
