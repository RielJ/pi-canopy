import { parseCliArgs } from "./cli/cli-args";
import { runCliCommand } from "./cli/cli";
import { defaultServerPaths } from "./config";
import { runServer } from "./run-server";

// `pnpm canopy` (no arguments) starts the server; `pnpm canopy pair` and
// `pnpm canopy sessions revoke --all` run once and exit (spec §8).
const command = parseCliArgs(process.argv.slice(2));
if (command.kind === "serve") {
  await runServer();
} else {
  process.exitCode = await runCliCommand({
    command,
    paths: defaultServerPaths(),
    io: { out: process.stdout, err: process.stderr },
  });
}
