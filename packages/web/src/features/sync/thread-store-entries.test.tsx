/**
 * The thread store's `loadEarlier()` and `fillGap()` over `GET /threads/:id/entries`, through the
 * typed API client and an msw handler built from the route contract. A DOM test file because the
 * client fetches a relative `/api` URL.
 */
import type { ListEntriesQuery } from "@pi-canopy/shared/api/endpoints";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { mockError, mockRoute } from "@/mocks/mock-route";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import { createThreadSync } from "./thread-store";

function entryIds(items: readonly { kind: string; entry?: { id: number } }[]) {
  return items.map((item) => (item.kind === "entry" ? item.entry?.id : item.kind));
}

describe("older entries from GET /threads/:id/entries", () => {
  let server: SetupServer | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  /**
   * Serves thread `t1`'s history of `ids` as the server would: inclusive bounds, newest first by
   * default, and at most `pageMax` items with `more` when entries past the page match.
   */
  function serveHistory(ids: readonly number[], pageMax: number) {
    const requests: { id: string; query: ListEntriesQuery }[] = [];
    server = setupServer(
      mockRoute("listEntries", ({ params, query }) => {
        requests.push({ id: params.id, query });
        if (params.id !== "t1") {
          return mockError({ status: 404, code: "not_found", message: "No such thread" });
        }
        const { minEntryId = 1, maxEntryId = Number.MAX_SAFE_INTEGER, order, limit } = query;
        const matching = ids.filter((id) => id >= minEntryId && id <= maxEntryId);
        const ordered = order === "ascending" ? matching : [...matching].reverse();
        const size = Math.min(limit, pageMax);
        const items = ordered.slice(0, size).map((id) => userEntry(id, `m${id}`));
        return { items, more: ordered.length > size };
      }),
    );
    server.listen({ onUnhandledFrame: "error" });
    return requests;
  }

  it("merges older pages above the window until the start, then drops the earlier item", async () => {
    const requests = serveHistory([1, 2, 3, 4, 5, 6], 2);
    const sync = createThreadSync("t1");
    // The window holds only the newest entries; 4 and older are on the server.
    sync.applyValue(threadView({ entries: [userEntry(5, "m5"), userEntry(6, "m6")], before: 4 }));
    expect(entryIds(sync.store.getState().items)).toEqual(["earlier", 5, 6]);

    await sync.loadEarlier();
    expect(entryIds(sync.store.getState().items)).toEqual(["earlier", 3, 4, 5, 6]);
    await sync.loadEarlier();
    expect(entryIds(sync.store.getState().items)).toEqual([1, 2, 3, 4, 5, 6]);

    expect(requests).toEqual([
      { id: "t1", query: { maxEntryId: 4, order: "descending", limit: 50 } },
      { id: "t1", query: { maxEntryId: 2, order: "descending", limit: 50 } },
    ]);
    // At the start there is nothing earlier to fetch.
    await sync.loadEarlier();
    expect(requests).toHaveLength(2);
    // The window's own entries keep their order after the merge; resume still follows the newest.
    expect(sync.resumeFrom()).toBe("7");
  });

  it("fills a gap from its start, oldest first", async () => {
    const requests = serveHistory([1, 2, 3, 4, 5, 6, 7, 8, 9], 50);
    const sync = createThreadSync("t1");
    sync.applyValue(threadView({ entries: [userEntry(1, "m1"), userEntry(2, "m2")] }));
    sync.applyValue(threadView({ entries: [userEntry(9, "m9")], before: 8 }));
    const gap = sync.store.getState().items.find((item) => item.kind === "gap");
    if (gap?.kind !== "gap") throw new Error("no gap");

    await sync.fillGap(gap);
    expect(entryIds(sync.store.getState().items)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(requests).toEqual([
      { id: "t1", query: { minEntryId: 3, maxEntryId: 8, order: "ascending", limit: 50 } },
    ]);
  });

  it("rejects a failed load and keeps the transcript", async () => {
    serveHistory([1, 2, 3], 50);
    const sync = createThreadSync("other");
    sync.applyValue(threadView({ entries: [userEntry(3, "m3")], before: 2 }));
    const items = sync.store.getState().items;
    await expect(sync.loadEarlier()).rejects.toMatchObject({
      failure: { kind: "api", status: 404, code: "not_found" },
    });
    expect(sync.store.getState().items).toBe(items);
  });
});
