/**
 * Previews (`.pi/plans/preview-spec.md`): run a project's preview command (e.g. `pnpm dev`) for a
 * thread and open it from the Mac or, through Tailscale Serve, the phone.
 *
 * The routes are thin: the manager owns the processes and ports, `entriesOf` reads the project's
 * commands, and the injected source and gateway decide where a command runs and how it is reached.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type {
  PreviewCommand,
  PreviewLogResponse,
  PreviewView,
  ThreadPreviewsResponse,
} from "@pi-canopy/shared/previews/preview";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import {
  createPreviewManager,
  type PreviewGateway,
  type PreviewManager,
  PreviewRefused,
  type PreviewSources,
} from "./preview-manager";

/** The thread's project commands; undefined when there is no such thread. */
export type PreviewEntriesOf = (
  threadId: string,
) => Promise<{ entries: readonly PreviewCommand[]; available: boolean } | undefined>;

const IDLE_SWEEP_MS = 60_000;

export function createPreviewsFeature({
  entriesOf,
  sources,
  gateway,
  manager = createPreviewManager({ sources, gateway }),
  cleanup = async () => undefined,
}: {
  entriesOf: PreviewEntriesOf;
  sources: PreviewSources;
  gateway: PreviewGateway;
  /** Tests pass one with short timeouts. */
  manager?: PreviewManager;
  /**
   * Clears what a crashed server left (published ports, running commands). Runs once at boot;
   * starts wait for it, so a cleanup never stops a new preview.
   */
  cleanup?: () => Promise<void>;
}): ServerFeature {
  let sweep: ReturnType<typeof setInterval> | undefined;
  return {
    name: "previews",
    routes({ api, log }) {
      const cleaned = cleanup().catch((err: unknown) =>
        log.warn({ err }, "preview cleanup after the last server failed"),
      );
      sweep = setInterval(() => {
        manager.sweepIdle().catch((err: unknown) => log.warn({ err }, "preview idle sweep failed"));
      }, IDLE_SWEEP_MS);
      sweep.unref();

      const noThread = () =>
        apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
      const noPreview = () =>
        apiErrorResponse({ status: 404, code: "not_found", message: "No such preview" });

      const list = apiRoutes.threadPreviews;
      api.get(
        list.path,
        zValidator("param", list.params, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const id = c.req.valid("param").id;
          const found = await entriesOf(id);
          if (found === undefined) return noThread();
          // A commit preview's `behind` is counted now: the thread's target moves while it runs.
          const previews = await Promise.all(
            manager.list(id).map(async (view) => {
              const source = view.source;
              if (source?.kind !== "commit" || sources.behind === undefined) return view;
              const behind = await sources.behind({ threadId: id, commit: source.commit });
              return { ...view, source: { ...source, behind } };
            }),
          );
          return c.json({
            entries: [...found.entries],
            previews,
            available: found.available,
          } satisfies ThreadPreviewsResponse);
        },
      );

      const start = apiRoutes.startPreview;
      api.post(
        start.path,
        zValidator("param", start.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", start.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const id = c.req.valid("param").id;
          const { name } = c.req.valid("json");
          const found = await entriesOf(id);
          if (found === undefined) return noThread();
          if (!found.available) {
            return apiErrorResponse({
              status: 409,
              code: "conflict",
              message: "This thread has no repo to run a preview in",
            });
          }
          const entry = found.entries.find(
            (each) => each.name.toLowerCase() === name.toLowerCase(),
          );
          if (entry === undefined) {
            return apiErrorResponse({
              status: 404,
              code: "not_found",
              message: `No preview named "${name}" in the project settings`,
            });
          }
          await cleaned;
          try {
            const view = await manager.start(id, entry);
            log.info({ threadId: id, preview: entry.name, previewId: view.id }, "preview started");
            return c.json(view satisfies PreviewView);
          } catch (err) {
            if (err instanceof PreviewRefused) {
              return apiErrorResponse({ status: 409, code: "conflict", message: err.message });
            }
            throw err;
          }
        },
      );

      const stop = apiRoutes.stopPreview;
      api.post(
        stop.path,
        zValidator("param", stop.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", stop.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const view = await manager.stop(c.req.valid("param").previewId);
          return view === undefined ? noPreview() : c.json(view satisfies PreviewView);
        },
      );

      const refresh = apiRoutes.refreshPreview;
      api.post(
        refresh.path,
        zValidator("param", refresh.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", refresh.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          try {
            const view = await manager.refresh(c.req.valid("param").previewId);
            return view === undefined ? noPreview() : c.json(view satisfies PreviewView);
          } catch (err) {
            if (err instanceof PreviewRefused) {
              return apiErrorResponse({ status: 409, code: "conflict", message: err.message });
            }
            throw err;
          }
        },
      );

      const logRoute = apiRoutes.previewLog;
      api.get(
        logRoute.path,
        zValidator("param", logRoute.params, (r) => (r.success ? undefined : badRequest(r.error))),
        (c) => {
          const lines = manager.log(c.req.valid("param").previewId);
          return lines === undefined ? noPreview() : c.json({ lines } satisfies PreviewLogResponse);
        },
      );
    },
    async close() {
      if (sweep !== undefined) clearInterval(sweep);
      await manager.close();
    },
  };
}
