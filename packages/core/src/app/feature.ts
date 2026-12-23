/**
 * How feature modules plug into the server without editing `app/`. `createServer` calls each hook
 * in array order:
 *
 * 1. `routes(ctx)` on the session-checked `/api` router. Each is awaited before the next starts.
 *    Register handlers with `registerRoute`, never with `api.get`/`api.post`.
 * 2. `listening(ctx)` once the HTTP server listens (e.g. attach the WS upgrade handler).
 * 3. `close()` on shutdown, after the HTTP server stops accepting (upgraded sockets are still
 *    open; close them here), in reverse order.
 */
import type { Server } from "node:http";
import type { Hono } from "hono";
import type { Logger } from "pino";
import type { CanopyAuth } from "@/features/auth/create-auth";
import type { SessionVariables } from "@/features/auth/session";
import type { Store } from "@/features/store/store";
import type { NetworkConfig, ServerPaths } from "./config";

/**
 * What `@hono/node-server` passes as `c.env`: the raw request, for its peer address. Absent when a
 * test calls `app.request` without it.
 */
export type PeerBindings = {
  readonly incoming?: { readonly socket: { readonly remoteAddress?: string | undefined } };
};

/** Hono env of the `/api` router: `c.var.session` is the caller's better-auth session. */
export type ApiEnv = { Variables: SessionVariables; Bindings: PeerBindings };

/** What every hook can read. */
export type FeatureBaseContext = {
  readonly paths: ServerPaths;
  readonly network: NetworkConfig;
  /** `canopy.sqlite`, opened by `createServer` and closed with it. */
  readonly store: Store;
  /** A child logger named after the feature. */
  readonly log: Logger;
};

export type FeatureRouteContext = FeatureBaseContext & {
  /** Routes are relative to `/api`; every request here already has a valid session. */
  readonly api: Hono<ApiEnv>;
  readonly auth: CanopyAuth;
};

export type FeatureListeningContext = FeatureBaseContext & {
  readonly server: Server;
  readonly auth: CanopyAuth;
};

export type ServerFeature = {
  /** Unique; names the feature's logger and boot errors. */
  readonly name: string;
  readonly routes?: (ctx: FeatureRouteContext) => void | Promise<void>;
  readonly listening?: (ctx: FeatureListeningContext) => void | Promise<void>;
  readonly close?: () => void | Promise<void>;
  /**
   * Asked when a browser loads a page. True: the server is about to restart, so the browser gets a
   * page that waits and loads again instead of the app.
   */
  readonly switchesOnPageLoad?: () => Promise<boolean>;
};
