import { markSignedOut } from "@/features/auth";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import {
  createSyncClient,
  defaultSyncUrl,
  type SyncClient,
  type SyncClientOptions,
  type SyncState,
} from "./sync-client";
import type { ThreadSync } from "./thread-store";

const SyncContext = createContext<SyncClient | null>(null);

/**
 * Owns the tab's one sync socket while signed in. A 4401/4403 close forgets the session, so
 * `AuthGate` shows the pair screen (spec §5.5).
 */
export function SyncProvider({
  children,
  options,
}: {
  children: ReactNode;
  /** Overrides for tests; read once. */
  options?: Partial<SyncClientOptions>;
}) {
  const queryClient = useQueryClient();
  const [client] = useState(() =>
    createSyncClient({
      url: defaultSyncUrl,
      onAuthLost: () => markSignedOut(queryClient),
      ...options,
    }),
  );

  useEffect(() => {
    client.connect();
    return () => client.close();
  }, [client]);

  return <SyncContext value={client}>{children}</SyncContext>;
}

function useSyncClient(): SyncClient {
  const client = use(SyncContext);
  if (client === null) throw new Error("useSyncClient needs a <SyncProvider>");
  return client;
}

/** The socket's status (for a "reconnecting" or "live updates stopped" line). */
export function useSyncStatus(): SyncState {
  const client = useSyncClient();
  return useStore(client.state);
}

/** The thread's store; its topic is subscribed while a component using this is mounted. */
export function useThreadSync(threadId: string): ThreadSync {
  const client = useSyncClient();
  const sync = client.thread(threadId);
  useEffect(() => client.retain(sync), [client, sync]);
  return sync;
}
