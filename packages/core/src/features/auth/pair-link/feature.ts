/**
 * `POST /pair-links`: a signed-in client mints a fresh single-use pairing link, which the web app
 * shows as a QR code (Pair a device). Same link as the one `runServer` prints at boot
 * (`pair-link.ts`), at the same origin (`appOrigin`).
 *
 * The link is a credential until used or expired. It goes into the response body only: no log
 * line here names it, nothing on the `/api` path logs bodies, and `Cache-Control: no-store` keeps
 * it out of HTTP caches.
 *
 * `GET /pair-links/address`: whether the link's origin leads to this server (`check-address.ts`).
 */
import type { PairAddressCheck, PairLinkView } from "@pi-canopy/shared/devices/pairing";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { appOrigin, localOrigin } from "@/app/config";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { CanopyAuth } from "../create-auth";
import type { PairingLink } from "../owner";
import { checkAddress } from "./check-address";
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
      registerRoute<typeof contractRoutes.createPairLink, ApiEnv>(
        api,
        contractRoutes.createPairLink,
        async ({ context }) => {
          const port = listenedPort === undefined ? {} : { port: listenedPort };
          const origin = appOrigin({ network, ...port });
          const link = await mint({ auth, origin });
          context.header("Cache-Control", "no-store");
          return {
            url: link.url,
            expiresAt: link.expiresAt.toISOString(),
            reachable: isReachableOrigin(origin),
            // Not the link's origin: behind a loopback `publicUrl` that is the proxy, not the server.
            localOrigin: localOrigin({ network, ...port }),
          } satisfies PairLinkView;
        },
      );
      registerRoute<typeof contractRoutes.checkPairAddress, ApiEnv>(
        api,
        contractRoutes.checkPairAddress,
        async ({ context }) => {
          const port = listenedPort === undefined ? {} : { port: listenedPort };
          const origin = appOrigin({ network, ...port });
          context.header("Cache-Control", "no-store");
          return { origin, result: await checkAddress({ origin }) } satisfies PairAddressCheck;
        },
      );
    },
    listening({ server }) {
      const address = server.address();
      if (address !== null && typeof address !== "string") listenedPort = address.port;
    },
  };
}
