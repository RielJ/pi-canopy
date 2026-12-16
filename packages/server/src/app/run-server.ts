/**
 * The process entry's body, shared by `main.ts` (pi-ai's built-in providers, the real app) and
 * `main-faux.ts` (one offline faux provider, for the verify-pi-canopy skill). Everything except
 * the provider list is the same: paths, logging, the feature list, graceful shutdown, and the one
 * printed pairing link. {@link composeFeatures} builds the feature list; real-server tests boot it
 * through `createServer` with their own paths and provider.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/models";
import { DEFAULT_NEW_TREE_ENGINE, type NewTreeEngine } from "@pi-canopy/shared/engine/tree-engine";
import closeWithGrace from "close-with-grace";
import { pino } from "pino";
import { createPairLinkFeature } from "@/features/auth/pair-link/feature";
import { compactionModeFromEnv } from "@/features/context-economy/compaction/compaction-extension";
import { maskingEnabledFromEnv } from "@/features/context-economy/masking/masking-extension";
import { writePairQr } from "@/features/auth/pair-link/pair-link";
import { defaultModelsPaths } from "@/features/models/paths";
import type { BuildLimits } from "@/features/build/queue";
import { detectExtensions } from "@/features/extensions/detect";
import { createExtensionsFeature } from "@/features/extensions/feature";
import { detectedEnabledExtensions } from "@/features/feature-roots/launch/feature-launch";
import { createFeatureMergeFeature } from "@/features/feature-roots/merge/feature";
import { createTreeMetricsFeature } from "@/features/tree-metrics/feature";
import { createLivePreviewsFeature } from "@/features/previews/live-feature";
import type { FeatureMerge } from "@/features/feature-roots/merge/feature-merge";
import { createFilesFeature } from "@/features/files/feature";
import { createCatalogsFeature } from "@/features/installs/catalogs/feature";
import { createInstallsFeature } from "@/features/installs/feature";
import { createPackageInstaller } from "@/features/installs/package-installer";
import { settingsSwitches } from "@/features/installs/settings-switches";
import { readDriverCatalog } from "@/features/improve/driver/catalog";
import { createDriverExtension, createDriverProposeCheck } from "@/features/improve/driver/driver";
import { createDriverFeature } from "@/features/improve/driver/driver-feature";
import type { DriverWake } from "@/features/improve/driver/driver-wake";
import { createImproveFeature } from "@/features/improve/feature";
import { createNextFeature } from "@/features/next/feature";
import { createPlansFeature } from "@/features/plans/feature";
import { createTasksFeature, type TasksFeature } from "@/features/tasks/feature";
import { createModelTaskFieldsGenerator } from "@/features/tasks/task-fields";
import { createProjectsFeature, type ProjectsFeature } from "@/features/projects/feature";
import { touchRestartFile } from "@/features/restart/restart-file";
import {
  createRestartFeature,
  isSupervised,
  restartSignalHandler,
} from "@/features/restart/feature";
import { createRestartTrigger, type RestartTrigger } from "@/features/restart/restart-trigger";
import { runningThreadRefs } from "@/features/restart/running-threads";
import { createUpdateFeature } from "@/features/update/feature";
import { updateAvailability } from "@/features/update/update-service";
import type { ProjectService } from "@/features/projects/project-service";
import { createRunsFeature } from "@/features/runs/feature";
import { createTreeCloseFeature } from "@/features/tree-close/feature";
import { createSyncFeature } from "@/features/sync/feature";
import {
  createEngineFeature,
  type EngineFeature,
  type EngineFeatureOptions,
} from "@/features/engine/feature";
import { createTerminalFeature } from "@/features/terminal/feature";
import { type ArchiveFeature, createArchiveFeature } from "@/features/archive/feature";
import { createPiTreesFeature, type PiTreesFeature } from "@/features/pi-trees/feature";
import { createSkillsFeature } from "@/features/skills/feature";
import { createStatusFeature } from "@/features/status/feature";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import { createModelTitleGenerator } from "@/features/threads/title/model-title";
import { projectIdOf } from "@/features/threads/views/views";
import { defaultServerPaths, ensureServerDirs, loadNetworkConfig, readReleaseSha } from "./config";
import { createServer } from "./create-server";
import { acquireDataDirLock, DataDirLockedError } from "./data-dir-lock";
import { assertPortFree, PortUnavailableError, portUnavailable } from "./port-check";
import { requiring, type ServerFeature } from "./feature";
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
  // One server per data dir: taken before the harness opens, released after it closes. Exit 1
  // when another server holds it; the relaunch loop retries a few times with backoff, then stops.
  const release = await readReleaseSha();
  // Set once the graceful shutdown exists. Until then a server that lost the data dir just exits.
  let stopAfterLostLock = (): void => process.exit(1);
  const dataDirLock = await acquireDataDirLock({
    dataDir: paths.dataDir,
    port: network.port,
    release,
    onCompromised: ({ reacquired, heldByOther, error }) => {
      if (reacquired) {
        log.warn({ err: error }, "data dir lock was lost and taken again");
        return;
      }
      log.error({ err: error }, "data dir lock was lost and could not be taken again");
      if (!heldByOther) return;
      // Two servers on one harness.sqlite each run the same conversations: this one stops.
      log.error("another pi-canopy server took the data dir; shutting down");
      stopAfterLostLock();
    },
  }).catch((error: unknown) => {
    if (!(error instanceof DataDirLockedError)) throw error;
    log.error(error.message);
    process.exit(1);
  });
  // A taken port fails here in a second, before the harness and every feature start. Exit 1, retried
  // by the relaunch loop as above.
  const address = { bind: network.bind, port: network.port, configJson: paths.configJson };
  await assertPortFree(address).catch(async (error: unknown) => {
    if (!(error instanceof PortUnavailableError)) throw error;
    log.error(error.message);
    await dataDirLock.release();
    process.exit(1);
  });
  log.info({ release: release ?? "working tree" }, "pi-canopy release");
  // FR-29: POST /server/restart and SIGUSR2 (sent by `just release`) reuse the one graceful
  // shutdown below and exit 75, after the tool calls in flight finish. Under `tsx watch`
  // (`just server`) the touched restart file makes tsx rerun the server.
  const restart = createRestartTrigger({
    exit: (code) => {
      touchRestartFile();
      process.exit(code);
    },
    log,
  });
  process.on("SIGUSR2", restartSignalHandler({ trigger: restart, log }));
  const server = await createServer({
    paths,
    // pi-canopy's config.json lives under its own config dir, which PI_CANOPY_DATA_DIR does not move.
    modelsPaths: { ...defaultModelsPaths(), canopyConfigJson: paths.configJson },
    network,
    features: composeFeatures({ restart, release }).features,
    log,
    ...(providers === undefined ? {} : { providers }),
  });

  let lostLock = false;
  const grace = closeWithGrace({ delay: 10_000, logger: log }, async ({ signal, err }) => {
    restart.shuttingDown();
    // A port taken after the check above: its message says what to do, so no stack.
    if (err instanceof PortUnavailableError) log.error(err.message);
    else if (err !== undefined) log.error({ err }, "shutting down after an error");
    else if (restart.requested()) log.info("restarting");
    else log.info({ signal }, "shutting down");
    await server.close();
    await dataDirLock.release();
    restart.afterClose();
    // A failure for the relaunch loop: its retry is refused while the other server lives.
    if (lostLock) process.exit(1);
  });
  restart.attach(() => void grace.close());
  stopAfterLostLock = () => {
    lostLock = true;
    grace.close();
  };

  const { port } = await server.listen().catch((error: unknown) => {
    throw portUnavailable(error, address) ?? error;
  });
  log.info({ host: network.bind, port, dataDir: paths.dataDir }, "server listening");
  if (network.publicOrigin !== null) {
    // Pair links point at publicUrl, so a device pairs there. An https publicUrl also renames the
    // session cookie to `__Secure-…` (create-server.ts): a session set earlier on
    // http://<bind>:<port> is no longer read. Headless Chrome 151 on http://127.0.0.1 does keep the
    // Secure cookie (checked by hand: verify, get-session and /api/threads all 200 with an https
    // baseURL), but nothing mints a loopback link and not every browser treats loopback http as
    // secure, so the rule is one origin: publicUrl.
    log.info(
      { publicUrl: network.publicOrigin },
      `publicUrl is set: open the app at ${network.publicOrigin}, not http://${network.bind}:${port}`,
    );
  }
  const link = await server.mintPairingLink({ port });
  // The one place a pairing token is logged (spec §8). It is single use and expires.
  log.info({ pairUrl: link.url, expiresAt: link.expiresAt.toISOString() }, "pair a device");
  // The same link as a QR code for a phone camera: straight to the terminal, never into the log.
  await writePairQr({ url: link.url, out: process.stdout });
}

/**
 * The live server's features, in hook order. `homeDir` is where pi's skills and extensions are
 * detected (default `os.homedir()`; tests pass a temp directory).
 */
