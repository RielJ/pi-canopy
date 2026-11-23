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
  type Harness,
  type HarnessOptions,
  type Tx,
} from "@earendil-works/pi-durable";
import { getRequestListener } from "@hono/node-server";
import type { Hono } from "hono";
import type { Logger } from "pino";
import {
  type CanopyAuth,
  ensureOwner,
  loadOrCreateAuthSecret,
  mintPairingLink,
  type OpenedAuth,
  openAuth,
  type OwnerId,
  type PairingLink,
} from "@/features/auth";
import {
  createAuthFileCredentialStore,
  createCappedModels,
  loadModelConfig,
  type ModelConfig,
  type ModelsPaths,
} from "@/features/models";
import { openSqliteHarness } from "@/lib/durable";
import { ensureServerDirs, type NetworkConfig, type ServerPaths } from "./config";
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
};

export type CanopyServer = {
  readonly app: Hono;
  readonly auth: CanopyAuth;
  readonly harness: Harness;
  readonly models: Models;
  readonly owner: OwnerId;
  /** A fresh single-use pairing link for `http://<bind>:<port>`. The caller prints it; nothing else may. */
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
  extensions: HarnessContribution["extensions"];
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
    ...(env === undefined ? {} : { env }),
    ...(conversationCreated === undefined ? {} : { conversationCreated }),
  };
}

export async function createServer(input: CreateServerInput): Promise<CanopyServer> {
  const { paths, network, log } = input;
  const context = input.context ?? BACKGROUND_CONTEXT;
  const names = new Set<string>();
  for (const feature of input.features) {
    if (names.has(feature.name)) throw new Error(`duplicate server feature: ${feature.name}`);
    names.add(feature.name);
  }

  await ensureServerDirs(paths);
  const origin = `http://${network.bind}:${network.port}`;
  const secret = await loadOrCreateAuthSecret({ path: paths.authSecret });
  const openedAuth: OpenedAuth = await openAuth({
    path: paths.authDb,
    secret,
    baseURL: origin,
    trustedOrigins: network.trustedOrigins,
    log: log.child({ feature: "auth" }),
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
    const { extensions, ...harnessHooks } = mergeContributions(contributions);
    const registry = createRegistry();
    for (const extension of extensions ?? []) registry.install(extension);

    const { harness } = await openSqliteHarness({
      path: paths.harnessDb,
      options: {
        models,
        registry,
        settings: { compaction: modelConfig.compaction },
        ...harnessHooks,
      },
      context,
    });
    cleanups.push(() => harness.close(context));
    harness.resume();

    const app = createApp({
      auth,
      network,
      log,
      mountRoutes: (api) => {
        for (const feature of input.features) {
          feature.routes?.({ ...baseFor(feature), api, harness, auth });
        }
      },
    });

    let server: Server | undefined;
    let closing: Promise<void> | undefined;

    return {
      app,
      auth,
      harness,
      models,
      owner,
      mintPairingLink: ({ port } = {}) =>
        mintPairingLink({
          auth,
          owner,
          origin: `http://${network.bind}:${port ?? network.port}`,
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
          // Reverse order: HTTP server first, then features, then the Harness, then auth.
          const httpCleanup = server === undefined ? undefined : cleanups.pop();
          await httpCleanup?.();
          for (const feature of [...input.features].reverse()) await feature.close?.();
          await runCleanups();
        })();
        return closing;
      },
    };
  } catch (error) {
    await runCleanups();
    throw error;
  }
}
