/**
 * Server composition (spec §6.4): auth, models, the Harness, the HTTP app, and the features that
 * plug into them through {@link ServerFeature}.
 */
import { type Server, createServer as createHttpServer } from "node:http";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { type AuthContext, createModels, type Models, type Provider } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import {
  createRegistry,
  type Extension,
  type Harness,
  type HarnessOptions,
  type Tx,
} from "@earendil-works/pi-durable";
import { getRequestListener } from "@hono/node-server";
import type { Hono } from "hono";
import type { Logger } from "pino";
import { type CanopyAuth, type OpenedAuth, openAuth } from "@/features/auth/create-auth";
import { ensureOwner, type OwnerId, type PairingLink } from "@/features/auth/owner";
import { mintPairLink } from "@/features/auth/pair-link/pair-link";
import { loadOrCreateAuthSecret } from "@/features/auth/secret";
import {
  cliTailscaleLookups,
  resolveTailscaleSignInPolicy,
  type TailscaleLookups,
} from "@/features/auth/tailscale/policy";
import { createAuthFileCredentialStore } from "@/features/models/auth-file-store";
import { createCappedModels } from "@/features/models/capped-models";
import { loadModelConfig, type ModelConfig } from "@/features/models/model-config";
import type { ModelsPaths } from "@/features/models/paths";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  appOrigin,
  DEFAULT_WEB_DIST_DIR,
  ensureServerDirs,
  type NetworkConfig,
  type ServerPaths,
} from "./config";
import { createApp } from "./create-app";
import type { FeatureBaseContext, HarnessContribution, ServerFeature } from "./feature";

export type CreateServerInput = {
  readonly paths: ServerPaths;
  /** pi CLI files: `auth.json`, `models.json`, `settings.json`, and the pi-canopy `config.json`. */
  readonly modelsPaths: ModelsPaths;
  readonly network: NetworkConfig;
  readonly features: readonly ServerFeature[];
  readonly log: Logger;
  /** pi-ai providers to register. Default: every pi-ai built-in provider. */
  readonly providers?: () => readonly Provider[];
  /** pi-ai's ambient auth lookup (env vars, credential files). Default: pi-ai's own. Tests pass an empty one. */
  readonly authContext?: AuthContext;
  readonly context?: Context;
  /** The built web app to serve. Default: {@link DEFAULT_WEB_DIST_DIR} (`packages/web/dist`). */
  readonly webDistDir?: string;
  /** Tailscale lookups for `tailscaleSignIn`. Default: the `tailscale` CLI. Read only when it is on. */
  readonly tailscale?: TailscaleLookups;
};

export type CanopyServer = {
  readonly app: Hono;
  readonly auth: CanopyAuth;
  readonly harness: Harness;
  readonly models: Models;
  readonly owner: OwnerId;
  /**
   * A fresh single-use pairing link at {@link appOrigin}: `network.publicOrigin` when set, else
   * `http://<bind>:<port>` (`port` defaults to `network.port`). The caller prints it; nothing else may.
   */
  mintPairingLink(input?: { port?: number }): Promise<PairingLink>;
  /** Start listening on `network.bind:network.port` (0 picks a free port). */
  listen(): Promise<{ readonly server: Server; readonly port: number }>;
  /** Stop accepting, close open connections, close features, the Harness (flushes, closes storage) and auth. Idempotent. */
  close(): Promise<void>;
};

function buildModels({
  modelsPaths,
  modelConfig,
  providers,
  authContext,
}: {
  modelsPaths: ModelsPaths;
  modelConfig: ModelConfig;
  providers: () => readonly Provider[];
  authContext: AuthContext | undefined;
}): Models {
  const inner = createModels({
    credentials: createAuthFileCredentialStore({ path: modelsPaths.authJson }),
    ...(authContext === undefined ? {} : { authContext }),
  });
  for (const provider of providers()) inner.setProvider(provider);
  return createCappedModels({ models: inner, config: modelConfig });
}

function mergeContributions(
  contributions: readonly { feature: string; contribution: HarnessContribution }[],
): Pick<HarnessOptions, "env" | "conversationCreated"> & {
  extensions: readonly Extension[];
  optionalExtensions: readonly Extension[];
} {
  const envs = contributions.filter(({ contribution }) => contribution.env !== undefined);
  if (envs.length > 1) {
    const names = envs.map(({ feature }) => feature).join(", ");
    throw new Error(`more than one feature provides the harness env: ${names}`);
  }
  const env = envs[0]?.contribution.env;
  const created = contributions.flatMap(({ contribution }) =>
    contribution.conversationCreated === undefined ? [] : [contribution.conversationCreated],
  );
  const conversationCreated =
    created.length === 0
      ? undefined
      : async (
          tx: Tx,
          conversation: Parameters<NonNullable<HarnessOptions["conversationCreated"]>>[1],
        ) => {
          for (const each of created) await each(tx, conversation);
        };
  return {
    extensions: contributions.flatMap(({ contribution }) => contribution.extensions ?? []),
    optionalExtensions: contributions.flatMap(
      ({ contribution }) => contribution.optionalExtensions ?? [],
    ),
    ...(env === undefined ? {} : { env }),
    ...(conversationCreated === undefined ? {} : { conversationCreated }),
  };
}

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

