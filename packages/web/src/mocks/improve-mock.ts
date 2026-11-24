import {
  ImproveConfigRequestSchema,
  ImproveStateResponseSchema,
  StartImproveRequestSchema,
  type ApiError,
  type ImproveStateResponse,
  type StartImproveRequest,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { http, HttpResponse, type AnyHandler } from "msw";
import { threadView, userEntry } from "./thread-fixtures";

/**
 * W13 Improve config and starts. Pass the same object in `MockApiOptions.improve` and read it back
 * in a test: the mock writes the saved path, the root and every start into it.
 */
export type ImproveMockState = ImproveStateResponse & {
  /** Every valid `PUT /improve/config` `repoPath`, in order. */
  configs: string[];
  /** Every valid `POST /improve`, in order. */
  starts: StartImproveRequest[];
};

export interface ImproveMockOptions {
  /** W13 state. Default: not configured, no root. */
  improve?: ImproveMockState;
}

export function improveMockState(initial: Partial<ImproveStateResponse> = {}): ImproveMockState {
  return { repoPath: null, rootId: null, ...initial, configs: [], starts: [] };
}

/** The Improve root's id once the mock creates it. */
export const MOCK_IMPROVE_ROOT_ID = "improve-root";

function apiError(status: number, code: ApiError["error"]["code"], message: string) {
  return HttpResponse.json({ error: { code, message } } satisfies ApiError, { status });
}

/** A thread row as the mock server stores it, defaults filled. */
function improveThread(fields: Pick<ChatListItem, "id" | "kind" | "title" | "mode" | "parentId">) {
  return {
    ...fields,
    rootId: MOCK_IMPROVE_ROOT_ID,
    lifecycle: "active",
    archived: false,
    messageCount: fields.kind === "head" ? 0 : 1,
    status: fields.kind === "head" ? { kind: "idle" } : { kind: "discussing" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: Date.now(),
  } satisfies ChatListItem;
}

type MockData = {
  roots: RootSummary[];
  threads: ChatListItem[];
  threadViews: Record<string, unknown>;
};

/** Adds the Improve root (`system: "improve"`) and its HEAD; returns the root id. */
function addImproveRoot(state: MockData, repoPath: string, now: number): string {
  const id = MOCK_IMPROVE_ROOT_ID;
  state.roots.push({
    id,
    title: "Improve pi-canopy",
    system: "improve",
    repo: { path: repoPath, baseBranch: "main", baseSha: "0000000" },
    baseShortSha: "0000000",
    createdAt: now,
    lastActivityAt: now,
    threadCount: 1,
    statusCounts: { idle: 1 },
  });
  state.threads.push(
    improveThread({
      id,
      kind: "head",
      title: "Improve pi-canopy",
      mode: "discuss",
      parentId: null,
    }),
  );
  state.threadViews[id] = threadView({ entries: [] });
  return id;
}

/**
 * The dev mock's `?improve=` scenarios (`just mock`): `empty` saves a repo path and makes the
 * Improve root with no threads; `sample` adds open, Done (restart note) and Dropped threads.
 */
export function seedImprove(state: MockData, scenario: "empty" | "sample", now: number) {
  const repoPath = "/Users/me/code/pi-canopy";
  const rootId = addImproveRoot(state, repoPath, now);
  if (scenario === "sample") {
    const rows: [string, string, ChatListItem["mode"], ChatListItem["status"], number][] = [
      ["improve-run", "Show token counts in the graph tooltip", "build", { kind: "building" }, 4],
      [
        "improve-ask",
        "Paste screenshots straight into the Improve composer without opening a picker first",
        "discuss",
        { kind: "needs_you", cause: "ask_user" },
        7,
      ],
      ["improve-queued", "Keyboard shortcut for Next", "build", { kind: "queued", position: 1 }, 1],
      ["improve-done", "Faster graph layout on big roots", "build", { kind: "done" }, 12],
      ["improve-dropped", "Dark mode for the file viewer", "discuss", { kind: "dropped" }, 3],
    ];
    rows.forEach(([id, title, mode, status, messageCount], index) => {
      state.threads.push({
        ...improveThread({ id, kind: "side_quest", title, mode, parentId: rootId }),
        status,
        messageCount,
        lastActivityAt: now - index * 3_600_000,
      });
      state.threadViews[id] = threadView({ entries: [userEntry(1, title, [])] });
    });
  }
  return improveMockState({ repoPath, rootId });
}

/**
 * `GET /improve`, `PUT /improve/config` and `POST /improve`, like the server: the first Start
 * creates the Improve root (`system: "improve"`), each Start a side quest of its HEAD titled with
 * the first line of the text. A path containing `not-a-repo` fails validation, like `POST /roots`.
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
  const response = () =>
    HttpResponse.json(
      ImproveStateResponseSchema.parse({ repoPath: current.repoPath, rootId: current.rootId }),
    );
  const ensureRoot = (now: number): string => {
    if (current.rootId !== null) return current.rootId;
    current.rootId = addImproveRoot(state, current.repoPath ?? "/", now);
    return current.rootId;
  };

  return [
    http.get("/api/improve", async () => {
      await wait();
      return response();
    }),

    http.put("/api/improve/config", async ({ request }) => {
      await wait();
      const body = ImproveConfigRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      current.configs.push(body.data.repoPath);
      if (body.data.repoPath.includes("not-a-repo")) {
        return apiError(400, "repo_invalid", `${body.data.repoPath} is not a git repository.`);
      }
      current.repoPath = body.data.repoPath;
      return response();
    }),

    http.post("/api/improve", async ({ request }) => {
      await wait();
      const body = StartImproveRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      if (current.repoPath === null) {
        return apiError(400, "repo_invalid", "Point Improve at a pi-canopy checkout first.");
      }
      current.starts.push(body.data);
      const now = Date.now();
      const rootId = ensureRoot(now);
      const id = `improve-${current.starts.length}-${now}`;
      const title = (body.data.text.split("\n")[0] ?? "").slice(0, 80);
      state.threads.push(
        improveThread({ id, kind: "side_quest", title, mode: body.data.mode, parentId: rootId }),
      );
      state.threadViews[id] = threadView({
        entries: [userEntry(1, body.data.text, body.data.images ?? [])],
      });
      return HttpResponse.json({ threadId: id }, { status: 201 });
    }),
  ];
}
