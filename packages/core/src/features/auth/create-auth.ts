/**
 * better-auth 1.7.27 setup for pi-canopy (spec §8). One owner user, no sign-up, no password, no
 * social login. The ways in are a pairing link (`one-time-token` plugin), Tailscale
 * (`./tailscale`) and, on this machine only, a PIN (`./pin`). The `bearer` plugin
 * accepts the same session as `Authorization: Bearer <session token>` for tests and the CLI.
 *
 * Storage: `<dataDir>/auth.sqlite` through the kysely adapter's `node:sqlite` dialect, which
 * better-auth picks when `database` is a `DatabaseSync`
 * (`@better-auth/core/dist/types/init-options.d.mts:544`, `@better-auth/kysely-adapter/dist/index.mjs:86-99`).
 * Migrations run programmatically on boot (`better-auth/db/migration`, `get-migration.d.mts:28-49`).
 */
import { DatabaseSync } from "node:sqlite";
import { betterAuth, type Auth, type BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { bearer } from "better-auth/plugins/bearer";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { PAIRING_TOKEN_MINUTES } from "@pi-canopy/shared/devices/pairing";
import type { Logger } from "pino";
import { preparePrivateSqliteFile } from "@/lib/private-sqlite-file";
import { loopbackCookie } from "./loopback-cookie";
import { pinSignIn } from "./pin/pin-plugin";
import { openPinStore, type PinStore } from "./pin/pin-store";
import type { AuthSecret } from "./secret";
import type { TailscaleSignInPolicy } from "./tailscale/caller";
import { tailscaleSignIn } from "./tailscale/tailscale-plugin";

/** better-auth routes live under this path; `/api/*` session checks skip it. */
export const AUTH_BASE_PATH = "/api/auth";

/**
 * The session cookie's prefix on a dev server (`NetworkConfig.devCookies`). It must start with
 * `better-auth.`: the preview proxy keeps every such cookie from the apps it shows.
 */
const DEV_COOKIE_PREFIX = "better-auth.dev";

/** A device session after pairing: 30 days, refreshed when older than 1 day (better-auth's rolling refresh). */
export const SESSION_EXPIRES_IN_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;

type AuthOptionsInput = {
  readonly database: DatabaseSync;
  readonly secret: AuthSecret;
  /** The origin better-auth builds its own URLs from, e.g. `http://127.0.0.1:7420`. */
  readonly baseURL: string;
  /** Origins the web app is served from; better-auth rejects cross-origin state-changing requests from others. */
  readonly trustedOrigins: readonly string[];
  readonly log: Logger;
  /** See `NetworkConfig.devCookies`. */
  readonly devCookies?: boolean;
  /** Sign in with Tailscale (`config.json` `tailscaleSignIn`); absent means off. */
  readonly tailscaleSignIn?: TailscaleSignInPolicy | undefined;
};

function authOptions(input: AuthOptionsInput & { readonly pins: PinStore }) {
  return {
    appName: "pi-canopy",
    baseURL: input.baseURL,
    basePath: AUTH_BASE_PATH,
    secret: input.secret,
    database: input.database,
    trustedOrigins: [...input.trustedOrigins],
    telemetry: { enabled: false },
    emailAndPassword: { enabled: false, disableSignUp: true },
    socialProviders: {},
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      // No freshness gate. better-auth's default (1 day) makes `GET /list-sessions` answer 403
      // SESSION_NOT_FRESH for any session created more than a day ago, and a refresh never moves
      // `createdAt`, so a phone paired 2 days ago could not list or revoke devices in Settings. The
      // gate protects nothing here: there is one owner, every paired device is that owner, and there
      // is no password to re-enter. freshAge also gates better-auth's update-user and delete-user
      // routes, which pi-canopy does not expose to the UI.
      freshAge: 0,
      additionalFields: {
        // Whether this device may open shells (spec SH-7). `input: false` makes better-auth's
        // `POST /update-session` refuse it, so a device cannot allow itself. Only
        // `setDeviceShells` in `./owner` writes it. It goes away with the session on revoke.
        shellAccess: { type: "boolean", required: false, input: false, defaultValue: false },
      },
    },
    // F50: better-auth turns its rate limit on when NODE_ENV=production and keys it by a client IP
    // read from `x-forwarded-for` (`@better-auth/core/dist/utils/ip.mjs:217-233`). pi-canopy binds
    // directly (loopback, Tailscale or LAN; no proxy sets that header), so every request fell into
    // one shared per-path bucket: no per-client protection, and anyone who can reach the port could
    // drain it and lock the owner out. Pairing tokens are minted server-side only
    // and single-use, and the PIN counts its own wrong tries (`./pin/pin-store`), so the limiter is
    // off.
    rateLimit: { enabled: false },
    advanced: {
      ...(input.devCookies === true ? { cookiePrefix: DEV_COOKIE_PREFIX } : {}),
      defaultCookieAttributes: { httpOnly: true, sameSite: "strict" },
    },
    logger: {
      log: (level, message) => {
        // Only the message: better-auth's extra args can carry request data, and tokens must never reach the log.
        input.log[level === "debug" ? "debug" : level]({ source: "better-auth" }, message);
      },
    },
    plugins: [
      bearer(),
      oneTimeToken({
        expiresIn: PAIRING_TOKEN_MINUTES,
        // `generate` throws for any request that came over HTTP (`one-time-token/index.mjs:54`);
        // only the server mints pairing links.
        disableClientRequest: true,
        storeToken: "hashed",
      }),
      tailscaleSignIn({
        database: input.database,
        policy: input.tailscaleSignIn,
        log: input.log.child({ source: "tailscale-sign-in" }),
      }),
      pinSignIn({
        pins: input.pins,
        command: input.devCookies === true ? DEV_CANOPY_COMMAND : "bun canopy",
        log: input.log.child({ source: "pin-sign-in" }),
      }),
      loopbackCookie(),
    ],
  } satisfies BetterAuthOptions;
}

