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
import type { z } from "zod";
import type { ServerPaths } from "@/app/config";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { EffectiveSettings } from "@/features/projects/project-service";
import type { ThreadsFeature } from "@/features/threads/feature";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { projectIdOf } from "@/features/threads/views/views";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { buildCatalog, enabledRefs, listExtensionViews, readLiveProjectPaths } from "./catalog";
import { detectExtensions } from "./detect";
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
  readonly projects: () => ExtensionsProjects;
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
   * Build the dispatcher from the catalog (global extensions plus every live project's, read from
   * the harness file before it opens). Call once from the runs feature's `harness` hook.
   */
  dispatcher(input: { readonly paths: ServerPaths; readonly log: Logger }): Promise<RunExtensions>;
};

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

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
  // The dispatcher's tool names from server start; Settings flags newer tools (F19).
  let loadedTools: ReadonlySet<string> | undefined;

  /** The thread's project, or undefined for a pre-LF root with none. */
  function projectOfThread(projection: ThreadProjection, threadId: string): Project | undefined {
    const thread = projection.thread(threadId);
    if (thread === undefined) return undefined;
    const projectId = projectIdOf(projection, thread);
    return projectId === undefined ? undefined : options.projects().get(projectId);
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
    const projects = options.projects();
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
    const wanted = new Set(ids);
    return {
      cwd: thread.doc.build?.worktree ?? project.path,
      extensions: enabledRefs(detected, (id) => wanted.has(id)),
    };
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
      const projectPaths = await readLiveProjectPaths({
        harnessDb: input.paths.harnessDb,
        context,
      });
      const catalog = await buildCatalog({ homeDir, projectPaths });
      const instances = await createExtensionInstances({
        catalog,
        enabledFor,
        log: (line) => input.log.warn(line),
        postSystemEntry,
        ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
      });
      loadedTools = instances.toolNames;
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
          const projects = options.projects();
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
