/**
 * The process entry's body: paths, logging, the data-dir lock, the free-port check, the server,
 * graceful shutdown, and the one printed pairing link. Features are added to {@link composeFeatures}
 * as they are ported; C1 has the pairing-link route and the sync socket (no topics until CP6).
 */
import type { ProjectId } from "@pi-canopy/shared/keys";
import { shellIdInPath } from "@pi-canopy/shared/shells/shell-socket";
import { join } from "node:path";
import { type Logger, pino } from "pino";
import { createPairLinkFeature } from "@/features/auth/pair-link/feature";
import { createShellAccessFeature } from "@/features/auth/shell-access/feature";
import { writePairQr } from "@/features/auth/pair-link/pair-link";
import { createCatalogsFeature } from "@/features/harness/pi/installs/catalogs/feature";
import { detectExtensions } from "@/features/harness/pi/installs/detect/detect-extensions";
import { detectProjectSkills } from "@/features/harness/pi/installs/detect/detect-skills";
import { checkFit, fitView } from "@/features/harness/pi/installs/fit/check-fit";
import { createInstallsFeature } from "@/features/harness/pi/installs/feature";
import { createPackageInstaller } from "@/features/harness/pi/installs/packages/package-installer";
import { settingsSwitches } from "@/features/harness/pi/installs/switches/settings-switches";
import { storeSwitches } from "@/features/harness/pi/installs/switches/store-switches";
import { PiHarness } from "@/features/harness/pi/pi-harness";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createHarnessSettingsFeature } from "@/features/harness/settings/feature";
import { createPreviewsFeature } from "@/features/previews/feature";
import { createProjectSetupFeature } from "@/features/project-setup/feature";
import { createAllowedReads } from "@/features/projects/allowed-reads";
import { createProjectsFeature } from "@/features/projects/feature";
import { liveThreads } from "@/features/projects/live-work";
import {
  createProjectSetupReader,
  createTreeProjectResolver,
} from "@/features/projects/tree-project";
import {
  createRestartFeature,
  isSupervised,
  restartSignalHandler,
} from "@/features/restart/feature";
import { gracefulShutdown } from "@/features/restart/graceful-shutdown";
import { createRestartTrigger, type RestartTrigger } from "@/features/restart/restart-trigger";
import { createSettingsFeature } from "@/features/settings/feature";
import { applySwitches, enabledSkills } from "@/features/skills/catalog";
import { createShellsFeature } from "@/features/shells/feature";
import { createTmux, tmuxSocketFor } from "@/features/shells/tmux";
import { createSkillsFeature } from "@/features/skills/feature";
import { createStatusFeature } from "@/features/status/feature";
import { createSyncFeature } from "@/features/sync/feature";
import { createTasksFeature, type TasksFeature } from "@/features/tasks/feature";
import { createTopicRegistry } from "@/features/sync/topics";
import { createMachineQueue } from "@/features/harness/pi/hosts/machine-queue";
import { createReleaseTab } from "@/features/harness/pi/hosts/release-tab";
import { createTreesFeature, type TreesFeature } from "@/features/trees/feature";
import { CANOPY_TOOL_NAMES } from "@/features/trees/tools/tool-list";
import { createUpdateFeature } from "@/features/update/feature";
import { updateAvailability } from "@/features/update/update-service";
import {
  defaultServerPaths,
  ensureServerDirs,
  loadNetworkConfig,
  readReleaseSha,
  type ServerPaths,
} from "./config";
import { createServer } from "./create-server";
import { acquireDataDirLock, DataDirLockedError } from "./data-dir-lock";
import type { ServerFeature } from "./feature";
import { assertPortFree, PortUnavailableError, portUnavailable } from "./port-check";

/** Authorization and cookie headers never reach the log, wherever they are nested. */
const REDACT = [
  "headers.authorization",
  "headers.cookie",
  'headers["set-cookie"]',
  "*.headers.authorization",
  "*.headers.cookie",
  '*.headers["set-cookie"]',
];

