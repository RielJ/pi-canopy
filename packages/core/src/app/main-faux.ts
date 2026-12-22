/**
 * Verification entry (`just start-faux`): the real server on the real pi adapter, with the host's
 * scripted model as pi's default, so runs stream with no network and no credentials. What each
 * prompt answers is in `packages/host/src/features/testing/scripted-extension.ts`.
 *
 * It refuses the account's real home directory and data dir: `HOME` must be a throwaway folder.
 */
import { userInfo } from "node:os";
import { defaultServerPaths } from "./config";
import { installScriptedPi, scriptedStartRefusal } from "./scripted-home";
import { startScriptedSmallModel } from "./scripted-small-model";

const home = process.env.HOME;
const refusal = scriptedStartRefusal({
  home,
  accountHome: userInfo().homedir,
  dataDir: defaultServerPaths().dataDir,
});
if (home === undefined || refusal !== undefined) {
  process.stderr.write(`main-faux: ${refusal ?? "HOME is not set"}.\n`);
  process.exit(2);
}

// Hosts inherit this environment. An inherited agent dir would otherwise win over HOME.
const agentDir = installScriptedPi(home);
process.env.PI_CODING_AGENT_DIR = agentDir;
await startScriptedSmallModel(agentDir);
process.env.PI_OFFLINE = "1";
process.stdout.write("main-faux: scripted provider only, no model request leaves this machine\n");

const { runServer } = await import("./run-server");
await runServer();
