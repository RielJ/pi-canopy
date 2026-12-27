import { threadHeader } from "@/mocks/thread-fixtures";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type {
  AssistantRow,
  EarlierRow,
  GapRow,
  LiveRow,
  TranscriptRow,
  UserRow,
} from "@pi-canopy/shared/transcript/transcript-rows";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThreadSync } from "../thread-store";

const COMPOSER: ComposerState = {
  running: true,
  busyOptions: ["steer"],
  banner: null,
  settings: {
    model: null,
    thinkingLevel: null,
    needsYouMode: "ask_user",
    buildExecution: "queued",
    autoComplete: false,
    extraInstructions: null,
  },
};

function user(seq: number): UserRow {
  return {
    key: `u${seq}`,
    seq,
    kind: "user",
    at: seq,
    parts: [{ type: "text", markdown: `m${seq}` }],
    forkable: true,
  };
}

function live(seq: number): LiveRow {
  return {
    key: "live",
    seq,
    kind: "live",
    parts: [
      { type: "text", markdown: "Hel" },
      {
        type: "toolCall",
        id: "c1",
        name: "bash",
        kind: "shell",
        paths: [],
        argsSummary: "",
        args: {},
        status: "running",
      },
    ],
  };
}

function keys(rows: readonly TranscriptRow[]): string[] {
  return rows.map((row) => row.key);
}

function snapshot(rows: TranscriptRow[]) {
  const sync = createThreadSync("t1");
  sync.applySnapshot({
    header: threadHeader("t1"),
    rows,
    composer: COMPOSER,
    cards: [],
    forks: [],
    plans: [],
  });
  return sync;
}

describe("thread store header", () => {
  it("keeps the snapshot's header and replaces it on thread.header", () => {
    const sync = snapshot([]);
    expect(sync.store.getState().header).toMatchObject({ id: "t1", title: "t1" });

    sync.applyHeader({
      type: "thread.header",
      id: "t1",
      header: { ...threadHeader("t1"), title: "Renamed" },
    });
    expect(sync.store.getState().header?.title).toBe("Renamed");
  });
});

describe("thread store", () => {
  it("loads a snapshot sorted by seq, then upserts and removes rows by key", () => {
    const sync = snapshot([user(2), user(1)]);
    expect(sync.store.getState().loaded).toBe(true);
    expect(keys(sync.store.getState().rows)).toEqual(["u1", "u2"]);

    const first = sync.store.getState().rows[0];
    sync.applyRows({ type: "thread.rows", id: "t1", upsert: [user(3), live(4)], remove: ["u2"] });
    const { rows } = sync.store.getState();
    expect(keys(rows)).toEqual(["u1", "u3", "live"]);
    // An unchanged row keeps its object, so its memoized view does not re-render.
    expect(rows[0]).toBe(first);
  });

  it("keeps unchanged rows across a snapshot, and the whole list when nothing changed", () => {
    const sync = snapshot([user(1), user(2)]);
    const before = sync.store.getState();
    const again = (rows: TranscriptRow[]) =>
      sync.applySnapshot({
        header: threadHeader("t1"),
        rows,
        composer: { ...COMPOSER },
        cards: [],
        forks: [],
        plans: [],
      });
    again([user(1), user(2)]);
    expect(sync.store.getState().rows).toBe(before.rows);
    expect(sync.store.getState().composer).toBe(before.composer);

    const edited: UserRow = { ...user(2), parts: [{ type: "text", markdown: "edited" }] };
    again([user(1), edited, user(3)]);
    const { rows } = sync.store.getState();
    expect(rows).toEqual([user(1), edited, user(3)]);
    expect(rows[0]).toBe(before.rows[0]);
  });

  describe("a snapshot after earlier pages were loaded", () => {
    const earlier = (before: number): EarlierRow => ({
      key: "earlier",
      seq: before - 0.5,
      kind: "earlier",
      before: `u${before}`,
    });
    const again = (loaded: TranscriptRow[], rows: TranscriptRow[]) => {
      const sync = snapshot(loaded);
      sync.applySnapshot({
        header: threadHeader("t1"),
        rows,
        composer: COMPOSER,
        cards: [],
        forks: [],
        plans: [],
      });
      return keys(sync.store.getState().rows);
    };

    it("keeps them when it starts at a loaded row", () => {
      expect(
        again([earlier(2), user(2), user(3), user(4)], [earlier(4), user(4), user(5)]),
      ).toEqual(["earlier", "u2", "u3", "u4", "u5"]);
    });

    it("does not bring the earlier row back once the start is loaded", () => {
      expect(again([user(1), user(2), user(3)], [earlier(3), user(3), user(4)])).toEqual([
        "u1",
        "u2",
        "u3",
        "u4",
      ]);
    });

    it("drops them when it starts past the loaded rows", () => {
      expect(again([user(1), user(2)], [earlier(5), user(5)])).toEqual(["earlier", "u5"]);
    });

    it("drops them when it is the whole history", () => {
      expect(again([user(1), user(2), user(3)], [user(2), user(3)])).toEqual(["u2", "u3"]);
    });
  });

  it("appends streamed text to the live row without touching rows", () => {
    const sync = snapshot([user(1), live(2)]);
    const { rows } = sync.store.getState();
    sync.applyStream({
      type: "thread.stream",
      id: "t1",
      key: "live",
      part: 0,
      append: "lo",
    });
    sync.applyStream({
      type: "thread.stream",
      id: "t1",
      key: "live",
      part: 0,
      append: "!",
    });
    const state = sync.store.getState();
    expect(state.rows).toBe(rows);
    expect(state.streamed.get("live")?.[0]).toEqual({ type: "text", markdown: "Hello!" });

    // The next upsert of that row carries the server's parts; the streamed copy goes.
    sync.applyRows({ type: "thread.rows", id: "t1", upsert: [live(2)], remove: [] });
    expect(sync.store.getState().streamed.has("live")).toBe(false);
  });

  it("streams a thinking part into its text and drops a delta for a missing or non-text part", () => {
    const row: LiveRow = {
      ...live(2),
      parts: [{ type: "thinking", text: "hm", redacted: false }, ...live(2).parts],
    };
    const sync = snapshot([row]);
    const delta = { type: "thread.stream", id: "t1", key: "live", append: "m" } as const;
    sync.applyStream({ ...delta, part: 0 });
    sync.applyStream({ ...delta, part: 2 });
    sync.applyStream({ ...delta, part: 9 });
    const streamed = sync.store.getState().streamed.get("live");
    expect(streamed?.[0]).toEqual({ type: "thinking", text: "hmm", redacted: false });
    expect(streamed?.[2]).toBe(row.parts[2]);
  });

  it("replaces a tool's output tail when replace is true", () => {
    const sync = snapshot([live(1)]);
    const base = { type: "thread.toolOutput", id: "t1", callId: "c1", droppedLines: 0 } as const;
    sync.applyToolOutput({ ...base, append: "a\n", replace: false });
    sync.applyToolOutput({ ...base, append: "x\ny\n", replace: true });
    expect(sync.store.getState().toolOutput.get("c1")?.text).toBe("x\ny\n");
  });

  it("keeps a running tool's output tail until the call finishes", () => {
    const sync = snapshot([live(1)]);
    sync.applyToolOutput({
      type: "thread.toolOutput",
      id: "t1",
      callId: "c1",
      append: "a\n",
      replace: false,
      droppedLines: 0,
    });
    sync.applyToolOutput({
      type: "thread.toolOutput",
      id: "t1",
      callId: "c1",
      append: "b\n",
      replace: false,
      droppedLines: 3,
    });
    expect(sync.store.getState().toolOutput.get("c1")).toEqual({
      callId: "c1",
      text: "a\nb\n",
      droppedLines: 3,
    });

    const done: AssistantRow = {
      key: "a1",
      seq: 1,
      kind: "assistant",
      at: 1,
      parts: [
        {
          type: "toolCall",
          id: "c1",
          name: "bash",
          kind: "shell",
          paths: [],
          argsSummary: "",
          args: {},
          status: "done",
          exitCode: 0,
        },
      ],
      end: "done",
      turnEnd: true,
      forkable: true,
    };
    sync.applyRows({ type: "thread.rows", id: "t1", upsert: [done], remove: ["live"] });
    expect(sync.store.getState().toolOutput.has("c1")).toBe(false);
  });

  it("resumes from the newest saved row, not the live or queued one", () => {
    expect(snapshot([user(1), user(2), live(3)]).resumeFrom()).toBe("u2");
    expect(snapshot([]).resumeFrom()).toBeUndefined();
  });

  it("takes the composer and errors", () => {
    const sync = snapshot([]);
    sync.applyComposer({
      type: "thread.composer",
      id: "t1",
      composer: { ...COMPOSER, running: false },
    });
    expect(sync.store.getState().composer?.running).toBe(false);
    sync.fail("No such thread");
    expect(sync.store.getState().error).toBe("No such thread");
  });
});

