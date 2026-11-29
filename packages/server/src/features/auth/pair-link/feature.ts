/**
 * `POST /pair-links`: a signed-in client mints a fresh single-use pairing link, which the web app
 * shows as a QR code (Pair a device). Same link as the one `runServer` prints at boot
 * (`pair-link.ts`), at the same origin (`appOrigin`).
 *
 * The link is a credential until used or expired. It goes into the response body only: no log
 * line here names it, nothing on the `/api` path logs bodies, and `Cache-Control: no-store` keeps
 * it out of HTTP caches.
 */
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { CreatePairLinkResponse } from "@pi-canopy/shared/auth/pair-link";
import { appOrigin, localOrigin } from "@/app/config";
import type { ServerFeature } from "@/app/feature";
import type { CanopyAuth } from "../create-auth";
import type { PairingLink } from "../owner";
import { mintPairLink } from "./pair-link";
import { isReachableOrigin } from "./reachable";

/** Mints one link for the owner at `origin`. */
export type MintPairLink = (input: { auth: CanopyAuth; origin: string }) => Promise<PairingLink>;

export type PairLinkFeatureOptions = {
  /** Default: {@link mintPairLink}. Tests pass one that fails. */
  readonly mint?: MintPairLink;
};

const defaultMint: MintPairLink = ({ auth, origin }) => mintPairLink({ opened: { auth }, origin });

export function createPairLinkFeature(options: PairLinkFeatureOptions = {}): ServerFeature {
  const mint = options.mint ?? defaultMint;
  // The port the server really listens on, for `config.json` `port: 0`. Until `listening` runs
  // (and in tests that call `app.request` without listening) `network.port` stands.
  let listenedPort: number | undefined;

  return {
    name: "pair-link",
    routes({ api, auth, network }) {
      api.post(apiRoutes.createPairLink.path, async (c) => {
        const port = listenedPort === undefined ? {} : { port: listenedPort };
        const origin = appOrigin({ network, ...port });
        const link = await mint({ auth, origin });
        const body = {
          url: link.url,
          expiresAt: link.expiresAt.toISOString(),
          reachable: isReachableOrigin(origin),
          // Not the link's origin: behind a loopback `publicUrl` that is the proxy, not the server.
          localOrigin: localOrigin({ network, ...port }),
        } satisfies CreatePairLinkResponse;
        return c.json(body, 200, { "Cache-Control": "no-store" });
      });
    },
    listening({ server }) {
      const address = server.address();
      if (address !== null && typeof address !== "string") listenedPort = address.port;
    },
  };
}
