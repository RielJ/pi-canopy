/**
 * The previews feature as the server runs it: the real source (the runs feature's target plus a
 * scratch worktree), the session-checking proxy, Tailscale Serve when `publicUrl` is a `*.ts.net`
 * name, and the boot cleanup. `./feature` holds the routes; tests build it with fakes.
 */
import type { ServerFeature } from "@/app/feature";
import { getSessionFromRequest } from "@/features/auth/session";
import { serverKeyOf } from "@/features/runs/processes/node-processes";
import { createScratchWorktrees } from "@/features/runs/tools/scratch";
import { createPreviewsFeature, type PreviewEntriesOf } from "./feature";
import { clearLeftovers, PREVIEW_PORTS, previewProcessEnv } from "./leftovers";
import { createPreviewManager } from "./preview-manager";
import { createProxyGateway } from "./proxy-gateway";
import { createPreviewSources, type PreviewTargetOf } from "./sources";
import { createTailscalePublisher, tailnetHostOf } from "./tailscale-publisher";

export function createLivePreviewsFeature({
  entriesOf,
  targetOf,
}: {
  entriesOf: PreviewEntriesOf;
  /** The runs feature's `previewTarget`; read per start, after `routes`. */
  targetOf: PreviewTargetOf;
}): ServerFeature {
  let inner: ServerFeature | undefined;
  return {
    name: "previews",
    routes(ctx) {
      const { auth, network, paths, log } = ctx;
      const host = tailnetHostOf(network.publicOrigin);
      const publisher = host === null ? undefined : createTailscalePublisher({ host });
      const serverKey = serverKeyOf(paths.dataDir);
      const sources = createPreviewSources({
        targetOf,
        scratch: createScratchWorktrees({ dataDir: paths.dataDir }),
      });
      const gateway = createProxyGateway({
        hasSession: async (headers) =>
          (await getSessionFromRequest({ auth, headers })).session !== null,
        signInUrl: network.publicOrigin,
        ...(publisher === undefined ? {} : { publisher }),
      });
      inner = createPreviewsFeature({
        entriesOf,
        sources,
        gateway,
        manager: createPreviewManager({
          sources,
          gateway,
          processEnv: (threadId) => previewProcessEnv(serverKey, threadId),
        }),
        cleanup: () =>
          clearLeftovers({
            serverKey,
            unpublishAll: publisher === undefined ? null : () => publisher.cleanup(PREVIEW_PORTS),
            log: (message) => log.info(message),
          }),
      });
      return inner.routes?.(ctx);
    },
    close() {
      return inner?.close?.();
    },
  };
}