/** The live server's features, in hook order. */
export function composeFeatures({
  release,
  paths,
  log,
  restart,
}: {
  /** The sha in `<release>/RELEASE`, or null in a working tree. */
  release: string | null;
  paths: ServerPaths;
  log: Logger;
  /** The restart a request, SIGUSR2 or a built update fires; `runServer` ties it to its shutdown. */
  restart: RestartTrigger;
}): readonly ServerFeature[] {
  const settings = createSettingsFeature({
    defaultHarness: "pi",
    // A raised build limit starts the agents that wait for it.
    onSaved: () => trees.parts().nodes.scheduler.kickAll(),
  });
  const pi = new PiHarness({
    dataDir: join(paths.dataDir, "pi"),
    logsDir: paths.logsDir,
    protectedPaths: [paths.configDir, paths.dataDir],
    log: log.child({ harness: "pi" }),
    smallModel: () => settings.settings().harnessSettings("pi").smallModel,
    denyLists: () => settings.settings().harnessSettings("pi").denyLists,
    switches: (cwd) => settings.settings().switchesAt(cwd),
  });
  // The hosts outlive the server: a turn, and a command it runs, goes on until the next one attaches.
  const registry = createHarnessRegistry([{ harness: pi, shutdown: async () => pi.detach() }]);
  // One topic registry: the sync socket routes subscribes to it, the trees feature fills it.
  const topics = createTopicRegistry();
  /** A removed project counts as unknown (404). */
  const projectPath = (projectId: ProjectId): string | undefined => {
    const project = settings.settings().getProject(projectId);
    return project === undefined || project.removedAt !== undefined ? undefined : project.path;
  };
  const projectSetup = createProjectSetupFeature({ settings, registry });
  const trees: TreesFeature = createTreesFeature({
    registry,
    harness: "pi",
    // The trees own the `thread` topic; a setup agent's id on it goes to project setup.
    topics: projectSetup.threadTopics(topics),
    resolveProject: createTreeProjectResolver({ settings: () => settings.settings() }),
    projectSetup: createProjectSetupReader({ settings: () => settings.settings() }),
    takeSlot: createMachineQueue(),
    allowedReads: createAllowedReads({ settings: () => settings.settings() }),
    tasks: () => tasks.service(),
    releaseTab: createReleaseTab({ hosts: () => pi.hosts() }),
    shells: {
      isOpenIn: (path) => shells.isOpenIn(path),
      closeFolder: (path) => shells.closeFolder(path),
    },
    skillsAt: async (projectPath) =>
      enabledSkills(
        applySwitches(
          await detectProjectSkills({ projectPath }),
          settings.settings().switchesAt(projectPath),
        ),
      ),
  });
  const tasks: TasksFeature = createTasksFeature({
    settings,
    trees,
    registry,
    harness: "pi",
    topics,
  });
  const denyLists = () => ({ session: pi.denyList("own"), agents: pi.denyList("shared") });
  const skills = createSkillsFeature({
    settings,
    // The adapter is imported here only: features get detection injected.
    detection: {
      skills: ({ homeDir, projectPath }) => detectProjectSkills({ homeDir, projectPath }),
      extensions: async (input) =>
        pi.withExtensionSupport(await detectExtensions({ ...input, deny: denyLists() })),
      fit: async (input) => {
        const deny = denyLists();
        const [extensions, { skills: found }] = await Promise.all([
          detectExtensions({ ...input, deny }),
          detectProjectSkills(input),
        ]);
        return fitView(
          await checkFit({
            ...input,
            extensions,
            skills: found,
            canopyTools: CANOPY_TOOL_NAMES,
            deny: deny.session,
          }),
        );
      },
    },
  });
  const shells = createShellsFeature({
    projectPath,
    records: () => trees.parts().records,
    tmux: createTmux({
      socket: tmuxSocketFor({
        dataDir: paths.dataDir,
        defaultDataDir: defaultServerPaths({ env: {} }).dataDir,
      }),
    }),
  });
  return [
    createPairLinkFeature(),
    createShellAccessFeature({ onChanged: () => shells.recheckAccess() }),
    createSyncFeature({
      registry: topics,
      isTaken: (path) => shellIdInPath(path) !== undefined,
    }),
    shells,
    // Before the features that read settings.
    settings,
    // Before the trees: a node that settles at boot moves its task.
    tasks,
    trees,
    createPreviewsFeature({
      records: () => trees.parts().records,
      commands: (projectId) => settings.settings().projectSettings(projectId)?.previews ?? [],
    }),
    createProjectsFeature({
      settings,
      trees,
      registry,
      topics,
      onRemoved: (projectId) => {
        projectSetup.closeAgent(projectId);
        shells.closeProject(projectId);
      },
      onMoved: (projectId) => projectSetup.projectMoved(projectId),
    }),
    projectSetup,
    createHarnessSettingsFeature({ settings, registry }),
    createCatalogsFeature(),
    skills,
    createInstallsFeature({
      switches: settingsSwitches(() => storeSwitches(settings.settings())),
      projectPath,
      forgetLastSeen: ({ target, name }) =>
        skills.forgetLastSeen(
          target.scope === "project"
            ? { scope: "project", projectId: target.projectId, name }
            : { scope: "global", name },
        ),
      packageInstaller: createPackageInstaller(),
    }),
    createRestartFeature({
      // Every live thread: what goes on without the server during a restart.
      runningThreads: () => liveThreads({ records: trees.parts().records, registry }),
      trigger: restart,
    }),
    createStatusFeature({ settings, trees, registry }),
    // `release.sh` sends SIGUSR2 after the swap; `onBuilt` is the fallback.
    createUpdateFeature({
      availability: updateAvailability({
        env: process.env,
        supervised: isSupervised(),
        running: release,
      }),
      onBuilt: () => void restart.request(),
    }),
  ];
}

