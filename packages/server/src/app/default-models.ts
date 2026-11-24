import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import type { DefaultModels } from "@/features/threads/run-settings";

/** What the cache reads from the projects service. `ProjectService` satisfies it. */
export type DefaultModelsSource = {
  list(): readonly { readonly id: string }[];
  globalSettings(): Promise<{ readonly defaultModel?: ModelRef | undefined }>;
  projectSettings(
    id: string,
  ): Promise<{ readonly defaultModel?: ModelRef | undefined } | undefined>;
  subscribe(listener: (projectId: string) => void): () => void;
};

type Snapshot = {
  readonly global: ModelRef | undefined;
  readonly perProject: ReadonlyMap<string, ModelRef>;
};

const EMPTY: Snapshot = { global: undefined, perProject: new Map() };

/**
 * A synchronous view of the project and canopy global default models (F49) for the threads
 * feature, whose run settings and list rows are built synchronously. The settings live in files
 * read asynchronously, so this keeps a snapshot and reloads it whenever the projects service
 * reports a change (every project settings and global settings write). A request path awaits
 * `settled()` first, so a model saved before the request is the one it sees.
 *
 * `source` throws until the projects feature's `routes` ran; the first call after that subscribes.
 * Until the first load lands, no default applies (the pi CLI default does).
 */
export function createDefaultModelsCache(source: () => DefaultModelsSource): DefaultModels {
  let snapshot = EMPTY;
  let service: DefaultModelsSource | undefined;
  let latest = 0;
  let pending: Promise<void> = Promise.resolve();

  async function load(from: DefaultModelsSource): Promise<Snapshot> {
    const { defaultModel: global } = await from.globalSettings();
    const perProject = new Map<string, ModelRef>();
    for (const project of from.list()) {
      const settings = await from.projectSettings(project.id);
      if (settings?.defaultModel !== undefined) perProject.set(project.id, settings.defaultModel);
    }
    return { global, perProject };
  }

  function refresh(from: DefaultModelsSource): void {
    const version = ++latest;
    pending = load(from).then(
      (next) => {
        // A slower, older load must not overwrite a newer one.
        if (version === latest) snapshot = next;
      },
      () => undefined,
    );
  }

  function ensure(): void {
    if (service !== undefined) return;
    try {
      service = source();
    } catch {
      return;
    }
    const from = service;
    from.subscribe(() => refresh(from));
    refresh(from);
  }

  return {
    model(projectId) {
      ensure();
      const own = projectId === undefined ? undefined : snapshot.perProject.get(projectId);
      return own ?? snapshot.global;
    },
    async settled() {
      ensure();
      let seen: Promise<void> | undefined;
      while (seen !== pending) {
        seen = pending;
        await pending;
      }
    },
  };
}
