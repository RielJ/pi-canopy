/**
 * Verification entry (`just start-faux`): the real server with pi-ai's faux provider as its only
 * model provider, so a run streams with no network and no credentials. The scripted replies (echo,
 * completion summaries, and how to force a failed summary) are described in `faux-model.ts`.
 *
 * It refuses to run with the account's real home directory: it is meant for a throwaway `HOME`
 * whose `~/.pi/agent/settings.json` names `faux` / `faux-1` as the default model.
 */
import { userInfo } from "node:os";
import { createFauxModel } from "./faux-model";
import { runServer } from "./run-server";

if (process.env["HOME"] === undefined || process.env["HOME"] === userInfo().homedir) {
  process.stderr.write(
    "main-faux: set HOME to a throwaway directory; this entry must not touch your real ~/.pi or data dir.\n",
  );
  process.exit(2);
}

const provider = createFauxModel();

await runServer({
  providers: () => [provider],
  banner: "faux provider only: replies are scripted and no model request leaves this machine",
});