export async function runServer(): Promise<void> {
  const paths = defaultServerPaths();
  await ensureServerDirs(paths);
  const log = pino(
    { name: "pi-canopy-core", redact: REDACT },
    pino.multistream([
      { stream: process.stdout },
      { stream: pino.destination({ dest: join(paths.logsDir, "core.log"), mkdir: true }) },
    ]),
  );

  const network = await loadNetworkConfig({ paths });
  const release = await readReleaseSha();
  // Set once the graceful shutdown exists. Until then a server that lost the data dir just exits.
  let stopAfterLostLock = (): void => process.exit(1);
  // One server per data dir: exit 1 when another server holds it.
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
      log.error("another pi-canopy server took the data dir; shutting down");
      stopAfterLostLock();
    },
  }).catch((error: unknown) => {
    if (!(error instanceof DataDirLockedError)) throw error;
    log.error(error.message);
    process.exit(1);
  });
  const address = { bind: network.bind, port: network.port, configJson: paths.configJson };
  await assertPortFree(address).catch(async (error: unknown) => {
    if (!(error instanceof PortUnavailableError)) throw error;
    log.error(error.message);
    await dataDirLock.release();
    process.exit(1);
  });
  log.info({ release: release ?? "working tree" }, "pi-canopy release");

  // FR-29: POST /server/restart and SIGUSR2 (sent by `just release`) reuse the one graceful
  // shutdown below and exit 75. scripts/relaunch.sh starts the server again on that code.
  const restart = createRestartTrigger({
    exit: (code) => process.exit(code),
  });
  process.on("SIGUSR2", restartSignalHandler({ trigger: restart, log }));
  const server = await createServer({
    paths,
    network,
    features: composeFeatures({ release, paths, log, restart }),
    log,
  });

  let lostLock = false;
  const grace = gracefulShutdown({ log }, async ({ signal, err }) => {
    restart.shuttingDown();
    if (err instanceof PortUnavailableError) log.error(err.message);
    else if (err !== undefined) log.error({ err }, "shutting down after an error");
    else if (restart.requested()) log.info("restarting");
    else log.info({ signal }, "shutting down");
    await server.close();
    await dataDirLock.release();
    restart.afterClose();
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
  const link = await server.mintPairingLink({ port });
  // The one place a pairing token is logged. It is single use and expires.
  log.info({ pairUrl: link.url, expiresAt: link.expiresAt.toISOString() }, "pair a device");
  await writePairQr({ url: link.url, out: process.stdout });
}
