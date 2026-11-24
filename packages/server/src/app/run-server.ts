/**
 * The process entry's body, shared by `main.ts` (pi-ai's built-in providers, the real app) and
 * `main-faux.ts` (one offline faux provider, for the verify-pi-canopy skill). Everything except
 * the provider list is the same: paths, logging, the feature list, graceful shutdown, and the one
 * printed pairing link. {@link composeFeatures} builds the feature list; real-server tests boot it
 * through `createServer` with their own paths and provider.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { Provider } from "@earendil-works/pi-ai/models";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import closeWithGrace from "close-with-grace";
import { pino } from "pino";
import { defaultModelsPaths } from "@/features/models/paths";
import { detectExtensions } from "@/features/extensions/detect";
import { createExtensionsFeature } from "@/features/extensions/feature";
import { detectedEnabledExtensions } from "@/features/feature-roots/launch/feature-launch";
import {
  createFeatureMergeFeature,
  harnessThreadWriter,
} from "@/features/feature-roots/merge/feature";
import {
  createFeatureMerge,
  type FeatureMerge,
  type FeatureMergeProjection,
} from "@/features/feature-roots/merge/feature-merge";
import { createFilesFeature } from "@/features/files/feature";
import { driverCatalog, type DriverCatalog } from "@/features/improve/driver/catalog";
import { createDriverExtension, createDriverProposeCheck } from "@/features/improve/driver/driver";
import { createDriverFeature } from "@/features/improve/driver/driver-feature";
import type { DriverWake } from "@/features/improve/driver/driver-wake";
import { createImproveFeature } from "@/features/improve/feature";
import { createNextFeature } from "@/features/next/feature";
import { createPlansFeature } from "@/features/plans/feature";
import { createProjectsFeature, type ProjectsFeature } from "@/features/projects/feature";
import type { ProjectService } from "@/features/projects/project-service";
import { createRunsFeature } from "@/features/runs/feature";
import { createSyncFeature } from "@/features/sync/feature";
import { createSkillsFeature, type SkillsFeature } from "@/features/skills/feature";
import { createStatusFeature } from "@/features/status/feature";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import { projectIdOf } from "@/features/threads/views/views";
import { createBuildLimitsCache } from "./build-limits";
import { createDefaultModelsCache } from "./default-models";
import { defaultServerPaths, ensureServerDirs, loadNetworkConfig } from "./config";
import { createServer } from "./create-server";
import type { ServerFeature } from "./feature";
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
  const server = await createServer({
    paths,
    // pi-canopy's config.json lives under its own config dir, which PI_CANOPY_DATA_DIR does not move.
    modelsPaths: { ...defaultModelsPaths(), canopyConfigJson: paths.configJson },
    network,
    features: composeFeatures().features,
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

/**
 * The live server's features, in hook order. `homeDir` is where pi's skills and extensions are
 * detected (default `os.homedir()`; tests pass a temp directory).
 */
export function composeFeatures({ homeDir = homedir() }: { homeDir?: string } = {}): {
  readonly features: ServerFeature[];
  /** For tests: the features they drive directly. */
  readonly threads: ThreadsFeature;
  readonly projects: ProjectsFeature;
  readonly featureMerge: Pick<FeatureMerge, "idle" | "integrationConflict">;
  /** The driver auto-wake (FR-I8), once `routes` built it. */
  readonly driverWake: () => DriverWake | undefined;
} {
  // `POST /roots` checks the project registry (FR-P3); the closure runs per request, after `routes`.
  // FR-I4: a driver's `propose_threads` plan is checked against its project's catalog.
  // F49: a thread's model falls back to its project's default model, then the global one.
  const threads = createThreadsFeature({
    projects: () => projects.service(),
    proposeCheck: () => driverCheck,
    defaultModels: createDefaultModelsCache(() => projects.service()),
  });
  // Stop all (FR-P6) stops threads through runs, which is created below; the thunk runs per request.
  // FR-P6: an awake driver blocks Remove; the auto-wake is built in the driver feature's `routes`.
  const projects = createProjectsFeature({
    threads,
    work: () => runs,
    isDriverAwake: (threadId) => driver.wake()?.isDriverAwake(threadId) ?? false,
  });
  // Before `threads`: its `DELETE /threads/:id` middleware refuses a busy driver (FR-I13). Its
  // `wakeFeature` runs the auto-wake (FR-I8) and the send hook that resets the wave count (FR-I10).
  const driver = createDriverFeature({
    threads,
    waveCap: async (projectId) => (await projects.service().settings(projectId))?.driverWaveCap,
  });
  const next = createNextFeature({ threads });
  // The projects service is created in `routes`; these callbacks run per request, after start.
  const skills = createSkillsFeature({
    homeDir,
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
  const extensions = createExtensionsFeature({
    projects: () => projects.service(),
    threads,
    homeDir,
  });
  // The Improve driver (FR-I3, FR-I4): its prompt section and its plan check read one catalog.
  const catalog = (projectId: string) =>
    driverCatalogOf({ projects: projects.service(), skills, homeDir, projectId });
  // `launch_plan` (FR-I5) calls the plans feature's own service, so a driver plan gets its
  // feature root (FR-I6). It runs in a tool call, after `routes` built that service.
  const driverExtension = createDriverExtension({
    projection: () => threads.projection(),
    catalog,
    tools: { plans: () => threads.plans(), launch: (input) => plans.launch(input) },
  });
  const driverCheck = createDriverProposeCheck({ projection: () => threads.projection(), catalog });
  // Feature roots (FR-M2): integration into the feature branch, merge and cleanup routes.
  const featureMerge = createFeatureMergeHost({ threads });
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
    // F15: drop a thread's skill snapshot on every run end, aborted and failed ones too.
    skillsRunEnded: skills.runEnded,
    skillsAtSend: skills.skillsAtSend,
    piExtensions: extensions,
    featureExtensions: [driverExtension],
    // Listed after the feature-merge host, whose `routes` builds the service this wraps.
    wrapRuntime: (source) => featureMerge.wrapRuntime(source),
    // FR-M2 "Let agent resolve": the open integration conflict and the "I resolved it" check.
    integration: () => featureMerge.service,
    projects: () => projects.service(),
    buildLimits: buildLimits.limits,
    projectOf,
  });
  // `detectedEnabledExtensions` reads the projects service per call; it exists after `routes`.
  const lazyProjects: Pick<ProjectService, "get" | "settings"> = {
    get: (id) => projects.service().get(id),
    settings: (id) => projects.service().settings(id),
  };
  // One reader of a project's enabled extensions: plan launches and new drivers (F4) fix theirs.
  const enabledExtensions = detectedEnabledExtensions({
    projects: lazyProjects,
    detect: (projectPath) => detectExtensions({ homeDir, projectPath }),
  });
  const plans = createPlansFeature({
    threads,
    projects: () => projects.service(),
    enabledExtensions,
  });
  const features = [
    modelsFeature,
    driver,
    threads,
    // After `threads` (the projection), before `runs` (the send route its hook wraps).
    driver.wakeFeature,
    projects,
    skills,
    extensions,
    plans,
    featureMerge.feature,
    runs,
    createStatusFeature({
      runs,
      limits: buildLimits.limits,
      projectOf,
      projects: () => projects.service(),
    }),
    next,
    createSyncFeature({ threads, next, projects, shortName: shortNameOf }),
    createFilesFeature({ threads }),
    createImproveFeature({
      threads,
      runs,
      projects: () => projects.service(),
      enabledExtensions,
    }),
  ];
  return {
    features,
    threads,
    projects,
    featureMerge: featureMerge.service,
    driverWake: driver.wake,
  };
}

