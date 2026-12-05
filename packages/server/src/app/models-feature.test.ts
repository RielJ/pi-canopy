/**
 * `modelsFeature` with no pi login: `GET /api/models` lists nothing, and startup says how to log in
 * instead of leaving the first turn to fail with "Provider is not configured".
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ListModelsResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { createServer, type CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair } from "@/app/testing";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";

let dir: string | undefined;
let server: CanopyServer | undefined;

afterEach(async () => {
  await server?.close();
  if (dir !== undefined) await removeDir(dir);
  server = undefined;
  dir = undefined;
});

/** A listening server over `auth` (the pi CLI's auth.json), and every line it logged. */
async function start(auth: Record<string, unknown>) {
  dir = await tempDir("models-feature-");
  const agentDir = join(dir, "pi-agent");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "auth.json"), JSON.stringify(auth));
  // A built web app, so a checkout without `just build` logs no "web app not built" warning.
  const webDistDir = join(dir, "web");
  await mkdir(webDistDir, { recursive: true });
  await writeFile(join(webDistDir, "index.html"), "<!doctype html>");
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const lines: { level: number; msg: string }[] = [];
  const log = pino({ level: "info" }, { write: (line: string) => lines.push(JSON.parse(line)) });
  server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 0 }),
    features: [modelsFeature],
    log,
    authContext: EMPTY_AUTH_CONTEXT,
    webDistDir,
  });
  await server.listen();
  const { token } = await pair(server);
  const models = await callApi({ server, token }, "GET", "/models");
  return { lines, models: ListModelsResponseSchema.parse(models.json).models };
}

const WARN = 40;

describe("modelsFeature without a pi login", () => {
  it("lists no models and warns at startup with the login command", async () => {
    const { lines, models } = await start({});
    expect(models).toEqual([]);
    const warnings = lines.filter((line) => line.level === WARN).map((line) => line.msg);
    expect(warnings).toEqual([expect.stringContaining("pi auth login <provider>")]);
  });

  it("says nothing when a provider has credentials", async () => {
    const { lines, models } = await start({ anthropic: { type: "api_key", key: "sk-test" } });
    expect(models.length).toBeGreaterThan(0);
    expect(lines.filter((line) => line.level === WARN)).toEqual([]);
  });
});
