/**
 * A live composition on the pi engine for acceptance tests: real pi hosts, the scripted model from
 * `@pi-canopy/host/testing/scripted-tree`, a paired token and one test project.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pino } from "pino";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { createServer, type CanopyServer } from "@/app/create-server";
import { composeFeatures } from "@/app/run-server";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import type { TestRepo } from "@/features/threads/testing";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";

const SCRIPTED_EXTENSION = fileURLToPath(
  import.meta.resolve("@pi-canopy/host/testing/scripted-extension"),
);

export type PiTreeServer = {
  readonly server: CanopyServer;
  readonly token: string;
  readonly repo: TestRepo;
  readonly projectId: string;
} & Omit<ReturnType<typeof composeFeatures>, "features">;

/** Boots the server under `dir`. Keep `dir` short: host socket paths must stay under 104 bytes. */
export async function bootPiTreeServer(dir: string): Promise<PiTreeServer> {
  const agentDir = join(dir, "agent");
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: "scripted",
    defaultModel: "s1",
  });
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const { features, ...composed } = composeFeatures({
    homeDir: join(dir, "home"),
    modelTitles: false,
    engineOptions: {
      agentDir,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: "1",
      },
      resolveRelease: () => ({
        source: "bundled",
        version: "1.10.0",
        reason: "no-install",
        note: "",
      }),
      cardHoldMs: { node: 300, terminal: 300 },
    },
  });
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 7420 }),
    features,
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [createScriptedProvider().provider],
  });
  const { token } = await pair(server);
  const made = await createTestProject({
    projects: composed.projects.service(),
    path: join(dir, "repo"),
  });
  return { server, token, repo: made.repo, projectId: made.project.id, ...composed };
}
