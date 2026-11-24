import { DEFAULT_BUILD_LIMITS, type BuildLimits } from "@/features/build/queue";
/** What the cache reads from the projects service. `ProjectService` satisfies it. */
export type LimitsSource = {
  list(): readonly { readonly id: string }[];
  globalSettings(): Promise<{ readonly buildCap: number }>;
  projectSettings(id: string): Promise<{ readonly buildLimit?: number | undefined } | undefined>;
  subscribe(listener: (projectId: string) => void): () => void;
};

/**
 * A synchronous view of the build limits (FR-Q1, FR-Q2) for the build scheduler, which reads them on
 * every pump. Settings live in files read asynchronously, so this keeps a snapshot and refreshes it
 * whenever the project service reports a change.
 *
 * `source` throws until the projects feature's `routes` ran; the first `limits()` call after that
 * subscribes. Until the first refresh lands, the defaults apply (global cap 2, no project limits).
 */
export function createBuildLimitsCache(source: () => LimitsSource): {
  limits: () => BuildLimits;
  /** Resolves when the snapshot reflects every change seen so far. For tests. */
  settled: () => Promise<void>;
} {
  let snapshot: BuildLimits = DEFAULT_BUILD_LIMITS;
  let service: LimitsSource | undefined;
  let latest = 0;
  let pending: Promise<void> = Promise.resolve();

  async function load(from: LimitsSource): Promise<BuildLimits> {
    const global = await from.globalSettings();
    const perProject = new Map<string, number>();
    for (const project of from.list()) {
      const settings = await from.projectSettings(project.id);
      if (settings?.buildLimit !== undefined) perProject.set(project.id, settings.buildLimit);
    }
    return { globalCap: global.buildCap, projectLimit: (id) => perProject.get(id) };
  }

  function refresh(from: LimitsSource): void {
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
    limits() {
      ensure();
      return snapshot;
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
