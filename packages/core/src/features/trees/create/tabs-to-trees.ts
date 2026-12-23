/**
 * Moves the Terminal tabs from before sessions (`terminal_tabs`) into trees, once. Each tab becomes
 * a tree with the tab's id whose head goes on, asleep, in the tab's session file. A closed tab
 * becomes an archived one.
 *
 * `terminal_tabs.thread_id` names the thread a tab became. It stays after that thread is deleted, so
 * a deleted session never comes back, and an old link to the tab still finds its session.
 */
import { basename } from "node:path";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { z } from "zod";
import type { SavedSession } from "@/features/harness/port/harness";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeSessions } from "../sessions/node-sessions";
import type { ResolveRepo } from "./resolve-repo";

const TabRow = z.object({
  id: z.string().min(1),
  project_id: z.string().min(1),
  cwd: z.string(),
  session_file: z.string().min(1),
  title: z.string(),
  model_provider: z.string().nullable(),
  model_id: z.string().nullable(),
  thinking: z.string().nullable(),
  created_at: z.number(),
  last_active_at: z.number(),
  closed_at: z.number().nullable(),
});
type TabRow = z.infer<typeof TabRow>;

export type TabsMoved = {
  /** Tabs that became a tree. */
  readonly moved: number;
  /** Tabs whose session another tab had already brought in. */
  readonly joined: number;
  /** Left for the next start: the folder or the session file is not there now. */
  readonly left: number;
};

export function createTabsToTrees({
  store,
  records,
  registry,
  harness: harnessId,
  sessions,
  resolveRepo,
  releaseTab,
  log,
}: {
  store: Store;
  records: ThreadRecords;
  registry: HarnessRegistry;
  /** The harness every tab ran on. */
  harness: HarnessId;
  sessions: Pick<NodeSessions, "resumeHead" | "discardHead">;
  resolveRepo: ResolveRepo;
  /** Closes the tab's session on a host that outlived the last server, so its file is free. */
  releaseTab: (tabId: string) => Promise<void>;
  log: Logger;
}): () => Promise<TabsMoved> {
  const { db } = store;

  /** Open tabs first, then the latest: of two tabs on one session, that one gives the tree. */
  const waiting = (): TabRow[] =>
    db
      .prepare(
        `SELECT * FROM terminal_tabs WHERE thread_id IS NULL AND session_file IS NOT NULL
         ORDER BY closed_at IS NOT NULL, last_active_at DESC, seq DESC`,
      )
      .all()
      .map((row) => TabRow.parse(row));

  /** The tab's cards are dialogs of a pi process that is gone. */
  const settle = (tab: TabRow, threadId: ThreadId): void => {
    db.prepare("DELETE FROM cards WHERE tab_id = ?").run(tab.id);
    db.prepare("UPDATE terminal_tabs SET thread_id = ? WHERE id = ?").run(threadId, tab.id);
  };

  async function move(tab: TabRow, saved: readonly SavedSession[]): Promise<keyof TabsMoved> {
    const leave = (reason: string): "left" => {
      log.warn({ tabId: tab.id, reason }, "a Terminal tab did not become a session");
      return "left";
    };
    const savedId = basename(tab.session_file);
    const session = saved.find((each) => each.savedId === savedId);
    if (session === undefined) return leave(`no saved session ${savedId} in ${tab.cwd}`);
    const known = records.threadOfSession(session.sessionId);
    if (known !== undefined) {
      store.transaction(() => settle(tab, known.id));
      return "joined";
    }
    const resolved = await resolveRepo({ path: tab.cwd });
    if (resolved.kind === "invalid") return leave(resolved.message);
    const { repo } = resolved;
    const head = await sessions.resumeHead({ id: tab.id, harness: harnessId, repo, savedId });
    if (!head.ok) return leave(head.error.message);
    const { settings, ...started } = head.value;
    const { id, title, created_at: createdAt } = tab;
    const runSettings = {
      ...settings,
      ...(tab.model_provider === null || tab.model_id === null
        ? {}
        : { model: { provider: tab.model_provider, id: tab.model_id } }),
      ...(tab.thinking === null ? {} : { thinkingLevel: tab.thinking }),
    };
    try {
      records.batch(() => {
        records.createTree({
          tree: {
            harness: harnessId,
            projectId: tab.project_id,
            repo,
            title,
            createdAt,
            // Where the tab already changed files.
            buildChoice: "project_folder",
          },
          head: {
            id,
            title,
            mode: "discuss",
            sessionId: started.sessionId,
            runSettings,
            createdAt,
          },
        });
        records.updateThread({
          id,
          patch: {
            archived: tab.closed_at !== null,
            messageCount: session.messageCount,
            lastActivityAt: tab.last_active_at,
          },
        });
        settle(tab, id);
      });
    } catch (error) {
      await sessions.discardHead({ ...started, repo });
      throw error;
    }
    return "moved";
  }

  return async () => {
    const counts = { moved: 0, joined: 0, left: 0 };
    const tabs = waiting();
    // Listing starts a host, so a server with nothing to move does not.
    if (tabs.length === 0) return counts;
    const harness = registry.get(harnessId);
    const terminal = harness.ok ? harness.value.capabilities.terminal : undefined;
    if (terminal?.on !== true) return { ...counts, left: tabs.length };
    const savedIn = new Map<string, readonly SavedSession[]>();
    for (const tab of tabs) {
      try {
        await releaseTab(tab.id);
        const saved = savedIn.get(tab.cwd) ?? (await terminal.savedSessions({ cwd: tab.cwd }));
        savedIn.set(tab.cwd, saved);
        counts[await move(tab, saved)] += 1;
      } catch (err) {
        log.warn({ err, tabId: tab.id }, "a Terminal tab did not become a session");
        counts.left += 1;
      }
    }
    log.info(counts, "Terminal tabs became sessions");
    return counts;
  };
}