/**
 * Fails on a duplicate name, or a feature listed before one it `requires` or requiring a name not
 * in the list. Runs before anything opens.
 */
function checkFeatureOrder(features: readonly ServerFeature[]): void {
  const all = new Set<string>();
  for (const feature of features) {
    if (all.has(feature.name)) throw new Error(`duplicate server feature: ${feature.name}`);
    all.add(feature.name);
  }
  const before = new Set<string>();
  for (const feature of features) {
    for (const required of feature.requires ?? []) {
      if (!all.has(required)) {
        throw new Error(
          `server feature ${feature.name} requires ${required}, which is not in the feature list`,
        );
      }
      if (!before.has(required)) {
        throw new Error(
          `server feature ${feature.name} requires ${required}, so list ${required} before ${feature.name}`,
        );
      }
    }
    before.add(feature.name);
  }
}

export async function createServer(input: CreateServerInput): Promise<CanopyServer> {
  const { paths, network, log } = input;
  const context = input.context ?? BACKGROUND_CONTEXT;
  checkFeatureOrder(input.features);

  await ensureServerDirs(paths);
  // With `publicUrl` https, better-auth names the session cookie `__Secure-better-auth.session_token`
  // and sets `Secure` on it: `createCookieGetter` picks the prefix from `baseURL.startsWith("https://")`
  // and sets `secure: !!secureCookiePrefix` (`better-auth/dist/cookies/index.mjs:23`, `:32-34`).
  // Every read goes through the same `authCookies.sessionToken.name`
  // (`dist/api/routes/session.mjs:42`), so the pair page, the web's get-session and the WS session
  // checks find it under the prefixed name. A plain-http `baseURL` keeps today's unprefixed cookie.
  const origin = appOrigin({ network });
  const secret = await loadOrCreateAuthSecret({ path: paths.authSecret });
  const openedAuth: OpenedAuth = await openAuth({
    path: paths.authDb,
    secret,
    baseURL: origin,
    trustedOrigins: network.trustedOrigins,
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
    const { auth } = openedAuth;
    const owner = await ensureOwner(auth);
    const modelConfig = await loadModelConfig({ paths: input.modelsPaths });
    const models = buildModels({
      modelsPaths: input.modelsPaths,
      modelConfig,
      providers: input.providers ?? builtinProviders,
      authContext: input.authContext,
    });
    const baseFor = (feature: ServerFeature): FeatureBaseContext => ({
      paths,
      network,
      models,
      modelConfig,
      log: log.child({ feature: feature.name }),
    });

    const contributions: { feature: string; contribution: HarnessContribution }[] = [];
    for (const feature of input.features) {
      if (feature.harness === undefined) continue;
      contributions.push({
        feature: feature.name,
        contribution: await feature.harness(baseFor(feature)),
      });
    }
    const { extensions, optionalExtensions, ...harnessHooks } = mergeContributions(contributions);
    const registry = createRegistry();
    for (const extension of [...extensions, ...optionalExtensions]) registry.install(extension);

    const { harness, storage } = await openSqliteHarness({
      path: paths.harnessDb,
      options: {
        models,
        registry,
        // The default selection: every extension but the optional ones (`HarnessSettings.extensions`).
        settings: { compaction: modelConfig.compaction, extensions },
        ...harnessHooks,
      },
      context,
    });
    cleanups.push(() => harness.close(context));

    const app = await createApp({
      auth,
      network,
      log,
      webDistDir: input.webDistDir ?? DEFAULT_WEB_DIST_DIR,
      mountRoutes: async (api) => {
        for (const feature of input.features) {
          await feature.routes?.({ ...baseFor(feature), api, harness, storage, auth });
        }
      },
    });
    // After every `routes` resolved: a resumed run reads the services and the settings they load.
    harness.resume();

    let server: Server | undefined;
    let closing: Promise<void> | undefined;

    return {
      app,
      auth,
      harness,
      models,
      owner,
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
          await feature.listening?.({ ...baseFor(feature), server: http, harness, auth });
        }
        const address = http.address();
        if (address === null || typeof address === "string") throw new Error("server has no port");
        return { server: http, port: address.port };
      },
      close() {
        closing ??= (async () => {
          // Reverse order: the HTTP server stops accepting first, then features close (ending
          // their long-lived connections, such as upgraded WebSockets, which `http.close()` waits
          // for and `closeAllConnections()` skips), then HTTP drains, then the Harness, then auth.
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
