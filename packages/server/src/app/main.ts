import { join } from "node:path";
import closeWithGrace from "close-with-grace";
import { pino } from "pino";
import { defaultModelsPaths } from "@/features/models";
import { createRunsFeature } from "@/features/runs";
import { createSyncFeature } from "@/features/sync";
import { createThreadsFeature } from "@/features/threads";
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

const paths = defaultServerPaths();
await ensureServerDirs(paths);
const log = pino(
  { name: "pi-canopy", redact: REDACT },
  pino.multistream([
    { stream: process.stdout },
    { stream: pino.destination({ dest: join(paths.logsDir, "server.log"), mkdir: true }) },
  ]),
);

const network = await loadNetworkConfig({ paths });
const threads = createThreadsFeature();
const server = await createServer({
  paths,
  // pi-canopy's config.json lives under its own config dir, which PI_CANOPY_DATA_DIR does not move.
  modelsPaths: { ...defaultModelsPaths(), canopyConfigJson: paths.configJson },
  network,
  features: [
    modelsFeature,
    threads,
    createRunsFeature({ threads }),
    createSyncFeature({ threads, shortName: shortNameOf }),
  ],
  log,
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
