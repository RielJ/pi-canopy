/**
 * How feature modules plug into the server (M1.3 runs/tools, M1.6 sync, M1.7 threads, …) without
 * editing `app/`. `createServer` calls each hook in array order:
 *
 * 1. `harness(ctx)` before the Harness opens; contributions are merged into `HarnessOptions`.
 * 2. `routes(ctx)` after it opens, on the session-checked `/api` router. Each is awaited before the
 *    next one starts, and the Harness resumes interrupted runs only after the last one resolved, so
 *    state a `routes` loads (the project settings) is in place before any later feature, resumed
 *    run or request reads it.
 * 3. `listening(ctx)` once the HTTP server listens (e.g. attach the WS upgrade handler).
 * 4. `close()` on shutdown, after the HTTP server stops accepting (upgraded sockets are still open;
 *    close them here) and before the Harness closes, in reverse order.
 */
import type { Server } from "node:http";
import type { Models } from "@earendil-works/pi-ai";
import type { Extension, Harness, HarnessOptions, Storage } from "@earendil-works/pi-durable";
import type { Hono } from "hono";
import type { Logger } from "pino";
import type { CanopyAuth } from "@/features/auth/create-auth";
import type { SessionVariables } from "@/features/auth/session";
import type { ModelConfig } from "@/features/models/model-config";
import type { NetworkConfig, ServerPaths } from "./config";

/** Hono env of the `/api` router: `c.var.session` is the caller's better-auth session. */
export type ApiEnv = { Variables: SessionVariables };

/** What every hook can read. */
export type FeatureBaseContext = {
  readonly paths: ServerPaths;
  readonly network: NetworkConfig;
  /** Capped `Models` (pi-ai built-in providers over the pi CLI `auth.json`). */
  readonly models: Models;
  readonly modelConfig: ModelConfig;
  /** A child logger named after the feature. */
  readonly log: Logger;
};

/** A feature's part of `HarnessOptions`. */
export type HarnessContribution = {
  /** Installed into the registry in feature order; every conversation selects them by default. */
  readonly extensions?: readonly Extension[];
  /**
   * Installed after every feature's `extensions`, but not selected by default: only conversations
   * whose `pi.agent.extensions` names them use them (a build thread's coding tools, M4).
   */
  readonly optionalExtensions?: readonly Extension[];
  /** Built-in tool environment factory. At most one feature may provide it; a second one fails boot. */
  readonly env?: HarnessOptions["env"];
  /** Runs inside the commit that creates a conversation; all features' callbacks run in feature order. */
  readonly conversationCreated?: HarnessOptions["conversationCreated"];
};

export type FeatureRouteContext = FeatureBaseContext & {
  /** Routes are relative to `/api`; every request here already has a valid session. */
  readonly api: Hono<ApiEnv>;
  readonly harness: Harness;
  /**
   * The Storage under `harness`, for reads `Tx` lacks: `scanSubmissions` and `scanDocuments`
   * (pi-durable 1.6.0 `dist/types.d.ts:1224`, `:1232`). Read only: every write goes through
   * `harness.commit`.
   */
  readonly storage: Storage;
  readonly auth: CanopyAuth;
};

export type FeatureListeningContext = FeatureBaseContext & {
  readonly server: Server;
  readonly harness: Harness;
  readonly auth: CanopyAuth;
};

export type ServerFeature = {
  /** Unique; names the feature's logger and boot errors. */
  readonly name: string;
  /**
   * Names of features whose hooks must run before this one's (e.g. its `routes` reads a service
   * theirs builds). `createServer` fails boot when one is missing or listed after this feature.
   */
  readonly requires?: readonly string[];
  readonly harness?: (
    ctx: FeatureBaseContext,
  ) => HarnessContribution | Promise<HarnessContribution>;
  readonly routes?: (ctx: FeatureRouteContext) => void | Promise<void>;
  readonly listening?: (ctx: FeatureListeningContext) => void | Promise<void>;
  readonly close?: () => void | Promise<void>;
};

/**
 * The feature with more `requires` entries: an order edge only the composer knows, e.g. a
 * middleware that must wrap another feature's route. Hooks are closures, so the copy behaves the
 * same as the original.
 */
export function requiring<F extends ServerFeature>(feature: F, requires: readonly string[]): F {
  return { ...feature, requires: [...(feature.requires ?? []), ...requires] };
}
