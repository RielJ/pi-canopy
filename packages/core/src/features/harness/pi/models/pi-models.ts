/**
 * pi-ai's model collection on pi's own `auth.json`. Canopy never stores credentials (spec §
 * credentials): it reads the file the pi CLI writes, so a login in a terminal works here too.
 * Used for the bare one-shot and for the "logged out" health check.
 */
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type AuthContext, type Models } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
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

export function createPiModels(args: {
  readonly agentDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Models {
  return builtinModels({
    credentials: createAuthFileCredentialStore({ path: authJsonPath(args.agentDir) }),
    authContext: authContextFor(args.env),
  });
}