/** Runs the `bun canopy` commands on the dev server's data (the `dev-canopy` recipe). */
const DEV_CANOPY_COMMAND = "just dev-canopy";

export type CanopyAuthOptions = ReturnType<typeof authOptions>;
export type CanopyAuth = Auth<CanopyAuthOptions>;

export type OpenedAuth = {
  readonly auth: CanopyAuth;
  /** The sign-in PIN, for `bun canopy pin`. */
  readonly pins: PinStore;
  /** Close `auth.sqlite`. Call after the HTTP server stops. */
  readonly close: () => void;
};

/**
 * How long a connection waits for another one's write lock before failing with SQLITE_BUSY. The
 * server and the CLI (`bun canopy pair`, `sessions revoke --all`) open `auth.sqlite` at the same
 * time; each write is one short statement, so a few seconds is plenty.
 */
export const AUTH_DB_BUSY_TIMEOUT_MS = 5_000;

/**
 * Open `auth.sqlite` at `path` (owner-only, 0600), run better-auth's migrations, and build the auth
 * instance. The database is in WAL mode with a busy timeout, so more than one process can hold it
 * open: readers never wait for the writer, and writers wait their turn instead of failing.
 */
export async function openAuth(
  input: Omit<AuthOptionsInput, "database"> & { readonly path: string },
): Promise<OpenedAuth> {
  await preparePrivateSqliteFile(input.path);
  const database = new DatabaseSync(input.path, { timeout: AUTH_DB_BUSY_TIMEOUT_MS });
  try {
    // Persistent once set; a no-op on a database that is already in WAL mode.
    database.exec("PRAGMA journal_mode = WAL");
    const pins = openPinStore({ database });
    const options = authOptions({ ...input, database, pins });
    const { runMigrations } = await getMigrations(options);
    await runMigrations();
    return { auth: betterAuth(options), pins, close: () => database.close() };
  } catch (error) {
    database.close();
    throw error;
  }
}
