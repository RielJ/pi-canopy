import type { StartProjectImproveRequest } from "@pi-canopy/shared/grow/grow";
import type { ChatListItem } from "./chat-list-item";
import type { RootSummary } from "./root-summary";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { ThinkingLevelSchema } from "@/features/run-settings/thinking-level";
import { type AnyHandler } from "msw";
import { mockContractRoute, mockError } from "./mock-route";
import { MOCK_PROJECT_ID } from "./projects-mock";
import { Refusal, type createTasksMock } from "./tasks-mock";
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

/** The task mock as Improve start uses it (tracker FR-I2). */
type ImproveTasks = Pick<ReturnType<typeof createTasksMock>, "take" | "file">;

/**
 * `POST /projects/:id/improve` and `POST /threads/:id/feature-complete`, like the server: the first
 * Start in a project creates its Improve root (`system: "improve"`, `projectId`), each Start a
 * Discuss driver under its HEAD titled with the first line of the text. A confirm marks the driver
 * Done and clears its `pendingCompletion`; without one it is a 409.
 *
 * Tracker FR-I2: with `tasks`, the driver takes the body's `taskId`, or else a `feature` task filed
 * from the text. A taken task (409 `task_taken`), a closed one (409 `conflict`) or an unknown one
 * (404) refuses the Start before the driver exists; like the server, the Improve root may already.
 */
export function improveHandlers({
  improve,
  state,
  wait,
  tasks,
  pushThread,
}: {
  improve: ImproveMockState | undefined;
  state: MockData & { threads: ChatListItem[] };
  wait: () => Promise<unknown>;
  tasks?: ImproveTasks;
  /** The server pushes a thread's header after a write, e.g. the waiting completion going. */
  pushThread?: (threadId: string) => void;
}): AnyHandler[] {
  const current = improve ?? improveMockState();
  const ensureRoot = (projectId: string, now: number): string => {
    const id = improveRootIdFor(projectId);
    return state.roots.some((root) => root.id === id) ? id : addImproveRoot(state, projectId, now);
  };

  return [
    mockContractRoute(
      "startProjectImprove",
      async ({ body, params }) => {
        await wait();
        const projectId = params.id;
        current.starts.push({ projectId, body });
        const now = Date.now();
        const rootId = ensureRoot(projectId, now);
        const id = `improve-${current.starts.length}-${now}`;
        let taskId: string | undefined;
        if (tasks !== undefined) {
          const picked =
            body.taskId ??
            tasks.file({
              projectId,
              text: body.text,
              kind: "feature",
              filedBy: { kind: "user" },
            }).id;
          const taken = tasks.take(picked, id, projectId);
          if (taken instanceof Refusal) return mockError(taken.error);
          taskId = taken.task.id;
        } else if (body.taskId !== undefined) {
          return mockError({ status: 404, code: "not_found", message: "Tasks are not available" });
        }
        const title = (body.text.split("\n")[0] ?? "").slice(0, 80);
        state.threads.push(
          improveThread({
            id,
            rootId,
            title,
            lastActivityAt: now,
            // The picked model and thinking level are the driver's own settings.
            settings: {
              ...defaultRunSettingsView(),
              ...(body.settings?.model === undefined ? {} : { model: body.settings.model }),
              // The contract's level is a harness-named string; the mock's view holds the old enum.
              thinkingLevel:
                ThinkingLevelSchema.safeParse(body.settings?.thinkingLevel).data ?? null,
            },
            ...(taskId === undefined ? {} : { taskId }),
          }),
        );
        state.threadViews[id] = threadView({
          entries: [userEntry(1, body.text, body.images ?? [])],
        });
        return { threadId: id };
      },
      // The server answers 201 when the Start creates the driver (`improve/feature.ts`).
      { status: 201 },
    ),

    mockContractRoute("confirmFeatureComplete", async ({ params }) => {
      await wait();
      const index = state.threads.findIndex((thread) => thread.id === params.id);
      const thread = state.threads[index];
      if (thread === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread." });
      }
      if (thread.started?.completeSummary !== undefined) {
        state.threads[index] = { ...thread, started: { sessions: thread.started.sessions } };
        pushThread?.(thread.id);
        return { ok: true };
      }
      if (thread.pendingCompletion === undefined) {
        return mockError({
          status: 409,
          code: "conflict",
          message: "This driver has no Feature complete to confirm.",
        });
      }
      current.confirms.push(thread.id);
      const { pendingCompletion: _confirmed, ...rest } = thread;
      state.threads[index] = { ...rest, status: { kind: "done" }, lastActivityAt: Date.now() };
      pushThread?.(thread.id);
      return { ok: true };
    }),
  ];
}