export function composeFeatures({
  homeDir = homedir(),
  restart = createRestartTrigger(),
  modelTitles = true,
  release = null,
  engineOptions,
  newTreeEngine,
}: {
  homeDir?: string;
  /**
   * The engine of a project with no setting; default `DEFAULT_NEW_TREE_ENGINE` (pi). Tests written
   * for Durable pass `durable` until slice 47 moves them to pi.
   */
  newTreeEngine?: NewTreeEngine;
  /** Tests: the pi hosts' agent dir, env and release, and the card hold. */
  engineOptions?: EngineFeatureOptions;
  /**
   * The running release's sha (`RELEASE`), or null in a working tree. The ⋯ menu's update is
   * offered only with one (and `PI_CANOPY_REPO`, production and a relaunching recipe).
   */
  release?: string | null;
  /**
   * Ask the thread's model for a title for new untitled roots and Improve drivers. Default: on.
   * Tests on a scripted provider turn it off so the title request does not take a queued reply.
   */
  modelTitles?: boolean;
  /** The restart `POST /server/restart` fires (FR-29); `runServer` passes the one tied to its shutdown. */
  restart?: RestartTrigger;
} = {}): {
  readonly features: ServerFeature[];
  /** For tests: the features they drive directly. */
  readonly threads: ThreadsFeature;
  readonly projects: ProjectsFeature;
  /** The tracker's tasks (tracker spec FR-T*). */
  readonly tasks: TasksFeature;
  readonly piTrees: PiTreesFeature;
  readonly engine: EngineFeature;
  readonly archive: ArchiveFeature;
  /** The feature-merge service, read per call (it exists once `routes` built it). */
  readonly featureMerge: Pick<FeatureMerge, "idle" | "integrationConflict">;
  /** The driver auto-wake (FR-I8), once `routes` built it. */
  readonly driverWake: () => DriverWake | undefined;
  /** The build slot limits the runs feature schedules with and `/status` shows (FR-Q1, FR-Q2). */
  readonly buildLimits: () => BuildLimits;
} {
  // `POST /roots` checks the project registry (FR-P3); the closure runs per request, after `routes`.
  // FR-I4: a driver's `propose_threads` plan is checked against its project's catalog.
  // F49: a thread's model falls back to its project's default model, then the global one.
  const threads = createThreadsFeature({
    projects: () => projects.service(),
    proposeCheck: () => driverCheck,
    defaultModels: { model: (projectId) => projects.settings.defaultModel(projectId) },
    // FR-R9: a root started on a task takes it. `tasks` is created below; read per request.
    tasks: () => tasks.service(),
    // Pi trees join `GET /roots`; `piTrees` is created below, read per request.
    piRoots: () => piTrees.rootSummaries,
    // New chats in a project set to pi start pi trees (option1-rewrite.md S41).
    piRootStarter: () => piTrees.rootStarter(),
    // Fork on a pi node adds a node with a copy of its conversation (option1-rewrite.md S34).
    piForks: () => piTrees.forks(),
    // New roots without a title and new Improve drivers get a model-written title.
    ...(modelTitles ? { titleGenerator: createModelTitleGenerator } : {}),
  });
  // Stop all (FR-P6) stops threads through runs, which is created below; the thunk runs per request.
  // FR-P6: an awake driver blocks Remove; the auto-wake is built in the driver feature's `routes`.
  const projects = createProjectsFeature({
    threads,
    work: () => runs,
    isDriverAwake: (threadId) => driver.wake()?.isDriverAwake(threadId) ?? false,
  });
  // Its `DELETE /threads/:id` middleware refuses a busy driver (FR-I13). Its `wakeFeature` runs
  // the auto-wake (FR-I8) and the send hook that resets the wave count (FR-I10).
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
    switches: (projectId) => projects.settings.skillSwitches(projectId),
  });
  // pi extensions (FR-E7): the Settings route, and the dispatcher the runs feature installs.
  const extensions = createExtensionsFeature({
    projects,
    threads,
    homeDir,
  });
  // The Improve driver (FR-I3, FR-I4): its prompt section and its plan check read one catalog.
  const catalog = (projectId: string) =>
    readDriverCatalog({
      projects: projects.service(),
      skillCatalog: (id) => skills.skillCatalog(id),
      detectExtensions: (projectPath) => detectExtensions({ homeDir, projectPath }),
      projectId,
    });
  // `launch_plan` (FR-I5) calls the plans feature's own service, so a driver plan gets its
  // feature root (FR-I6). It runs in a tool call, after `routes` built that service.
  const driverExtension = createDriverExtension({
    projection: () => threads.projection(),
    catalog,
    tools: { plans: () => threads.plans(), launch: (input) => plans.launch(input) },
    // `split_request` starts each new driver as the composer's Send does; built in `routes`.
    split: { start: () => improve.starter() },
    // A driver's pi trees: `piTrees` is created below, read per run.
    piHeads: () => piTrees.driverTrees(),
  });
  const driverCheck = createDriverProposeCheck({ projection: () => threads.projection(), catalog });
  // Feature roots (FR-M2): integration into the feature branch, merge and cleanup routes.
  const featureMerge = createFeatureMergeFeature({
    projection: () => threads.projection(),
    plans: () => threads.plans(),
    pi: () => piTrees.graftReady(),
  });
  // Build slots (FR-Q2): each project's limit (else the default), and a thread's project.
  const buildLimits = (): BuildLimits => projects.settings.buildLimits();
  const projectOf = (threadId: string): string | undefined => {
    const projection = threads.projection();
    const thread = projection.thread(threadId);
    return thread === undefined ? undefined : projectIdOf(projection, thread);
  };
  const runs = createRunsFeature({
    threads,
    // Each participant's `runEnded` runs on every run end, aborted and failed ones too (F15, F58).
    participants: { skills, features: [driverExtension] },
    piExtensions: extensions,
    // M3 kill switch: `PI_CANOPY_COMPACTION=llm` sends every compaction to the LLM summarizer.
    compaction: compactionModeFromEnv(),
    // `PI_CANOPY_MASKING=off` sends every request unmasked.
    masking: maskingEnabledFromEnv(),
    wrapRuntime: (source) => featureMerge.service().wrapRuntime(source),
    // FR-M2 "Let agent resolve": the open integration conflict and the "I resolved it" check.
    integration: () => featureMerge.service(),
    projects,
    driverWaveCap: async (projectId) =>
      (await projects.service().settings(projectId))?.driverWaveCap,
    // A driver names and messages its pi trees' HEADs as it does its thread trees' (slice 39f).
    piHeads: () => piTrees.driverTrees(),
    // The composer's messages and Stop for a pi node (S41c).
    piNodes: () => piTrees.nodeSends(),
    // "Always allow" on a `run` approval card: the project's saved commands.
    savedRunCommands: async (rootId) => {
      const project = projects.service().forRoot(rootId);
      if (project === undefined) return [];
      return (await projects.service().projectSettings(project.id))?.runCommands ?? [];
    },
    saveRunCommand: async (threadId, argv) => {
      const projectId = projectOf(threadId);
      if (projectId === undefined) {
        return { kind: "refused", message: "This thread belongs to no project" };
      }
      const saved = await projects.service().addRunCommand(projectId, argv);
      return saved.kind === "ok" ? { kind: "saved" } : { kind: "refused", message: saved.message };
    },
    buildLimits,
    projectOf,
    // Pi nodes' approval cards share the thread page's approval route (slice 33).
    piApprovals: () => {
      const cards = piTrees.cardsReady();
      return cards === undefined
        ? undefined
        : {
            owns: (threadId) => piTrees.rows().node(threadId) !== undefined,
            decide: (input) => cards.decide(input),
          };
    },
    // U7: a spawn the user asked for launches when the spawner's turn ends.
    runEnded: (threadId) => plans.runEnded(threadId),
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
  // The pi engine (option1-rewrite.md): canopy.sqlite and the pi host processes. Terminal tabs
  // run plain pi sessions on it, outside any tree.
  const engine = createEngineFeature(engineOptions);
  const terminal = createTerminalFeature({ engine, projects });
  // S45: once pi runs new trees, the Durable trees are archived read-only at start.
  const archive = createArchiveFeature({
    store: () => engine.store(),
    threads,
    exportOnStart: (newTreeEngine ?? DEFAULT_NEW_TREE_ENGINE) === "pi",
    shortName: shortNameOf,
  });
  // Pi-engine trees (R4): rows, engine switch, node runtime and outbox. A project switched to pi
  // launches its feature roots there.
  const piTrees = createPiTreesFeature({
    engine,
    threads,
    newTreeEngine,
    taskTools: () => tasks.tools(),
    // A pi HEAD's report or message to its driver thread.
    driverMail: (mail) =>
      runs.piHeadMail({
        driverId: mail.driverId,
        from: { id: mail.fromId, title: mail.fromTitle },
        text: mail.text,
        requestId: mail.requestId,
      }),
  });
  const plans = createPlansFeature({
    threads,
    projects,
    enabledExtensions,
    piRoots: () => piTrees.rootLauncher(),
  });
  // Tracker tasks (FR-T1–T8): per project; a taken task names its thread.
  // FR-R10: tasks filed from text get model-written fields on the project's default model.
  const tasks = createTasksFeature({
    threads,
    projects,
    defaultModel: (projectId) => projects.settings.defaultModel(projectId),
    piNodeExists: (nodeId) => {
      const node = piTrees.rows().node(nodeId);
      return node !== undefined && node.status !== "closed";
    },
    ...(modelTitles ? { fieldsGenerator: createModelTaskFieldsGenerator } : {}),
  });
  const improve = createImproveFeature({
    threads,
    runs,
    projects,
    enabledExtensions,
    tasks: () => tasks.service(),
  });
  const features = [
    // First: its `routes` resolves after the first project settings load, so every later feature,
    // a resumed run and the first request read the saved settings (F49, FR-Q1, FR-Q2).
    projects,
    modelsFeature,
    driver,
    // Its write guard refuses changes to an archived Durable tree before any thread route.
    archive,
    // The driver's delete middleware runs before this feature's delete route. Its run settings
    // read the project's default model.
    requiring(threads, [driver.name, projects.name]),
    driver.wakeFeature,
    // F28 at startup; needs the threads projection.
    projects.legacyRoots,
    skills,
    extensions,
    plans,
    tasks,
    featureMerge,
    // Tree workflow M1: read-only per-tree metrics from Storage. A thread's stats show what its
    // agent may run, which the runs feature knows (read per request, after `routes`).
    createTreeMetricsFeature({
      threads,
      skills,
      accessOf: (id) => runs.threadAccess(id),
      piUsage: (id) => piTrees.nodeUsage(id),
    }),
    // The driver wake's and the plans feature's send hooks wrap this feature's send route;
    // `wrapRuntime` and `integration` read the feature-merge service. Its build scheduler reads
    // the project build limits.
    requiring(runs, [driver.wakeFeature.name, plans.name, featureMerge.name, projects.name]),
    requiring(
      createStatusFeature({
        runs,
        limits: buildLimits,
        projectOf,
        settings: projects.settings,
      }),
      [projects.name],
    ),
    // Close reads run state through the runtime source the runs feature installs.
    requiring(createTreeCloseFeature({ threads, pi: () => piTrees.closeReady() }), [runs.name]),
    // Previews (`.pi/plans/preview-spec.md`): a project's dev command for a thread, behind a
    // session-checking proxy. Where it runs comes from the runs feature, read per start.
    requiring(
      createLivePreviewsFeature({
        entriesOf: async (threadId) => {
          if (threads.projection().thread(threadId) === undefined) return undefined;
          const projectId = projectOf(threadId);
          if (projectId === undefined) return { entries: [], available: false };
          const settings = await projects.service().projectSettings(projectId);
          return { entries: settings?.previews ?? [], available: true };
        },
        targetOf: (threadId) => runs.previewTarget(threadId),
      }),
      [runs.name, projects.name],
    ),
    next,
    engine,
    // S45: archives the Durable trees in the background; reads threads and canopy.sqlite.
    archive.exporter,
    terminal,
    piTrees,
    createSyncFeature({
      threads,
      next,
      projects,
      tasks,
      terminal,
      piTrees,
      background: engine,
      shortName: shortNameOf,
    }),
    createFilesFeature({ threads }),
    // FR-I2: each new driver takes a feature task.
    improve,
    // Pair a device: a signed-in client mints a pairing link for its QR code.
    createPairLinkFeature(),
    // Install spec FR-1, FR-2: skills.sh and npm search.
    createCatalogsFeature(),
    // Install spec FR-7–FR-31: preview, install, update and uninstall. The projects service and
    // the skills store are read per request, after `routes`.
    createInstallsFeature({
      homeDir,
      projectPath: (projectId) => {
        const project = projects.service().get(projectId);
        return project === undefined || project.removedAt !== undefined ? undefined : project.path;
      },
      packageInstaller: createPackageInstaller({ homeDir }),
      switches: settingsSwitches(() => projects.service()),
      forgetLastSeen: ({ target, name }) =>
        skills.forgetLastSeen(
          target.scope === "project"
            ? { scope: "project", projectId: target.projectId, name }
            : { scope: "global", name },
        ),
    }),
    // FR-29: the restart lists running threads; `runs.activity()` is read per request, after `routes`.
    createRestartFeature({
      runningThreads: () =>
        runningThreadRefs({
          activeRuns: runs.activity().active,
          thread: (id) => threads.projection().thread(id),
        }),
      trigger: restart,
    }),
    // The ⋯ menu's update: `release.sh` sends SIGUSR2 after the swap; `onBuilt` is the fallback.
    createUpdateFeature({
      availability: updateAvailability({
        env: process.env,
        supervised: isSupervised(),
        running: release,
      }),
      onBuilt: () => void restart.request(),
    }),
  ];
  return {
    features,
    threads,
    projects,
    tasks,
    piTrees,
    engine,
    archive,
    featureMerge: {
      idle: () => featureMerge.service().idle(),
      integrationConflict: (nodeId) => featureMerge.service().integrationConflict(nodeId),
    },
    driverWake: driver.wake,
    buildLimits,
  };
}
