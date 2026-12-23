import { runCliCommand } from "./cli/cli";
import { parseCliArgs } from "./cli/cli-args";
import { defaultServerPaths } from "./config";

// `bun canopy` (no arguments) starts the server, on `$PI_CANOPY_PORT` (default 7420) and the data
// dir (`$PI_CANOPY_DATA_DIR`). `bun canopy pair`, `bun canopy pin` and
// `bun canopy sessions revoke --all` run once and exit (spec §8).
const command = parseCliArgs(process.argv.slice(2));
if (command.kind === "serve") {
  // Loaded here, so `pair` and `sessions` start fast and work when a harness module does not load.
  const { runServer } = await import("./run-server");
  await runServer();
} else {
  process.exitCode = await runCliCommand({
    command,
    paths: defaultServerPaths(),
    io: { out: process.stdout, err: process.stderr },
  });
}
