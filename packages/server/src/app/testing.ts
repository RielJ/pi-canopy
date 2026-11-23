/** Test helpers: a server on a temp directory with fake credentials and no ambient auth. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuthContext } from "@earendil-works/pi-ai";
import { pino } from "pino";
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
}: {
  dir: string;
  features?: readonly ServerFeature[];
  port?: number;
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
    network: networkConfigFor({ port }),
    features,
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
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
