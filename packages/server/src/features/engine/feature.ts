/**
 * The pi engine's shared parts (option1-rewrite.md, "Processes", "Store"): `canopy.sqlite`, the
 * host processes and the router that hands their events to the code owning each session. Terminal
 * tabs use it now; pi-engine trees will.
 *
 * Hosts start on first use, not at boot: picking the release snapshots pi's install, which most
 * servers (and every test server) never need. Hosts outlive the server, so the first use after a
 * restart reattaches to the ones still running.
 */
import type { CardOwner } from "@pi-canopy/shared/engine/cards";
import { Cards } from "@/features/engine/cards/cards";
import { registerCardRoutes } from "@/features/engine/cards/cards-routes";
import { type HostManagerOptions, HostManager } from "@/features/engine/hosts/host-manager";
import { SessionRouter } from "@/features/engine/hosts/session-router";
import { BackgroundRuns } from "@/features/engine/background/background-runs";
import { registerBackgroundRoutes } from "@/features/engine/background/background-routes";
import { DenyListStore } from "@/features/engine/status/deny-list";
import { registerEngineStatusRoutes } from "@/features/engine/status/engine-status-routes";
import { openStore, type Store } from "@/features/store/open-store";
import type { ServerFeature } from "@/app/feature";
import { late } from "@/lib/late";
import { sqliteUsageLedger, type UsageLedger } from "./usage/usage-ledger";

export type EngineFeature = ServerFeature & {
  /** `canopy.sqlite`; available from this feature's `routes` hook on. */
  store(): Store;
  router(): SessionRouter;
  /** Background runs (`plan_multi`, reviews, headless subagents) per session key. */
  background(): BackgroundRuns;
  /** Dialogs, approvals and asks waiting on the user. */
  cards(): Cards;
  /** The extension deny-lists Settings edits; `session.open` sends them to hosts. */
  denyLists(): DenyListStore;
  /** Spend per pi node and Terminal tab, tracked only (R7). */
  usage(): UsageLedger;
  /** The started host manager; the first call reattaches to running hosts and picks the release. */
  hosts(): Promise<HostManager>;
};

export type EngineFeatureOptions = Partial<
  Pick<HostManagerOptions, "agentDir" | "env" | "resolveRelease" | "treeCapacity">
> & {
  /** How long a call waits on its card before the session parks; default `DEFAULT_HOLD_MS`. */
  readonly cardHoldMs?: Record<CardOwner["type"], number>;
};

export function createEngineFeature({
  cardHoldMs,
  ...hostOptions
}: EngineFeatureOptions = {}): EngineFeature {
  const store = late<Store>("canopy store");
  const router = late<SessionRouter>("session router");
  const background = late<BackgroundRuns>("background runs");
  const cards = late<Cards>("cards");
  const denyLists = late<DenyListStore>("deny lists");
  const usage = late<UsageLedger>("usage ledger");
  const manager = late<HostManager>("host manager");
  let started: Promise<HostManager> | undefined;
  const hosts = () => {
    started ??= (async () => {
      const hostManager = manager.get();
      await hostManager.start();
      hostManager.watchRelease();
      return hostManager;
    })();
    // A failed start (an unreadable install) is retried by the next caller.
    started.catch(() => {
      started = undefined;
    });
    return started;
  };

  return {
    name: "engine",
    store: store.get,
    router: router.get,
    background: background.get,
    cards: cards.get,
    denyLists: denyLists.get,
    usage: usage.get,
    hosts,
    async routes({ api, paths, log }) {
      store.set(
        await openStore({
          path: paths.canopyDb,
          onListenerError: (err) => log.error({ err }, "canopy store listener failed"),
        }),
      );
      background.set(new BackgroundRuns({ dataDir: paths.dataDir, log }));
      const sessions = new SessionRouter({ log, background: background.get() });
      router.set(sessions);
      cards.set(
        new Cards({
          store: store.get(),
          log,
          ...(cardHoldMs === undefined ? {} : { holdMs: cardHoldMs }),
        }),
      );
      usage.set(sqliteUsageLedger({ store: store.get() }));
      registerCardRoutes({ api, cards: cards.get });
      registerBackgroundRoutes({ api, background: background.get });
      denyLists.set(new DenyListStore({ store: store.get() }));
      registerEngineStatusRoutes({ api, hosts, denyLists: denyLists.get });
      manager.set(
        new HostManager({
          ...hostOptions,
          dataDir: paths.dataDir,
          logsDir: paths.logsDir,
          log,
          bind: sessions.bind,
          onHostLost: (_record, reason, sessionKeys) => sessions.hostLost(sessionKeys, reason),
        }),
      );
    },
    close() {
      // Hosts keep running for the next server; only the sockets close.
      manager.peek()?.detach();
      store.peek()?.close();
    },
  };
}