describe("older rows from GET /threads/:id/rows", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Serves `page` and records each request's query. */
  function serve(...pages: { rows: TranscriptRow[]; more: boolean }[]) {
    const queries: URLSearchParams[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      expect(url.pathname).toMatch(/\/threads\/t1\/rows$/);
      queries.push(url.searchParams);
      const page = pages.shift();
      return page === undefined
        ? new Response(JSON.stringify({ error: { code: "not_found", message: "gone" } }), {
            status: 404,
          })
        : Response.json(page);
    });
    return queries;
  }

  const earlier: EarlierRow = { key: "earlier", seq: 9, kind: "earlier", before: "u10" };

  it("pages above the earlier row by `before`, then drops it at the start", async () => {
    const queries = serve(
      { rows: [user(5), user(6)], more: true },
      { rows: [user(4)], more: false },
    );
    const sync = snapshot([earlier, user(10)]);

    await sync.loadEarlier();
    expect(queries[0]?.get("before")).toBe("u10");
    expect(keys(sync.store.getState().rows)).toEqual(["earlier", "u5", "u6", "u10"]);

    await sync.loadEarlier();
    expect(queries[1]?.get("before")).toBe("u5");
    expect(keys(sync.store.getState().rows)).toEqual(["u4", "u5", "u6", "u10"]);
  });

  it("fills a gap until the page reaches the row below it", async () => {
    const gap: GapRow = { key: "gap", seq: 5, kind: "gap", before: "u10", after: "u4" };
    const queries = serve({ rows: [user(4), user(8), user(9)], more: true });
    const sync = snapshot([user(4), gap, user(10)]);

    await sync.fillGap(gap);
    expect(queries[0]?.get("before")).toBe("u10");
    expect(keys(sync.store.getState().rows)).toEqual(["u4", "u8", "u9", "u10"]);
  });

  it("rejects a failed load and keeps the rows", async () => {
    serve();
    const sync = snapshot([earlier, user(10)]);
    await expect(sync.loadEarlier()).rejects.toThrow("gone");
    expect(keys(sync.store.getState().rows)).toEqual(["earlier", "u10"]);
  });
});
