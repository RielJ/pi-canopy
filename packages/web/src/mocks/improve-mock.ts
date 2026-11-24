import {
  ConfirmFeatureCompleteRequestSchema,
  StartProjectImproveRequestSchema,
  type ApiError,
  type StartProjectImproveRequest,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { http, HttpResponse, type AnyHandler } from "msw";
import { MOCK_PROJECT_ID } from "./projects-mock";
import { threadView, userEntry } from "./thread-fixtures";

/**
 * Loop factory Improve (FR-I1, FR-I11). Pass the same object in `MockApiOptions.improve` and read
 * it back in a test: the mock records every Start and every confirm.
 */
export interface ImproveMockState {
  /** Every valid `POST /projects/:id/improve`, in order. */
  starts: { projectId: string; body: StartProjectImproveRequest }[];
  /** The thread id of every valid `POST /threads/:id/feature-complete`, in order. */
  confirms: string[];
}

export interface ImproveMockOptions {
  /** Improve state. Default: an empty {@link improveMockState}. */
  improve?: ImproveMockState;
}

export function improveMockState(): ImproveMockState {
  return { starts: [], confirms: [] };
}

/** `p-canopy`'s Improve root id. */
export const MOCK_IMPROVE_ROOT_ID = "improve-root";

/** The Improve root id the mock gives a project. */
export function improveRootIdFor(projectId: string): string {
  return projectId === MOCK_PROJECT_ID ? MOCK_IMPROVE_ROOT_ID : `improve-root-${projectId}`;
}

function apiError(status: number, code: ApiError["error"]["code"], message: string) {
  return HttpResponse.json({ error: { code, message } } satisfies ApiError, { status });
}

/** A row under an Improve root: its HEAD, or a driver (FR-I2) that starts in Discuss. */
export function improveThread(
  fields: Pick<ChatListItem, "id" | "rootId" | "title"> & Partial<ChatListItem>,
): ChatListItem {
  const head = fields.id === fields.rootId;
  return {
    kind: head ? "head" : "side_quest",
    parentId: head ? null : fields.rootId,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: head ? 0 : 1,
    status: head ? { kind: "idle" } : { kind: "discussing" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: Date.now(),
    ...(head ? {} : { driver: { waves: 0, autoWake: true } }),
    ...fields,
  };
}

type MockData = {
  roots: RootSummary[];
  threads: ChatListItem[];
  threadViews: Record<string, unknown>;
};

/** A project's Improve root row in `GET /roots` (FR-I1). */
export function improveRootSummary(projectId: string, now = Date.now()): RootSummary {
  return {
    id: improveRootIdFor(projectId),
    title: "Improve",
    system: "improve",
    projectId,
    repo: { path: "/Users/me/code/pi-canopy", baseBranch: "main", baseSha: "0000000" },
    baseShortSha: "0000000",
    createdAt: now,
    lastActivityAt: now,
    threadCount: 1,
    statusCounts: { idle: 1 },
  };
}

/** Adds a project's Improve root (`system: "improve"`) and its HEAD; returns the root id. */
function addImproveRoot(state: MockData, projectId: string, now: number): string {
  const id = improveRootIdFor(projectId);
  state.roots.push(improveRootSummary(projectId, now));
  state.threads.push(improveThread({ id, rootId: id, title: "Improve", lastActivityAt: now }));
  state.threadViews[id] = threadView({ entries: [] });
  return id;
}

/**
 * The dev mock's `?improve=` scenarios (`just mock`): `empty` makes `p-canopy`'s Improve root with
 * no drivers; `sample` adds a launched driver with progress, one waiting on Feature complete, one
 * still in Discuss that needs you, and a Done and a Dropped one.
 */
export function seedImprove(state: MockData, scenario: "empty" | "sample", now: number) {
  const rootId = addImproveRoot(state, MOCK_PROJECT_ID, now);
  if (scenario === "sample") {
    const featureRootId = state.roots.find((root) => root.system === undefined)?.id;
    const launched = (progress: { done: number; total: number; needsYou: number }) =>
      featureRootId === undefined ? {} : { featureRootId, progress };
    const rows: (Pick<ChatListItem, "id" | "title" | "status" | "messageCount"> &
      Partial<ChatListItem>)[] = [
      {
        id: "improve-run",
        title: "Show token counts in the graph tooltip",
        status: { kind: "building" },
        messageCount: 6,
        driver: { waves: 2, autoWake: true, ...launched({ done: 3, total: 7, needsYou: 1 }) },
      },
      {
        id: "improve-complete",
        title: "Paste screenshots straight into the Improve composer without opening a picker",
        status: { kind: "idle" },
        messageCount: 14,
        driver: { waves: 0, autoWake: false, ...launched({ done: 5, total: 5, needsYou: 0 }) },
        pendingCompletion: {
          summary:
            "All five nodes merged into the feature branch: paste handler, drop overlay, size check, tests and docs. The composer accepts pasted PNG and JPEG images up to 5 MB.",
        },
      },
      {
        id: "improve-ask",
        title: "Keyboard shortcut for Next",
        status: { kind: "needs_you", cause: "ask_user" },
        messageCount: 3,
      },
      {
        id: "improve-done",
        title: "Faster graph layout on big roots",
        status: { kind: "done" },
        messageCount: 12,
        driver: { waves: 0, autoWake: true, ...launched({ done: 4, total: 4, needsYou: 0 }) },
      },
      {
        id: "improve-dropped",
        title: "Dark mode for the file viewer",
        status: { kind: "dropped" },
        messageCount: 3,
      },
    ];
    rows.forEach((row, index) => {
      state.threads.push(
        improveThread({ rootId, lastActivityAt: now - index * 3_600_000, ...row }),
      );
      state.threadViews[row.id] = threadView({ entries: [userEntry(1, row.title, [])] });
    });
  }
  return improveMockState();
}

/**
 * `POST /projects/:id/improve` and `POST /threads/:id/feature-complete`, like the server: the first
 * Start in a project creates its Improve root (`system: "improve"`, `projectId`), each Start a
 * Discuss driver under its HEAD titled with the first line of the text. A confirm marks the driver
 * Done and clears its `pendingCompletion`; without one it is a 409.
 */
export function improveHandlers({
  improve,
  state,
  wait,
}: {
  improve: ImproveMockState | undefined;
  state: MockData;
  wait: () => Promise<unknown>;
}): AnyHandler[] {
  const current = improve ?? improveMockState();
  const ensureRoot = (projectId: string, now: number): string => {
    const id = improveRootIdFor(projectId);
    return state.roots.some((root) => root.id === id) ? id : addImproveRoot(state, projectId, now);
  };

  return [
    http.post("/api/projects/:id/improve", async ({ request, params }) => {
      await wait();
      const projectId = String(params.id);
      const body = StartProjectImproveRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      current.starts.push({ projectId, body: body.data });
      const now = Date.now();
      const rootId = ensureRoot(projectId, now);
      const id = `improve-${current.starts.length}-${now}`;
      const title = (body.data.text.split("\n")[0] ?? "").slice(0, 80);
      state.threads.push(improveThread({ id, rootId, title, lastActivityAt: now }));
      state.threadViews[id] = threadView({
        entries: [userEntry(1, body.data.text, body.data.images ?? [])],
      });
      return HttpResponse.json({ threadId: id }, { status: 201 });
    }),

    http.post("/api/threads/:id/feature-complete", async ({ request, params }) => {
      await wait();
      const body = ConfirmFeatureCompleteRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const index = state.threads.findIndex((thread) => thread.id === params.id);
      const thread = state.threads[index];
      if (thread === undefined) return apiError(404, "not_found", "No such thread.");
      if (thread.pendingCompletion === undefined) {
        return apiError(409, "conflict", "This driver has no Feature complete to confirm.");
      }
      current.confirms.push(thread.id);
      const { pendingCompletion: _confirmed, ...rest } = thread;
      state.threads[index] = { ...rest, status: { kind: "done" }, lastActivityAt: Date.now() };
      return HttpResponse.json({ ok: true });
    }),
  ];
}
