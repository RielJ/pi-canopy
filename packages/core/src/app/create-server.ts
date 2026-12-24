/**
 * Server composition: auth, the HTTP app, and the features that plug into them through
 * {@link ServerFeature}.
 */
import { type Server, createServer as createHttpServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import type { Hono } from "hono";
import type { Logger } from "pino";
import { type CanopyAuth, type OpenedAuth, openAuth } from "@/features/auth/create-auth";
import { ensureOwner, type OwnerId, type PairingLink } from "@/features/auth/owner";
import { mintPairLink } from "@/features/auth/pair-link/pair-link";
import { loadOrCreateAuthSecret } from "@/features/auth/secret";
import { openStore, type Store } from "@/features/store/store";
import {
  cliTailscaleLookups,
  resolveTailscaleSignInPolicy,
  type TailscaleLookups,
} from "@/features/auth/tailscale/policy";
import {
  appOrigin,
  DEFAULT_WEB_DIST_DIR,
  ensureServerDirs,
  type NetworkConfig,
  type ServerPaths,
} from "./config";
import { createApp } from "./create-app";
import type { FeatureBaseContext, ServerFeature } from "./feature";

export type CreateServerInput = {
  readonly paths: ServerPaths;
  readonly network: NetworkConfig;
  readonly features: readonly ServerFeature[];
  readonly log: Logger;
  /** The built web app to serve. Default: {@link DEFAULT_WEB_DIST_DIR} (`packages/web/dist`). */
  readonly webDistDir?: string;
  /** Tailscale lookups for `tailscaleSignIn`. Default: the `tailscale` CLI. Read only when it is on. */
  readonly tailscale?: TailscaleLookups;
};

export type CanopyServer = {
  readonly app: Hono;
  readonly auth: CanopyAuth;
  readonly owner: OwnerId;
  /** `<dataDir>/canopy.sqlite`, migrated. Closed by `close()`. */
  readonly store: Store;
  /**
   * A fresh single-use pairing link at {@link appOrigin}: `network.publicOrigin` when set, else
   * `http://<bind>:<port>` (`port` defaults to `network.port`). The caller prints it; nothing else may.
   */
  mintPairingLink(input?: { port?: number }): Promise<PairingLink>;
  /** Start listening on `network.bind:network.port` (0 picks a free port). */
  listen(): Promise<{ readonly server: Server; readonly port: number }>;
  /** Stop accepting, close open connections, close features and auth. Idempotent. */
  close(): Promise<void>;
};

/**
 * Shutdown that always gets to the end: `stopHttp` starts first and is awaited after every
 * feature closed; each step runs even if an earlier one threw. Throws the one error, or an
 * `AggregateError` of all of them, once everything ran.
 */
async function shutDown({
  stopHttp,
  features,
  cleanups,
}: {
  stopHttp: (() => Promise<void> | void) | undefined;
  features: readonly ServerFeature[];
  cleanups: readonly (() => Promise<void> | void)[];
}): Promise<void> {
  const errors: unknown[] = [];
  const attempt = async (step: () => Promise<void> | void): Promise<void> => {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  };
  // Starts now; `attempt` catches it, so it is never an unhandled rejection while features close.
  const httpClosed = attempt(() => stopHttp?.());
  for (const feature of features) await attempt(() => feature.close?.());
  await httpClosed;
  for (const cleanup of cleanups) await attempt(cleanup);
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "server close failed");
}

/** Fails on a duplicate feature name. Runs before anything opens. */
function checkFeatureNames(features: readonly ServerFeature[]): void {
  const seen = new Set<string>();
  for (const feature of features) {
    if (seen.has(feature.name)) throw new Error(`duplicate server feature: ${feature.name}`);
    seen.add(feature.name);
  }
}

export async function createServer(input: CreateServerInput): Promise<CanopyServer> {
  const { paths, network, log } = input;
  checkFeatureNames(input.features);

  await ensureServerDirs(paths);
  // With `publicUrl` https, better-auth names the session cookie `__Secure-better-auth.session_token`
  // and sets `Secure` on it; every read goes through the same cookie name, so the pair page, the
  // web's get-session and the WS session checks find it. A plain-http `baseURL` keeps the
  // unprefixed cookie.
  const origin = appOrigin({ network });
  const secret = await loadOrCreateAuthSecret({ path: paths.authSecret });
  const openedAuth: OpenedAuth = await openAuth({
    path: paths.authDb,
    secret,
    baseURL: origin,
    trustedOrigins: network.trustedOrigins,
    devCookies: network.devCookies,
    log: log.child({ feature: "auth" }),
    tailscaleSignIn: await resolveTailscaleSignInPolicy({
      config: network.tailscaleSignIn,
      lookups: input.tailscale ?? cliTailscaleLookups(),
      log: log.child({ feature: "auth" }),
    }),
  });
  const cleanups: (() => Promise<void> | void)[] = [() => openedAuth.close()];
  const runCleanups = async (): Promise<void> => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  };

  try {
    const store = await openStore({ path: paths.canopyDb });
    cleanups.push(() => store.close());
    const { auth } = openedAuth;
    const owner = await ensureOwner(auth);
    const baseFor = (feature: ServerFeature): FeatureBaseContext => ({
      paths,
      network,
      store,
      log: log.child({ feature: feature.name }),
    });

    const app = await createApp({
      auth,
      network,
      log,
      webDistDir: input.webDistDir ?? DEFAULT_WEB_DIST_DIR,
      switchesOnPageLoad: async () => {
        for (const feature of input.features) {
          if ((await feature.switchesOnPageLoad?.()) === true) return true;
        }
        return false;
      },
      mountRoutes: async (api) => {
        for (const feature of input.features) {
          await feature.routes?.({ ...baseFor(feature), api, auth });
        }
      },
    });

    let server: Server | undefined;
    let closing: Promise<void> | undefined;

    return {
      app,
      auth,
      owner,
      store,
      mintPairingLink: ({ port } = {}) =>
        mintPairLink({
          opened: openedAuth,
          origin: appOrigin({ network, ...(port === undefined ? {} : { port }) }),
        }),
      async listen() {
        if (server !== undefined) throw new Error("server is already listening");
        const http = createHttpServer(getRequestListener(app.fetch));
        await new Promise<void>((resolve, reject) => {
          http.once("error", reject);
          http.listen(network.port, network.bind, () => {
            http.off("error", reject);
            resolve();
          });
        });
        // Set only once listening, so `close()` pops this cleanup and nothing else.
        server = http;
        cleanups.push(
          () =>
            new Promise<void>((resolve) => {
              http.close(() => resolve());
              http.closeAllConnections();
            }),
        );
        for (const feature of input.features) {
          await feature.listening?.({ ...baseFor(feature), server: http, auth });
        }
        const address = http.address();
        if (address === null || typeof address === "string") throw new Error("server has no port");
        return { server: http, port: address.port };
      },
      close() {
        closing ??= (async () => {
          // Reverse order: the HTTP server stops accepting first, then features close (ending
          // their long-lived connections, such as upgraded WebSockets, which `http.close()` waits
          // for and `closeAllConnections()` skips), then HTTP drains, then auth.
          const httpCleanup = server === undefined ? undefined : cleanups.pop();
          await shutDown({
            stopHttp: httpCleanup,
            features: input.features.toReversed(),
            cleanups: cleanups.splice(0).toReversed(),
          });
        })();
        return closing;
      },
    };
  } catch (error) {
    await runCleanups();
    throw error;
  }
}
