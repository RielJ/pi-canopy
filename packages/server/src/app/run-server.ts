/**
 * The process entry's body, shared by `main.ts` (pi-ai's built-in providers, the real app) and
 * `main-faux.ts` (one offline faux provider, for the verify-pi-canopy skill). Everything except
 * the provider list is the same: paths, logging, the feature list, graceful shutdown, and the one
 * printed pairing link.
 */
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/models";
import closeWithGrace from "close-with-grace";
import { pino } from "pino";
import { defaultModelsPaths } from "@/features/models/paths";
import { createExtensionsFeature } from "@/features/extensions/feature";
import { createFilesFeature } from "@/features/files/feature";
import { createImproveFeature } from "@/features/improve/feature";
import { createNextFeature } from "@/features/next/feature";
import { createPlansFeature } from "@/features/plans/feature";
import { createProjectsFeature } from "@/features/projects/feature";
import { createRunsFeature } from "@/features/runs/feature";
import { createSyncFeature } from "@/features/sync/feature";
import { createSkillsFeature } from "@/features/skills/feature";
import { createStatusFeature } from "@/features/status/feature";
import { projectIdOf } from "@/features/threads/views/views";
import { createBuildLimitsCache } from "./build-limits";
import { createThreadsFeature } from "@/features/threads/feature";
import { defaultServerPaths, ensureServerDirs, loadNetworkConfig } from "./config";
import { createServer } from "./create-server";
import { modelsFeature, shortNameOf } from "./models-feature";

/** Authorization and cookie headers never reach the log, wherever they are nested. */
const REDACT = [
  "headers.authorization",
  "headers.cookie",
  'headers["set-cookie"]',
  "*.headers.authorization",
  "*.headers.cookie",
  '*.headers["set-cookie"]',
];

export async function runServer({
  providers,
  banner,
}: {
  /** pi-ai providers to register. Default: every pi-ai built-in provider. */
  providers?: () => readonly Provider[];
  /** Logged once at startup, before the server listens. */
  banner?: string;
} = {}): Promise<void> {
  const paths = defaultServerPaths();
  await ensureServerDirs(paths);
  const log = pino(
    { name: "pi-canopy", redact: REDACT },
    pino.multistream([
      { stream: process.stdout },
      { stream: pino.destination({ dest: join(paths.logsDir, "server.log"), mkdir: true }) },
    ]),
  );
  if (banner !== undefined) log.warn(banner);

  const network = await loadNetworkConfig({ paths });
  // `POST /roots` checks the project registry (FR-P3); the closure runs per request, after `routes`.
  const threads = createThreadsFeature({ projects: () => projects.service() });
  // Stop all (FR-P6) stops threads through runs, which is created below; the thunk runs per request.
  const projects = createProjectsFeature({ threads, work: () => runs });
  const next = createNextFeature({ threads });
  // The projects service is created in `routes`; these callbacks run per request, after start.
  const skills = createSkillsFeature({
    projectFor: (rootId) => projects.service().forRoot(rootId),
    projectById: (projectId) => projects.service().get(projectId),
    switches: async (projectId) => {
      const service = projects.service();
      const global = await service.globalSettings();
      const project =
        projectId === undefined ? undefined : await service.projectSettings(projectId);
      return { skills: { ...global.skills, ...project?.skills } };
    },
  });
  // pi extensions (FR-E7): the Settings route, and the dispatcher the runs feature installs.
  const extensions = createExtensionsFeature({ projects: () => projects.service(), threads });
  // Build slots (FR-Q1, FR-Q2): the global cap and project limits, and a thread's project.
  const buildLimits = createBuildLimitsCache(() => projects.service());
  const projectOf = (threadId: string): string | undefined => {
    const projection = threads.projection();
    const thread = projection.thread(threadId);
    return thread === undefined ? undefined : projectIdOf(projection, thread);
  };
  const runs = createRunsFeature({
    threads,
    skillsExtension: skills.extension,
    piExtensions: extensions,
    projects: () => projects.service(),
    buildLimits: buildLimits.limits,
    projectOf,
  });
  const server = await createServer({
    paths,
    // pi-canopy's config.json lives under its own config dir, which PI_CANOPY_DATA_DIR does not move.
    modelsPaths: { ...defaultModelsPaths(), canopyConfigJson: paths.configJson },
    network,
    features: [
      modelsFeature,
      threads,
      projects,
      skills,
      extensions,
      createPlansFeature({ threads }),
      runs,
      createStatusFeature({ runs, limits: buildLimits.limits, projectOf }),
      next,
      createSyncFeature({ threads, next, projects, shortName: shortNameOf }),
      createFilesFeature({ threads }),
      createImproveFeature({ threads, runs }),
    ],
    log,
    ...(providers === undefined ? {} : { providers }),
  });

  closeWithGrace({ delay: 10_000, logger: log }, async ({ signal, err }) => {
    if (err !== undefined) log.error({ err }, "shutting down after an error");
    else log.info({ signal }, "shutting down");
    await server.close();
  });

  const { port } = await server.listen();
  log.info({ host: network.bind, port, dataDir: paths.dataDir }, "server listening");
  const link = await server.mintPairingLink({ port });
  // The one place a pairing token is printed (spec §8). It is single use and expires.
  log.info({ pairUrl: link.url, expiresAt: link.expiresAt.toISOString() }, "pair a device");
}
