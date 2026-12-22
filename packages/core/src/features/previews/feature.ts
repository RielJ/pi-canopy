/**
 * Previews (`.pi/plans/preview-spec.md`): runs one of a project's preview commands, such as
 * `pnpm dev`, for a thread, to open on this machine or through Tailscale Serve on the phone.
 */
import { join } from "node:path";
import type { ProjectId, ThreadId } from "@pi-canopy/shared/keys";
import type { PreviewCommand, PreviewView } from "@pi-canopy/shared/previews/preview";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { appOrigin } from "@/app/config";
import { ApiRouteError } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { ThreadRecords, TreeRecord } from "@/features/trees/records/thread-records";
import { createWorktreeRecords } from "@/features/trees/worktrees/worktree-records";
import { clearLeftovers, createPreviewLedger } from "./leftovers";
import {
  createPreviewManager,
  type PreviewManager,
  PreviewRefused,
  type PreviewTimes,
} from "./preview-manager";
import { openPreviewProxy } from "./preview-proxy";
import { createPreviewSources, isOpen } from "./preview-sources";
import {
  createTailscaleServe,
  DEFAULT_PREVIEW_PORTS,
  type PortRange,
  tailnetHostOf,
  type TailscaleRun,
} from "./tailscale-serve";

const IDLE_SWEEP_MS = 60_000;

const notFound = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message });

/** Answers a refused start or refresh with a 409. */
function refused(error: unknown): never {
  if (!(error instanceof PreviewRefused)) throw error;
  throw new ApiRouteError({ status: 409, code: "conflict", message: error.message });
}

export function createPreviewsFeature({
  records: recordsOf,
  commands,
  ports: portsOverride,
  tailscale,
  times,
}: {
  /** The trees feature's records. Asked once its routes are registered, so list it before this. */
  records: () => Pick<ThreadRecords, "getThread" | "getTree" | "onChange">;
  /** Project settings `previews`. */
  commands: (projectId: ProjectId) => readonly PreviewCommand[];
  /** Default: `config.json` `previewPorts`, else {@link DEFAULT_PREVIEW_PORTS}. */
  ports?: PortRange;
  /** Default: the `tailscale` command. */
  tailscale?: TailscaleRun;
  times?: Partial<PreviewTimes>;
}): ServerFeature {
  let shutDown: (() => Promise<void>) | undefined;
  return {
    name: "previews",
    async routes({ api, auth, network, paths, store, log }) {
      const records = recordsOf();
      const ports = portsOverride ?? network.previewPorts ?? DEFAULT_PREVIEW_PORTS;
      const sources = createPreviewSources({
        records,
        worktrees: createWorktreeRecords({ store }),
        dataDir: paths.dataDir,
      });
      const serve = createTailscaleServe({
        ports,
        ...(tailscale === undefined ? {} : { cli: tailscale }),
      });
      const host = tailnetHostOf(network.publicOrigin);
      const ledger = createPreviewLedger(join(paths.dataDir, "previews.json"));
      const manager: PreviewManager = createPreviewManager({
        sources,
        ledger,
        ports,
        tailnet: host === null ? null : { host, serve },
        openProxy: (input) =>
          openPreviewProxy({
            ...input,
            signInUrl: appOrigin({ network }),
            // Only the cookie counts, so an app may use `Authorization` itself. No refresh: the
            // proxy has no response of its own to put a renewed cookie on.
            hasSession: async (cookie) =>
              (await auth.api.getSession({
                headers: new Headers({ cookie }),
                query: { disableRefresh: true },
              })) !== null,
          }),
        ...(times === undefined ? {} : { times }),
        log,
      });

      // Starts wait for this, so it never takes a new preview for a leftover.
      const cleared = ledger
        .load()
        .then((leftovers) => clearLeftovers({ leftovers, ledger, ports, serve, log }))
        .catch((error: unknown) => {
          log.warn({ err: error }, "what the last server left of its previews was not cleared");
        });

      const sweep = setInterval(() => void manager.sweepIdle(), IDLE_SWEEP_MS);
      sweep.unref();
      const unsubscribe = records.onChange((change) => {
        if (change.kind !== "thread" || manager.list(change.id).length === 0) return;
        const thread = records.getThread(change.id);
        if (thread === undefined) {
          manager
            .forget(change.id)
            .then(() => sources.discard(change.id))
            .catch((error: unknown) => {
              log.warn({ err: error, threadId: change.id }, "preview worktree was not removed");
            });
        } else if (!isOpen(thread) || thread.worktreePath === null) {
          void manager.leaveWorktree(change.id);
        }
      });
      shutDown = async () => {
        clearInterval(sweep);
        unsubscribe();
        await cleared;
        await manager.close();
      };

      const treeOf = (threadId: ThreadId): TreeRecord => {
        const thread = records.getThread(threadId);
        const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
        if (tree === undefined) throw notFound(`No thread ${threadId}`);
        return tree;
      };
      const commandsOf = ({ projectId }: TreeRecord): readonly PreviewCommand[] =>
        projectId === null ? [] : commands(projectId);

      /** With the commits the thread gained since the preview checked its own out. */
      const withBehind = async (view: PreviewView): Promise<PreviewView> => {
        const { source, threadId } = view;
        if (source?.kind !== "commit") return view;
        const behind = await sources.behind({ threadId, commit: source.commit });
        return { ...view, source: { ...source, behind } };
      };

      registerRoute(api, contractRoutes.threadPreviews, async ({ params }) => {
        const tree = treeOf(params.id);
        const available = (await sources.targetOf(params.id)) !== undefined;
        return {
          entries: available ? [...commandsOf(tree)] : [],
          previews: await Promise.all(manager.list(params.id).map(withBehind)),
          available,
        };
      });

      registerRoute(api, contractRoutes.startPreview, async ({ params, body }) => {
        const name = body.name.toLowerCase();
        const entry = commandsOf(treeOf(params.id)).find(
          (each) => each.name.toLowerCase() === name,
        );
        if (entry === undefined) {
          throw notFound(`The project settings have no preview named "${body.name}"`);
        }
        if ((await sources.targetOf(params.id)) === undefined) {
          throw new ApiRouteError({
            status: 409,
            code: "conflict",
            message: "This thread has no repo to run a preview in",
          });
        }
        await cleared;
        return manager.start(params.id, entry).catch(refused);
      });

      registerRoute(api, contractRoutes.stopPreview, async ({ params }) => {
        const view = await manager.stop(params.previewId);
        if (view === undefined) throw notFound("No such preview");
        return view;
      });

      registerRoute(api, contractRoutes.refreshPreview, ({ params }) => {
        let view: PreviewView | undefined;
        try {
          view = manager.refresh(params.previewId);
        } catch (error) {
          refused(error);
        }
        if (view === undefined) throw notFound("No such preview");
        return view;
      });

      registerRoute(api, contractRoutes.previewLog, ({ params }) => {
        const lines = manager.log(params.previewId);
        if (lines === undefined) throw notFound("No such preview");
        return { lines };
      });
    },
    async close() {
      await shutDown?.();
    },
  };
}
