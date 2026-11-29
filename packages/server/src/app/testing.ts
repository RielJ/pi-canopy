/** Test helpers: a server on a temp directory with fake credentials and no ambient auth. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuthContext } from "@earendil-works/pi-ai";
import { type Logger, pino } from "pino";
import type { TailscaleLookups } from "@/features/auth/tailscale/policy";
import { networkConfigFor, serverPathsFor } from "./config";
import { type CanopyServer, createServer } from "./create-server";
import type { ServerFeature } from "./feature";
import { modelsFeature } from "./models-feature";

export const TEST_ORIGIN = "http://127.0.0.1:7420";

/** No env vars, no credential files: only the temp `auth.json` counts. */
export const EMPTY_AUTH_CONTEXT: AuthContext = {
  env: async () => undefined,
  fileExists: async () => false,
};

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(value), { mode: 0o600 });
}

export async function bootTestServer({
  dir,
  features = [modelsFeature],
  port = 7420,
  webDistDir = join(dir, "web-dist"),
  log = pino({ level: "silent" }),
  publicUrl,
  tailscaleSignIn,
  tailscale,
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
}): Promise<CanopyServer> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  return createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({
      port,
      ...(publicUrl === undefined ? {} : { publicUrl }),
      ...(tailscaleSignIn === undefined ? {} : { tailscaleSignIn }),
    }),
    features,
    log,
    authContext: EMPTY_AUTH_CONTEXT,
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
