/**
 * The models pi has outside a session, on pi's own `auth.json` and `models.json`. Canopy never
 * stores credentials (spec § credentials): it reads the file the pi CLI writes, so a login in a
 * terminal works here too. Used for the model list, the bare one-shot and the "logged out" check.
 */
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type AuthContext, createModels, type Models } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createAuthFileCredentialStore } from "./auth-file-store";

export function authJsonPath(agentDir: string): string {
  return join(agentDir, "auth.json");
}

/** Env and file checks over `env` instead of `process.env`, so a test controls what is "set". */
function authContextFor(env: NodeJS.ProcessEnv): AuthContext {
  return {
    env: (name) => Promise.resolve(env[name]),
    fileExists: (path) =>
      access(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path).then(
        () => true,
        () => false,
      ),
  };
}

/**
 * pi's runtime reads `models.json` and lays it over the built-in providers. It checks credentials
 * against `process.env`, so its providers move to a collection that checks them against `env`.
 * Reads the files each time (about 10 ms): an edit to either counts without a restart.
 */
export async function loadPiModels(args: {
  readonly agentDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<Models> {
  const credentials = createAuthFileCredentialStore({ path: authJsonPath(args.agentDir) });
  const runtime = await ModelRuntime.create({
    credentials,
    modelsPath: join(args.agentDir, "models.json"),
  });
  const models = createModels({ credentials, authContext: authContextFor(args.env) });
  for (const provider of runtime.getProviders()) models.setProvider(provider);
  return models;
}
