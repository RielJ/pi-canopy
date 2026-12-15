/**
 * The extension deny-lists Settings edits, one per host class (option1-rewrite.md, "Deny-list
 * (D7)"). A class the user never edited follows canopy's defaults, so a new default reaches it;
 * an edited class keeps exactly what the user saved.
 */
import {
  type DenyEntry as HostDenyEntry,
  NODE_DENY_LIST,
  TERMINAL_DENY_LIST,
} from "@pi-canopy/host/protocol/deny-defaults";
import {
  type DenyEntry,
  DenyListSchema,
  type DenyLists,
  type HostClass,
} from "@pi-canopy/shared/engine/engine-status";
import type { Store } from "@/features/store/open-store";

const DEFAULTS: Record<HostClass, readonly HostDenyEntry[]> = {
  interactive: TERMINAL_DENY_LIST,
  tree: NODE_DENY_LIST,
};

/** canopy's own list for `hostClass`, as Settings shows it. */
export function defaultDenyList(hostClass: HostClass): DenyEntry[] {
  return DEFAULTS[hostClass].map((entry) => ({
    extension: entry.name,
    reason: entry.reason,
    origin: "default",
  }));
}

export class DenyListStore {
  private readonly now: () => number;

  constructor(private readonly options: { store: Store; now?: () => number }) {
    this.now = options.now ?? Date.now;
  }

  get(hostClass: HostClass): DenyEntry[] {
    const row = this.options.store.db
      .prepare("SELECT entries FROM deny_lists WHERE host_class = ?")
      .get(hostClass);
    const entries = row?.["entries"];
    if (typeof entries !== "string") return defaultDenyList(hostClass);
    return DenyListSchema.parse(JSON.parse(entries));
  }

  all(): DenyLists {
    return { interactive: this.get("interactive"), tree: this.get("tree") };
  }

  set(hostClass: HostClass, entries: readonly DenyEntry[]): void {
    const list = DenyListSchema.parse(entries);
    this.options.store.db
      .prepare(
        `INSERT INTO deny_lists (host_class, entries, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (host_class) DO UPDATE SET entries = excluded.entries,
           updated_at = excluded.updated_at`,
      )
      .run(hostClass, JSON.stringify(list), this.now());
  }

  /** The list `session.open` sends a host of `hostClass`. */
  forHost(hostClass: HostClass): HostDenyEntry[] {
    return this.get(hostClass).map((entry) => ({ name: entry.extension, reason: entry.reason }));
  }
}