/** A project's enabled skills and extensions for the driver; an unknown project has none. */
async function driverCatalogOf({
  projects,
  skills,
  homeDir,
  projectId,
}: {
  projects: Pick<ProjectService, "get" | "settings">;
  skills: Pick<SkillsFeature, "skillCatalog">;
  homeDir: string;
  projectId: string;
}): Promise<DriverCatalog> {
  const project = projects.get(projectId);
  const settings = await projects.settings(projectId);
  if (project === undefined || settings === undefined) return { skills: [], extensions: [] };
  const [catalog, detected] = await Promise.all([
    skills.skillCatalog(projectId),
    detectExtensions({ homeDir, projectPath: project.path }),
  ]);
  return driverCatalog({ skills: catalog.skills, extensions: detected, settings });
}

/**
 * The feature-merge service needs the Harness, the projection and the data dir, which exist from
 * `routes` on. This host builds it there, starts it, and stops it on close; the extension and
 * routes reach it through a delegate. List it before `runs`, whose `routes` wraps the runtime.
 */
function createFeatureMergeHost({ threads }: { threads: Pick<ThreadsFeature, "projection"> }): {
  readonly feature: ServerFeature;
  readonly wrapRuntime: FeatureMerge["wrapRuntime"];
  readonly service: FeatureMerge;
} {
  let service: FeatureMerge | undefined;
  const live = (): FeatureMerge => {
    if (service === undefined) throw new Error("feature merge is not built yet");
    return service;
  };
  const delegate: FeatureMerge = {
    start: () => live().start(),
    stop: () => live().stop(),
    idle: () => live().idle(),
    wrapRuntime: (source) => live().wrapRuntime(source),
    integrationConflict: (nodeId) => live().integrationConflict(nodeId),
    resolveIntegration: (nodeId) => live().resolveIntegration(nodeId),
    mergeFeature: (rootId) => live().mergeFeature(rootId),
    cleanupFeature: (rootId, options) => live().cleanupFeature(rootId, options),
  };
  const inner = createFeatureMergeFeature({ service: delegate });
  const feature: ServerFeature = {
    name: inner.name,
    ...(inner.harness === undefined ? {} : { harness: inner.harness }),
    routes(ctx) {
      const projection = threads.projection();
      const built = createFeatureMerge({
        projection,
        dataDir: ctx.paths.dataDir,
        updateThread: harnessThreadWriter(ctx.harness, projection),
        notice: (threadId, data) =>
          appendNotice({ harness: ctx.harness, projection, threadId, data }),
        log: ctx.log,
      });
      service = built;
      built.start().catch((err: unknown) => ctx.log.error({ err }, "feature merge did not start"));
      inner.routes?.(ctx);
    },
    close() {
      service?.stop();
    },
  };
  return { feature, wrapRuntime: delegate.wrapRuntime, service: delegate };
}

/** Appends a `canopy.notice` to a thread's transcript (display only, no model message). */
async function appendNotice({
  harness,
  projection,
  threadId,
  data,
}: {
  harness: Pick<Harness, "commit" | "conversation">;
  projection: Pick<FeatureMergeProjection, "thread">;
  threadId: string;
  data: CanopyNoticeData;
}): Promise<void> {
  const thread = projection.thread(threadId);
  if (thread === undefined) return;
  const conversation = await harness.conversation(thread.conversationId, BACKGROUND_CONTEXT);
  if (conversation === undefined) return;
  await harness.commit(async (tx) => {
    await conversation.submit(tx, { type: "write", entry: { kind: CANOPY_NOTICE_KIND, data } });
  }, BACKGROUND_CONTEXT);
}
