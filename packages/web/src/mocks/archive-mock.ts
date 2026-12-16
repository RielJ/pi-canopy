import { mockContractRoute } from "./mock-route";

export type ArchiveMockOptions = {
  /** The roots of Durable trees archived read-only; none by default. */
  archivedRootIds?: readonly string[];
};

export type ArchiveMockState = {
  archivedRootIds: readonly string[];
};

export function archiveMockState(options: ArchiveMockOptions): ArchiveMockState {
  return { archivedRootIds: options.archivedRootIds ?? [] };
}

export function archiveHandlers({
  state,
  wait,
}: {
  state: ArchiveMockState;
  wait: () => Promise<void>;
}) {
  return [
    mockContractRoute("listArchivedRoots", async () => {
      await wait();
      return {
        roots: state.archivedRootIds.map((rootId) => ({
          rootId,
          title: rootId,
          exportedAt: Date.UTC(2026, 11, 16),
        })),
      };
    }),
  ];
}
