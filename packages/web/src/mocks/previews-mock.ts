import type { ChatListItem } from "@pi-canopy/shared/api/views";
import type { PreviewCommand, PreviewView } from "@pi-canopy/shared/contract/previews/preview";
import { mockContractRoute, mockError, type MockErrorResponse } from "./mock-route";

/** How long a mock preview stays `starting` before it answers. */
const MOCK_START_MS = 1200;

/**
 * Previews (`.pi/plans/preview-spec.md`) without processes: Start makes a preview that turns ready
 * after 1.2 s on a port counted from 7431, Stop and Refresh change its state, and the log tells
 * what happened. A thread's commands are its project's settings `previews`.
 */
export function previewsHandlers({
  threads,
  entriesOf,
  wait,
}: {
  threads: () => readonly ChatListItem[];
  /** The project's preview commands; undefined when the thread has no project (no repo). */
  entriesOf: (thread: ChatListItem) => readonly PreviewCommand[] | undefined;
  wait: () => Promise<void>;
}) {
  const previews: PreviewView[] = [];
  const logs = new Map<string, string[]>();
  let nextPort = 7431;

  /** A starting preview is ready once its start time is old enough; reads see the current state. */
  function settle(preview: PreviewView): PreviewView {
    if (preview.state === "starting" && Date.now() - preview.startedAt >= MOCK_START_MS) {
      preview.state = "ready";
      logs.get(preview.id)?.push(`  ➜  Local:   ${preview.localUrl}`, "  ready in 812 ms");
    }
    return preview;
  }

  function byId(previewId: string): PreviewView | MockErrorResponse {
    const preview = previews.find((each) => each.id === previewId);
    return preview === undefined
      ? mockError({ status: 404, code: "not_found", message: "No such preview" })
      : settle(preview);
  }

  return [
    mockContractRoute("threadPreviews", async ({ params }) => {
      await wait();
      const thread = threads().find((each) => each.id === params.id);
      if (thread === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread" });
      }
      const entries = entriesOf(thread);
      return {
        entries: [...(entries ?? [])],
        previews: previews.filter((each) => each.threadId === thread.id).map(settle),
        available: entries !== undefined,
      };
    }),
    mockContractRoute("startPreview", async ({ params, body }) => {
      await wait();
      const thread = threads().find((each) => each.id === params.id);
      const entry =
        thread === undefined
          ? undefined
          : entriesOf(thread)?.find((each) => each.name === body.name);
      if (thread === undefined || entry === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such preview command" });
      }
      const running = previews.find(
        (each) =>
          each.threadId === thread.id &&
          each.name === entry.name &&
          (each.state === "starting" || each.state === "ready"),
      );
      if (running !== undefined) return settle(running);
      const port = nextPort++;
      const preview: PreviewView = {
        id: `preview-${port}`,
        threadId: thread.id,
        name: entry.name,
        command: entry.command.replaceAll("{port}", String(port)),
        state: "starting",
        source: { kind: "worktree", path: `/tmp/canopy/${thread.id}` },
        url: `https://mac.tail1.ts.net:${port}/`,
        localUrl: `http://127.0.0.1:${port}/`,
        startedAt: Date.now(),
        exit: null,
        error: null,
      };
      previews.unshift(preview);
      logs.set(preview.id, [`[pi-canopy] $ ${preview.command}`, "> vite --port " + port]);
      return preview;
    }),
    mockContractRoute("stopPreview", async ({ params }) => {
      await wait();
      const preview = byId(params.previewId);
      if (!("state" in preview)) return preview;
      preview.state = "stopped";
      preview.exit = { code: null, signal: "SIGTERM" };
      logs.get(preview.id)?.push("[pi-canopy] Stopped");
      return preview;
    }),
    mockContractRoute("refreshPreview", async ({ params }) => {
      await wait();
      const preview = byId(params.previewId);
      if (!("state" in preview)) return preview;
      if (preview.source?.kind === "commit") preview.source = { ...preview.source, behind: 0 };
      preview.state = "starting";
      preview.startedAt = Date.now();
      logs.get(preview.id)?.push("[pi-canopy] Refreshing");
      return preview;
    }),
    mockContractRoute("previewLog", async ({ params }) => {
      await wait();
      const preview = byId(params.previewId);
      if (!("state" in preview)) return preview;
      return { lines: [...(logs.get(preview.id) ?? [])] };
    }),
  ];
}
