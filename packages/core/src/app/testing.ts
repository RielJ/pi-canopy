/** Test helpers: a server on a temp directory. */
import { join } from "node:path";
import { type Logger, pino } from "pino";
import type { TailscaleLookups } from "@/features/auth/tailscale/policy";
import { networkConfigFor, serverPathsFor } from "./config";
import { type CanopyServer, createServer } from "./create-server";
import type { ServerFeature } from "./feature";

export const TEST_ORIGIN = "http://127.0.0.1:7420";

export async function bootTestServer({
  dir,
  features = [],
  port = 7420,
  webDistDir = join(dir, "web-dist"),
  log = pino({ level: "silent" }),
  publicUrl,
  tailscaleSignIn,
  tailscale,
  trustedOrigins,
  devCookies = false,
}: {
  dir: string;
  features?: readonly ServerFeature[];
  port?: number;
  /** Default: `<dir>/web-dist`, which does not exist, so tests never read the real web build. */
  webDistDir?: string;
  log?: Logger;
  /** `config.json` `publicUrl`: the pairing-link origin and better-auth `baseURL`. */
  publicUrl?: string;
  /** `config.json` `tailscaleSignIn`; needs `publicUrl`. */
  tailscaleSignIn?: Parameters<typeof networkConfigFor>[0]["tailscaleSignIn"];
  /** Fake Tailscale lookups. */
  tailscale?: TailscaleLookups;
  /** Extra trusted origins, e.g. {@link TEST_ORIGIN} when the server listens on port 0. */
  trustedOrigins?: readonly string[];
  /** `$PI_CANOPY_DEV_COOKIES`. */
  devCookies?: boolean;
}): Promise<CanopyServer> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  return createServer({
    paths,
    network: networkConfigFor({
      port,
      devCookies,
      ...(trustedOrigins === undefined ? {} : { trustedOrigins }),
      ...(publicUrl === undefined ? {} : { publicUrl }),
      ...(tailscaleSignIn === undefined ? {} : { tailscaleSignIn }),
    }),
    features,
    log,
    webDistDir,
    ...(tailscale === undefined ? {} : { tailscale }),
  });
}

/** Pair one device: mint a link, verify its OTT over HTTP, return the session token and cookie. */
export async function pair(server: CanopyServer): Promise<{ token: string; cookie: string }> {
  const link = await server.mintPairingLink();
  const ott = new URLSearchParams(new URL(link.url).hash.slice(1)).get("ott");
  if (ott === null) throw new Error("pairing link has no ott");
  const res = await server.app.request(`${TEST_ORIGIN}/api/auth/one-time-token/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: TEST_ORIGIN },
    body: JSON.stringify({ token: ott }),
  });
  const token = res.headers.get("set-auth-token");
  const setCookie = res.headers.get("set-cookie");
  if (res.status !== 200 || token === null || setCookie === null) {
    throw new Error(`verify failed with ${res.status}`);
  }
  const cookie = setCookie.split(";")[0];
  if (cookie === undefined) throw new Error("no cookie pair in set-cookie");
  return { token, cookie };
}
