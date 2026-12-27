/**
 * The models a new session in a folder could use, without opening one for the user. pi knows an
 * extension's models only after it loaded the extension, so this loads the folder's extensions the
 * way a session does.
 *
 * - It registers their providers on a model runtime of its own, read from disk each time. The
 *   host's shared runtime keeps every provider it ever saw.
 * - Loading runs each extension's factory, which can start timers or processes. Only a session can
 *   tell extensions to stop (`session_shutdown`), so an in-memory session is made and disposed. It
 *   writes no file. `session_start` never fires, so a provider an extension registers there is not
 *   listed; `pi --list-models` leaves it out too.
 */
import { join } from "node:path";
import { describeModel, type ListedModel } from "@/features/sessions/describe-model";
import type { DenyEntry } from "@/features/protocol/deny-defaults";
import { capContextWindows } from "./context-cap";
import {
  disposePiSession,
  loadExtensions,
  type LoadQueue,
  type SessionFactoryOptions,
} from "./open-session";

export async function listFolderModels(
  factory: Omit<SessionFactoryOptions, "modelRuntime"> & { loads: LoadQueue },
  request: { cwd: string; deny: readonly DenyEntry[] },
): Promise<{ models: ListedModel[]; warnings: string[] }> {
  const { sdk, agentDir } = factory;
  const { cwd } = request;
  const modelRuntime = capContextWindows(
    await sdk.ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    }),
  );
  const { settingsManager, resourceLoader, warnings } = await loadExtensions(
    { ...factory, modelRuntime },
    request,
  );
  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    settingsManager,
    resourceLoader,
    sessionManager: sdk.SessionManager.inMemory(cwd),
  });
  try {
    await modelRuntime.refresh({ allowNetwork: false });
    const models = await modelRuntime.getAvailable();
    return { models: models.map((model) => describeModel(model)), warnings };
  } finally {
    await disposePiSession(session);
  }
}
