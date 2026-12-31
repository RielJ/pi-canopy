/**
 * Tree and thread records in `canopy.sqlite` (§5): the one store interface every read and write of
 * a tree or thread goes through. Each write emits a {@link RecordChange}, so the sync topics can
 * push `thread.header` and `tree.patch` after any field write (F23).
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { type HarnessId, HarnessIdSchema } from "@pi-canopy/shared/harness";
import {
  type ProjectId,
  type Tag,
  TagListSchema,
  TagSchema,
  type ThreadId,
  type TreeId,
  type Ts,
} from "@pi-canopy/shared/keys";
import {
  CloseOutcomeSchema,
  type Repo,
  ThreadKindSchema,
  ThreadLifecycleSchema,
  ThreadModeSchema,
  type ThreadKind,
  type ThreadLifecycle,
  type ThreadMode,
  type CloseOutcome,
} from "@pi-canopy/shared/threads/thread-fields";
import { type NewTaskKind, NewTaskKindSchema } from "@pi-canopy/shared/tree/tree-requests";
import { HEAD_LABEL, labelPrefix, nodeLabel } from "@pi-canopy/shared/places/node-label";
import { rowsOf } from "@pi-canopy/shared/places/rows";
import { z } from "zod";
import { type SessionId, SessionIdSchema } from "@/features/harness/port/ids";
import type { Store } from "@/features/store/store";
import { type LastTurn, LastTurnSchema } from "./last-turn";
import { defaultRole, type ThreadRole, ThreadRoleSchema } from "../roles/roles";
import { type RunSettings, RunSettingsSchema } from "./run-settings";

export type ClosedTree = {
  readonly outcome: CloseOutcome;
  readonly reason: string | null;
  readonly at: Ts;
};

/**
 * Where a session's changes to files go (sessions-spec.md, BU-6).
 *
 * - `project_folder`: the head edits the user's checkout.
 * - `own_worktree`: the head has a worktree and a branch.
 * - `split`: as `own_worktree`, and agents land on that branch.
 * - `separate`: other sessions build; this one changes no files.
 */
const BuildChoiceSchema = z.enum(["project_folder", "own_worktree", "split", "separate"]);
export type BuildChoice = z.infer<typeof BuildChoiceSchema>;

export type TreeRecord = {
  readonly id: TreeId;
  /** Set on create, never changes (a trigger refuses the update). */
  readonly harness: HarnessId;
  readonly projectId: ProjectId | null;
  /** The head of the session that started this one. It can be deleted since. */
  readonly driverId: ThreadId | null;
  /** Null until the user chose; the head changes no files before that. */
  readonly buildChoice: BuildChoice | null;
  /** The user chose not to review this session's splits any more. */
  readonly splitsUnasked: boolean;
  readonly repo: Repo;
  readonly title: string;
  readonly createdAt: Ts;
  readonly closed: ClosedTree | null;
};

/** `told`: the node that owes it knows. `refused`: that node said it cannot hand it over. */
const HandOverStateSchema = z.enum(["open", "told", "handed_over", "refused"]);
export type HandOverState = z.infer<typeof HandOverStateSchema>;

/** `all`: until the other node is done. `one`: until it hands one thing over. */
export type WaitKinds = Readonly<Record<ThreadId, "all" | "one">>;

export type ThreadRecord = {
  readonly id: ThreadId;
  readonly treeId: TreeId;
  /** Its number in the tree, for people and models: the HEAD is 1. Never given to another node. */
  readonly number: number;
  /** Its ID, such as `3A.4A`; `HEAD` for the HEAD. Never changes or goes to another node. */
  readonly label: string;
  readonly parentId: ThreadId | null;
  /** The node with the same parent that it comes after; null when its line goes to that parent. */
  readonly afterId: ThreadId | null;
  /** It does not wait for the node it comes after. */
  readonly startedEarly: boolean;
  readonly kind: ThreadKind;
  readonly title: string;
  /** The title is the message's first line, and the model's may replace it. Ends at any title write. */
  readonly hasPlaceholderTitle: boolean;
  readonly mode: ThreadMode;
  /** Decides the node's tools and system prompt. */
  readonly role: ThreadRole;
  readonly lifecycle: ThreadLifecycle;
  readonly archived: boolean;
  readonly tags: readonly Tag[];
  /** Proposed by the node; the user accepts or dismisses each. */
  readonly suggestedTags: readonly Tag[];
  /** Never suggested again. */
  readonly dismissedTags: readonly Tag[];
  readonly runSettings: RunSettings;
  readonly brief: string | null;
  /** What must be true when it is done, for the node and whoever checks it. */
  readonly doneWhen: readonly string[];
  readonly worktreePath: string | null;
  /** The harness's session for this node; `null` until `harness.start` returned one. */
  readonly sessionId: SessionId | null;
  readonly messageCount: number;
  /** Null until its first turn starts. */
  readonly lastTurn: LastTurn | null;
  /**
   * What must be done before it starts: `afterId` unless it started early, then its other waits.
   * Threads of the same tree. Only `afterId` places the node.
   */
  readonly dependsOn: readonly ThreadId[];
  /** Why it waits for a node of `dependsOn`, where that was said. */
  readonly needs: Readonly<Record<ThreadId, string>>;
  /**
   * The nodes of `dependsOn` it waits for one thing from, which that node hands over. Any other wait
   * ends when that node is done, and its work and report come along.
   */
  readonly handOvers: Readonly<Record<ThreadId, HandOverState>>;
  /** Children start in this order, unique in the tree. 0 for a thread nobody proposed. */
  readonly order: number;
  /** Repository path prefixes a build child was given to change. Stored, not enforced. */
  readonly owns: readonly string[];
  /** When a child last reported to its parent; null while its current work is not reported. */
  readonly reportedAt: Ts | null;
  /** How that report ended. Says nothing while `reportedAt` is null; see `isBlocked`. */
  readonly reportResult: ReportResult;
  /** What the last report says the node did not check. */
  readonly notChecked: readonly string[];
  /** The parent's row a user's fork was made at. Null for other nodes and for older forks. */
  readonly forkAnchor: string | null;
  /** The kind of the new task the tree started on. Null for every other thread. */
  readonly newTaskKind: NewTaskKind | null;
  /** What the node last reported, or the user's words when they marked it done. */
  readonly report: string | null;
  /** The summary a driver proposed as Feature complete. Read it only while the driver is active. */
  readonly pendingCompletion: string | null;
  /** When the user last put away or confirmed the card that says every started session is finished. */
  readonly completionDismissedAt: Ts | null;
  readonly createdAt: Ts;
  readonly lastActivityAt: Ts;
};

/**
 * The nodes whose work a node goes on from: the one it comes after, and those it waited for until
 * they were done. One that only hands something over is not among them.
 */
export const continuedBy = ({
  afterId,
  dependsOn,
  handOvers,
}: Pick<ThreadRecord, "afterId" | "dependsOn" | "handOvers">): ThreadId[] => [
  ...new Set([
    ...(afterId === null ? [] : [afterId]),
    ...dependsOn.filter((id) => handOvers[id] === undefined),
  ]),
];

/** `blocked`: the node cannot go on, so its report does not finish it. */
export const ReportResultSchema = z.enum(["done", "blocked"]);
export type ReportResult = z.infer<typeof ReportResultSchema>;

/**
 * A new thread. The tree's head thread has the tree's id and no parent. Without a `role` it gets
 * `defaultRole`.
 */
export type NewThread = Pick<
  ThreadRecord,
  "id" | "treeId" | "parentId" | "kind" | "title" | "mode"
> &
  Partial<
    Pick<
      ThreadRecord,
      | "hasPlaceholderTitle"
      | "role"
      | "lifecycle"
      | "tags"
      | "runSettings"
      | "brief"
      | "doneWhen"
      | "worktreePath"
      | "sessionId"
      | "afterId"
      | "startedEarly"
      | "dependsOn"
      | "needs"
      | "order"
      | "owns"
      | "forkAnchor"
      | "newTaskKind"
      | "createdAt"
    > & { readonly waitKinds: WaitKinds }
  >;

/** Without a `buildChoice`, a tree whose head starts in `build` mode has `own_worktree`. */
export type NewTree = Pick<TreeRecord, "harness" | "projectId" | "repo" | "title"> &
  Partial<Pick<TreeRecord, "createdAt" | "driverId" | "buildChoice">>;

/** Fields a tree write may change. `harness` is not one of them. */
export type TreePatch = Partial<
  Pick<TreeRecord, "title" | "projectId" | "closed" | "buildChoice" | "splitsUnasked"> & {
    /** Where its worktrees start and land. */
    readonly base: Pick<Repo, "baseBranch" | "baseSha">;
    /** Its project's folder moved. */
    readonly repoPath: string;
  }
>;

/**
 * Fields a thread write may change.
 *
 * - `dependsOn` is the whole list. Leaving `afterId` out of it lifts that wait; the place stays.
 * - A new `afterId` is waited for, unless `startedEarly` says otherwise.
 * - A new `parentId` without an `afterId` puts the node right below that parent.
 * - `needs` adds to the reasons that are there. A wait that goes takes its reason along.
 * - `waitKinds` sets the kind of the waits it names: see `handOversAfter`. A new wait is `all`.
 */
export type ThreadPatch = Partial<
  Pick<
    ThreadRecord,
    | "parentId"
    | "title"
    | "mode"
    | "role"
    | "lifecycle"
    | "archived"
    | "tags"
    | "suggestedTags"
    | "dismissedTags"
    | "runSettings"
    | "brief"
    | "doneWhen"
    | "worktreePath"
    | "sessionId"
    | "messageCount"
    | "lastTurn"
    | "afterId"
    | "startedEarly"
    | "dependsOn"
    | "needs"
    | "owns"
    | "reportedAt"
    | "reportResult"
    | "notChecked"
    | "report"
    | "pendingCompletion"
    | "completionDismissedAt"
    | "lastActivityAt"
  > & { readonly waitKinds: WaitKinds }
>;

/** What a write changed. One event per record written. */
export type RecordChange =
  | { readonly kind: "tree"; readonly id: TreeId }
  | { readonly kind: "thread"; readonly id: ThreadId };

export type RecordChangeListener = (change: RecordChange) => void;

/**
 * A node's work ended or started again. A tree's head never completes: closing its tree ends its
 * work, and reopening the tree starts it again.
 */
export type WorkEvent = {
  readonly threadId: ThreadId;
  readonly event: "completed" | "dropped" | "reopened";
};

function workEventOf(
  before: ThreadRecord["lifecycle"],
  after: ThreadRecord["lifecycle"],
): WorkEvent["event"] | undefined {
  if (before === after) return undefined;
  if (after === "completed" || after === "dropped") return after;
  return before === "completed" || before === "dropped" ? "reopened" : undefined;
}

export type ThreadQuery = {
  readonly treeId?: TreeId;
  readonly projectId?: ProjectId;
  /** Default false: archived threads are left out. */
  readonly archived?: boolean;
};

export interface ThreadRecords {
  /** A tree with its head thread, in one transaction. The tree's id is the head's id. */
  createTree(args: {
    readonly tree: NewTree;
    readonly head: Omit<NewThread, "treeId" | "parentId" | "kind">;
  }): { readonly tree: TreeRecord; readonly head: ThreadRecord };
  createThread(thread: NewThread): ThreadRecord;
  getTree(id: TreeId): TreeRecord | undefined;
  listTrees(args?: { readonly projectId?: ProjectId; readonly driverId?: ThreadId }): TreeRecord[];
  getThread(id: ThreadId): ThreadRecord | undefined;
  listThreads(query?: ThreadQuery): ThreadRecord[];
  /** The thread that runs this harness session, archived ones too. */
  threadOfSession(sessionId: SessionId): ThreadRecord | undefined;
  /** `undefined` when the tree does not exist. */
  updateTree(args: { readonly id: TreeId; readonly patch: TreePatch }): TreeRecord | undefined;
  /** `undefined` when the thread does not exist. */
  updateThread(args: {
    readonly id: ThreadId;
    readonly patch: ThreadPatch;
  }): ThreadRecord | undefined;
  /** What became of the one thing `id` waits for `from` to hand over. */
  setHandOver(args: {
    readonly id: ThreadId;
    readonly from: ThreadId;
    readonly state: HandOverState;
    /** What it handed over. Absent: what is there goes. */
    readonly text?: string;
  }): void;
  /** What other nodes handed over to `id`. */
  handedOverTo(id: ThreadId): readonly { readonly from: ThreadId; readonly text: string }[];
  /**
   * Deletes these threads of one tree with all that belongs to them; name every thread below them
   * too. Without its head the tree goes as well.
   */
  deleteThreads(args: { readonly treeId: TreeId; readonly ids: readonly ThreadId[] }): void;
  /** Tells the listeners that something the thread shows changed outside its record: its cards. */
  touch(id: ThreadId): void;
  /**
   * Runs `fn` in one store transaction. Changes written inside reach the listeners after it
   * commits, and never when it rolls back. A batch inside a batch joins the outer one.
   */
  batch<T>(fn: () => T): T;
  /** Every write after this call reaches `listener`, after its transaction commits. */
  onChange(listener: RecordChangeListener): () => void;
}

const nullable = <T extends z.ZodType>(schema: T) => schema.nullable();

/** JSON text read back from a column, then validated. */
const jsonColumn = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text, ctx) => {
      try {
        const parsed: unknown = JSON.parse(text);
        return parsed;
      } catch {
        ctx.addIssue({ code: "custom", message: "column is not JSON" });
        return z.NEVER;
      }
    })
    .pipe(schema);

const TreeRowSchema = z
  .object({
    id: z.string().min(1),
    harness: HarnessIdSchema,
    project_id: nullable(z.string().min(1)),
    driver_id: nullable(z.string().min(1)),
    build_choice: nullable(BuildChoiceSchema),
    splits_unasked: z.number(),
    repo_path: z.string(),
    base_branch: z.string(),
    base_sha: z.string(),
    title: z.string(),
    created_at: z.number(),
    closed_outcome: nullable(CloseOutcomeSchema),
    closed_reason: nullable(z.string()),
    closed_at: nullable(z.number()),
  })
  .transform((row): TreeRecord => ({
    id: row.id,
    harness: row.harness,
    projectId: row.project_id,
    driverId: row.driver_id,
    buildChoice: row.build_choice,
    splitsUnasked: row.splits_unasked === 1,
    repo: { path: row.repo_path, baseBranch: row.base_branch, baseSha: row.base_sha },
    title: row.title,
    createdAt: row.created_at,
    closed:
      row.closed_outcome === null || row.closed_at === null
        ? null
        : { outcome: row.closed_outcome, reason: row.closed_reason, at: row.closed_at },
  }));

const ThreadRowSchema = z.object({
  id: z.string().min(1),
  tree_id: z.string().min(1),
  number: z.number().int().positive(),
  label: z.string().min(1),
  parent_id: nullable(z.string().min(1)),
  after_id: nullable(z.string().min(1)),
  started_early: z.union([z.literal(0), z.literal(1)]),
  kind: ThreadKindSchema,
  title: z.string(),
  title_is_placeholder: z.union([z.literal(0), z.literal(1)]),
  mode: ThreadModeSchema,
  role: ThreadRoleSchema,
  lifecycle: ThreadLifecycleSchema,
  archived: z.union([z.literal(0), z.literal(1)]),
  tags: jsonColumn(TagListSchema),
  suggested_tags: jsonColumn(TagListSchema),
  dismissed_tags: jsonColumn(z.array(TagSchema)),
  run_settings: jsonColumn(RunSettingsSchema),
  brief: nullable(z.string()),
  done_when: jsonColumn(z.array(z.string())),
  worktree_path: nullable(z.string()),
  session_id: nullable(SessionIdSchema),
  message_count: z.number().int().min(0),
  last_turn: nullable(jsonColumn(LastTurnSchema)),
  child_order: z.number().int().min(0),
  owns: jsonColumn(z.array(z.string().min(1))),
  reported_at: nullable(z.number()),
  report_result: ReportResultSchema,
  not_checked: jsonColumn(z.array(z.string())),
  fork_anchor: nullable(z.string()),
  new_task_kind: nullable(NewTaskKindSchema),
  report: nullable(z.string().min(1)),
  pending_completion: nullable(z.string().min(1)),
  completion_dismissed_at: nullable(z.number()),
  created_at: z.number(),
  last_activity_at: z.number(),
});

const DepRowSchema = z.object({
  depends_on: z.string().min(1),
  need: nullable(z.string()),
  kind: z.enum(["all", "one"]),
  state: HandOverStateSchema,
});

const GivenRowSchema = z.object({ depends_on: z.string().min(1), given: z.string() });

function threadFromRow(db: DatabaseSync, raw: unknown): ThreadRecord {
  const row = ThreadRowSchema.parse(raw);
  const deps = db
    .prepare(
      "SELECT depends_on, need, kind, state FROM thread_deps WHERE thread_id = ? ORDER BY position",
    )
    .all(row.id)
    .map((dep) => DepRowSchema.parse(dep));
  const after = row.after_id === null || row.started_early === 1 ? [] : [row.after_id];
  return {
    id: row.id,
    treeId: row.tree_id,
    number: row.number,
    label: row.label,
    parentId: row.parent_id,
    afterId: row.after_id,
    startedEarly: row.started_early === 1,
    kind: row.kind,
    title: row.title,
    hasPlaceholderTitle: row.title_is_placeholder === 1,
    mode: row.mode,
    role: row.role,
    lifecycle: row.lifecycle,
    archived: row.archived === 1,
    tags: row.tags,
    suggestedTags: row.suggested_tags,
    dismissedTags: row.dismissed_tags,
    runSettings: row.run_settings,
    brief: row.brief,
    doneWhen: row.done_when,
    worktreePath: row.worktree_path,
    sessionId: row.session_id,
    messageCount: row.message_count,
    lastTurn: row.last_turn,
    dependsOn: [...after, ...deps.map((dep) => dep.depends_on)],
    needs: Object.fromEntries(
      deps.flatMap(({ depends_on: id, need }) => (need === null ? [] : [[id, need]])),
    ),
    handOvers: Object.fromEntries(
      deps.flatMap(({ depends_on: id, kind, state }) => (kind === "one" ? [[id, state]] : [])),
    ),
    order: row.child_order,
    owns: row.owns,
    reportedAt: row.reported_at,
    reportResult: row.report_result,
    notChecked: row.not_checked,
    forkAnchor: row.fork_anchor,
    newTaskKind: row.new_task_kind,
    report: row.report,
    pendingCompletion: row.pending_completion,
    completionDismissedAt: row.completion_dismissed_at,
    createdAt: row.created_at,
    lastActivityAt: row.last_activity_at,
  };
}

/** Stores what a node waits for besides the node it comes after, which `after_id` says. */
function writeWaits(
  db: DatabaseSync,
  id: ThreadId,
  {
    waits,
    needs,
    handOvers,
  }: { readonly waits: readonly ThreadId[] } & Pick<ThreadRecord, "needs" | "handOvers">,
): void {
  db.prepare(
    `DELETE FROM thread_deps
     WHERE thread_id = ? AND depends_on NOT IN (SELECT value FROM json_each(?))`,
  ).run(id, JSON.stringify(waits));
  // A wait that stays keeps its need.
  const write = db.prepare(
    `INSERT INTO thread_deps (thread_id, depends_on, position, need, kind, state)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (thread_id, depends_on)
       DO UPDATE SET position = excluded.position, need = coalesce(excluded.need, need),
         kind = excluded.kind, state = excluded.state,
         given = CASE WHEN excluded.state = 'handed_over'
           OR (excluded.kind = 'all' AND state <> 'refused') THEN given END`,
  );
  waits.forEach((dep, position) => {
    const state = handOvers[dep];
    const kind = state === undefined ? "all" : "one";
    write.run(id, dep, position, needs[dep] ?? null, kind, state ?? "open");
  });
}

/**
 * What a node waits to be handed after `patch`. Asking again for the same thing keeps what was
 * handed over; asking for something else, or for what was refused, opens the wait again.
 */
export function handOversAfter(
  { needs, handOvers }: Pick<ThreadRecord, "needs" | "handOvers">,
  patch: Pick<ThreadPatch, "needs" | "waitKinds">,
): ThreadRecord["handOvers"] {
  const after = new Map(Object.entries(handOvers));
  for (const [id, kind] of Object.entries(patch.waitKinds ?? {})) {
    const need = patch.needs?.[id];
    const isNew = need !== undefined && need !== needs[id];
    if (kind === "all") after.delete(id);
    else if (isNew || !after.has(id) || after.get(id) === "refused") after.set(id, "open");
  }
  return Object.fromEntries(after);
}

type Links = Pick<ThreadRecord, "afterId" | "startedEarly" | "dependsOn">;

/** The place and waits of a node after `patch`, by the rules of {@link ThreadPatch}. */
export function linksAfter(
  before: Links & Pick<ThreadRecord, "parentId">,
  patch: ThreadPatch,
  isFinished: (id: ThreadId) => boolean,
): Links {
  const isMoved = patch.parentId !== undefined && patch.parentId !== before.parentId;
  const afterId = patch.afterId !== undefined ? patch.afterId : isMoved ? null : before.afterId;
  const isNewPlace = afterId !== before.afterId;
  const others = (patch.dependsOn ?? before.dependsOn).filter(
    (id) =>
      id !== afterId && !(isNewPlace && patch.dependsOn === undefined && id === before.afterId),
  );
  const startedEarly = ((): boolean => {
    if (afterId === null) return false;
    // It asked for that one itself, so it waits for it, whatever its place says.
    const asked = patch.dependsOn ?? (isNewPlace ? before.dependsOn : []);
    if (asked.includes(afterId)) return false;
    if (patch.startedEarly !== undefined) return patch.startedEarly;
    if (isNewPlace) return false;
    if (patch.dependsOn === undefined) return before.startedEarly;
    // There is no wait left to lift.
    return before.startedEarly || !isFinished(afterId);
  })();
  return {
    afterId,
    startedEarly,
    dependsOn: [...(afterId === null || startedEarly ? [] : [afterId]), ...new Set(others)],
  };
}

const PlaceRowSchema = z.object({
  id: z.string(),
  parent_id: nullable(z.string()),
  after_id: nullable(z.string()),
  started_early: z.number(),
  label: z.string(),
  lifecycle: ThreadLifecycleSchema,
});
const WaitRowSchema = z.object({ thread_id: z.string(), depends_on: z.string() });

function readPlaces(db: DatabaseSync, treeId: TreeId) {
  const waits = db
    .prepare(
      `SELECT thread_id, depends_on FROM thread_deps
       JOIN threads ON threads.id = thread_id WHERE tree_id = ? ORDER BY position`,
    )
    .all(treeId)
    .map((row) => WaitRowSchema.parse(row));
  return db
    .prepare(
      `SELECT id, parent_id, after_id, started_early, label, lifecycle
       FROM threads WHERE tree_id = ?`,
    )
    .all(treeId)
    .map((row) => PlaceRowSchema.parse(row))
    .map((node) => ({
      ...node,
      waitsFor: waits.filter((wait) => wait.thread_id === node.id).map((wait) => wait.depends_on),
    }));
}

const isFinishedLifecycle = (lifecycle: ThreadLifecycle | undefined): boolean =>
  lifecycle === "completed" || lifecycle === "dropped";

/**
 * Nodes that came after one of `ids`, which leave their place, come after what that one came
 * after. Run it before they leave. Returns the nodes it changed.
 */
function closeGap(
  db: DatabaseSync,
  { treeId, ids }: { readonly treeId: TreeId; readonly ids: readonly ThreadId[] },
): ThreadId[] {
  const byId = new Map(readPlaces(db, treeId).map((node) => [node.id, node]));
  const leaving = new Set(ids);
  const place = db.prepare("UPDATE threads SET after_id = ?, started_early = ? WHERE id = ?");
  const unwait = db.prepare("DELETE FROM thread_deps WHERE thread_id = ? AND depends_on = ?");
  const waitForOne = db.prepare(
    "SELECT 1 FROM thread_deps WHERE thread_id = ? AND depends_on = ? AND kind = 'one'",
  );
  const followers = [...byId.values()].filter(
    ({ id, after_id: after }) => !leaving.has(id) && after !== null && leaving.has(after),
  );
  for (const node of followers) {
    let after = node.after_id;
    let isEarly = node.started_early === 1;
    const passed = new Set<string>();
    while (after !== null && leaving.has(after) && !passed.has(after)) {
      passed.add(after);
      const above = byId.get(after);
      isEarly ||= above?.started_early === 1;
      after = above?.after_id ?? null;
    }
    if (after !== null && leaving.has(after)) after = null;
    // Behind that one it would wait until all of it is done, and that can be for ever.
    if (after !== null && waitForOne.get(node.id, after) !== undefined) after = null;
    // It asked for that one itself.
    if (after !== null && node.waitsFor.includes(after)) isEarly = false;
    const hasStarted = node.lifecycle !== "draft";
    const isAfterDone = after !== null && isFinishedLifecycle(byId.get(after)?.lifecycle);
    place.run(after, after !== null && (isEarly || (hasStarted && !isAfterDone)) ? 1 : 0, node.id);
    if (after !== null) unwait.run(node.id, after);
  }
  return followers.map(({ id }) => id);
}

/** Gives a new node its ID, once. Its place must be written. */
function giveLabel(db: DatabaseSync, { id, treeId }: Pick<ThreadRecord, "id" | "treeId">): void {
  const write = db.prepare("UPDATE threads SET label = ? WHERE id = ?");
  if (id === treeId) {
    write.run(HEAD_LABEL, id);
    return;
  }
  const nodes = readPlaces(db, treeId);
  const parentId = nodes.find((node) => node.id === id)?.parent_id;
  const leadLabel = nodes.find((node) => node.id === parentId)?.label ?? HEAD_LABEL;
  const rows = rowsOf(
    nodes.map((node) => ({
      id: node.id,
      parentId: node.parent_id,
      afterId: node.after_id,
      waitsFor: node.waitsFor,
    })),
  );
  const prefix = labelPrefix({ leadLabel, row: rows.get(id) ?? 1 });
  const counted = db
    .prepare(
      `INSERT INTO label_letters (tree_id, prefix, used) VALUES (?, ?, 1)
       ON CONFLICT (tree_id, prefix) DO UPDATE SET used = used + 1 RETURNING used`,
    )
    .get(treeId, prefix);
  const { used } = z.object({ used: z.number() }).parse(counted);
  write.run(nodeLabel({ prefix, nth: used }), id);
}

/** Each patch field and its column, without the place and the waits: see `linksAfter`. */
const THREAD_COLUMNS = [
  ["parentId", "parent_id"],
  ["title", "title"],
  ["mode", "mode"],
  ["role", "role"],
  ["lifecycle", "lifecycle"],
  ["archived", "archived"],
  ["tags", "tags"],
  ["suggestedTags", "suggested_tags"],
  ["dismissedTags", "dismissed_tags"],
  ["runSettings", "run_settings"],
  ["brief", "brief"],
  ["doneWhen", "done_when"],
  ["worktreePath", "worktree_path"],
  ["sessionId", "session_id"],
  ["messageCount", "message_count"],
  ["lastTurn", "last_turn"],
  ["owns", "owns"],
  ["reportedAt", "reported_at"],
  ["reportResult", "report_result"],
  ["notChecked", "not_checked"],
  ["report", "report"],
  ["pendingCompletion", "pending_completion"],
  ["completionDismissedAt", "completion_dismissed_at"],
  ["lastActivityAt", "last_activity_at"],
] as const satisfies readonly (readonly [
  Exclude<keyof ThreadPatch, "afterId" | "startedEarly" | "dependsOn" | "needs" | "waitKinds">,
  string,
])[];

/** Booleans as 0/1, lists and objects as JSON text. */
function columnValue(value: string | number | boolean | object | null): SQLInputValue {
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return JSON.stringify(value);
}

export function createThreadRecords({
  store,
  now = Date.now,
  onWork,
}: {
  store: Store;
  now?: () => Ts;
  /** Runs inside the write's transaction, so what it stores commits or rolls back with it. */
  onWork?: ((event: WorkEvent) => void) | undefined;
}): ThreadRecords {
  const { db } = store;
  const listeners = new Set<RecordChangeListener>();
  /** Changes of the open batch, sent once it commits; undefined outside one. */
  let held: RecordChange[] | undefined;
  const emit = (changes: readonly RecordChange[]): void => {
    if (held !== undefined) {
      held.push(...changes);
      return;
    }
    for (const change of changes) for (const listener of listeners) listener(change);
  };

  const getTree = (id: TreeId): TreeRecord | undefined => {
    const row = db.prepare("SELECT * FROM trees WHERE id = ?").get(id);
    return row === undefined ? undefined : TreeRowSchema.parse(row);
  };
  const getThread = (id: ThreadId): ThreadRecord | undefined => {
    const row = db.prepare("SELECT * FROM threads WHERE id = ?").get(id);
    return row === undefined ? undefined : threadFromRow(db, row);
  };
  const mustThread = (id: ThreadId): ThreadRecord => {
    const thread = getThread(id);
    if (thread === undefined) throw new Error(`thread ${id} was not written`);
    return thread;
  };

  /** Its waits first: a wait that became its place must be gone from them. */
  const writeLinks = (
    id: ThreadId,
    {
      links,
      needs = {},
      handOvers,
    }: {
      readonly links: Links;
      readonly needs?: ThreadRecord["needs"] | undefined;
      readonly handOvers: ThreadRecord["handOvers"];
    },
  ): void => {
    const { afterId, startedEarly, dependsOn } = links;
    // Not `getThread`: a new node has no ID yet.
    const isSibling = db.prepare(
      `SELECT 1 FROM threads AS node JOIN threads AS above ON above.parent_id = node.parent_id
       WHERE node.id = ? AND above.id = ? AND above.id <> node.id`,
    );
    if (afterId !== null && isSibling.get(id, afterId) === undefined) {
      throw new Error(`thread ${id} cannot come after ${afterId}: they have different parents`);
    }
    writeWaits(db, id, { waits: dependsOn.filter((dep) => dep !== afterId), needs, handOvers });
    db.prepare("UPDATE threads SET after_id = ?, started_early = ? WHERE id = ?").run(
      afterId,
      startedEarly ? 1 : 0,
      id,
    );
  };

  const insertThread = (thread: NewThread): void => {
    const createdAt = thread.createdAt ?? now();
    db.prepare("UPDATE trees SET last_number = last_number + 1 WHERE id = ?").run(thread.treeId);
    db.prepare(
      `INSERT INTO threads (id, tree_id, parent_id, kind, title, mode, role, lifecycle, tags,
         run_settings, brief, worktree_path, session_id, child_order, owns, created_at,
         last_activity_at, title_is_placeholder, fork_anchor, new_task_kind, done_when,
         was_reopened, was_blocked, number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0,
         (SELECT last_number FROM trees WHERE id = ?))`,
    ).run(
      thread.id,
      thread.treeId,
      thread.parentId,
      thread.kind,
      thread.title,
      thread.mode,
      thread.role ?? defaultRole(thread),
      thread.lifecycle ?? "active",
      JSON.stringify(thread.tags ?? []),
      JSON.stringify(thread.runSettings ?? {}),
      thread.brief ?? null,
      thread.worktreePath ?? null,
      thread.sessionId ?? null,
      thread.order ?? 0,
      JSON.stringify(thread.owns ?? []),
      createdAt,
      createdAt,
      thread.hasPlaceholderTitle === true ? 1 : 0,
      thread.forkAnchor ?? null,
      thread.newTaskKind ?? null,
      JSON.stringify(thread.doneWhen ?? []),
      thread.treeId,
    );
    const { afterId = null, startedEarly = false, dependsOn = [], needs, waitKinds } = thread;
    writeLinks(thread.id, {
      links: {
        afterId,
        startedEarly: afterId !== null && startedEarly,
        dependsOn: [...new Set(dependsOn)],
      },
      needs,
      handOvers: handOversAfter({ needs: {}, handOvers: {} }, { waitKinds }),
    });
    giveLabel(db, thread);
  };

  return {
    createTree({ tree, head }) {
      const createdAt = tree.createdAt ?? now();
      const result = store.transaction(() => {
        db.prepare(
          `INSERT INTO trees (id, harness, project_id, repo_path, base_branch, base_sha, title,
             created_at, driver_id, build_choice)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          head.id,
          tree.harness,
          tree.projectId,
          tree.repo.path,
          tree.repo.baseBranch,
          tree.repo.baseSha,
          tree.title,
          createdAt,
          tree.driverId ?? null,
          tree.buildChoice ?? (head.mode === "build" ? "own_worktree" : null),
        );
        insertThread({
          createdAt,
          ...head,
          treeId: head.id,
          parentId: null,
          kind: "head",
        });
        const written = getTree(head.id);
        if (written === undefined) throw new Error(`tree ${head.id} was not written`);
        return { tree: written, head: mustThread(head.id) };
      });
      emit([
        { kind: "tree", id: result.tree.id },
        { kind: "thread", id: result.head.id },
      ]);
      return result;
    },

    createThread(thread) {
      const written = store.transaction(() => {
        insertThread(thread);
        return mustThread(thread.id);
      });
      emit([{ kind: "thread", id: written.id }]);
      return written;
    },

    getTree,
    getThread,

    listTrees({ projectId, driverId } = {}) {
      const where: string[] = [];
      const params: SQLInputValue[] = [];
      if (projectId !== undefined) {
        where.push("project_id = ?");
        params.push(projectId);
      }
      if (driverId !== undefined) {
        where.push("driver_id = ?");
        params.push(driverId);
      }
      const filter = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
      return db
        .prepare(`SELECT * FROM trees ${filter} ORDER BY created_at, id`)
        .all(...params)
        .map((row) => TreeRowSchema.parse(row));
    },

    threadOfSession(sessionId) {
      const row = db.prepare("SELECT * FROM threads WHERE session_id = ?").get(sessionId);
      return row === undefined ? undefined : threadFromRow(db, row);
    },

    listThreads({ treeId, projectId, archived = false } = {}) {
      const where: string[] = [];
      const params: SQLInputValue[] = [];
      if (treeId !== undefined) {
        where.push("threads.tree_id = ?");
        params.push(treeId);
      }
      if (projectId !== undefined) {
        where.push("trees.project_id = ?");
        params.push(projectId);
      }
      if (!archived) where.push("threads.archived = 0");
      const sql = `SELECT threads.* FROM threads JOIN trees ON trees.id = threads.tree_id
        ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
        ORDER BY threads.created_at, threads.child_order, threads.id`;
      return db
        .prepare(sql)
        .all(...params)
        .map((row) => threadFromRow(db, row));
    },

    updateTree({ id, patch }) {
      const updated = store.transaction(() => {
        const before = getTree(id);
        if (before === undefined) return undefined;
        if (patch.title !== undefined) {
          db.prepare("UPDATE trees SET title = ? WHERE id = ?").run(patch.title, id);
        }
        if (patch.projectId !== undefined) {
          db.prepare("UPDATE trees SET project_id = ? WHERE id = ?").run(patch.projectId, id);
        }
        if (patch.buildChoice !== undefined) {
          db.prepare("UPDATE trees SET build_choice = ? WHERE id = ?").run(patch.buildChoice, id);
        }
        if (patch.splitsUnasked !== undefined) {
          db.prepare("UPDATE trees SET splits_unasked = ? WHERE id = ?").run(
            patch.splitsUnasked ? 1 : 0,
            id,
          );
        }
        if (patch.repoPath !== undefined) {
          db.prepare("UPDATE trees SET repo_path = ? WHERE id = ?").run(patch.repoPath, id);
        }
        if (patch.base !== undefined) {
          db.prepare("UPDATE trees SET base_branch = ?, base_sha = ? WHERE id = ?").run(
            patch.base.baseBranch,
            patch.base.baseSha,
            id,
          );
        }
        if (patch.closed !== undefined) {
          db.prepare(
            "UPDATE trees SET closed_outcome = ?, closed_reason = ?, closed_at = ? WHERE id = ?",
          ).run(
            patch.closed?.outcome ?? null,
            patch.closed?.reason ?? null,
            patch.closed?.at ?? null,
            id,
          );
          if (patch.closed !== null) {
            const event = patch.closed.outcome === "done" ? "completed" : "dropped";
            onWork?.({ threadId: id, event });
          } else if (before.closed !== null) {
            onWork?.({ threadId: id, event: "reopened" });
          }
        }
        return getTree(id);
      });
      if (updated !== undefined) emit([{ kind: "tree", id }]);
      return updated;
    },

    updateThread({ id, patch }) {
      const followers: ThreadId[] = [];
      const updated = store.transaction(() => {
        const before = getThread(id);
        if (before === undefined) return undefined;
        if (patch.parentId !== undefined && patch.parentId !== before.parentId) {
          followers.push(...closeGap(db, { treeId: before.treeId, ids: [id] }));
        }
        for (const [key, column] of THREAD_COLUMNS) {
          const value = patch[key];
          if (value === undefined) continue;
          db.prepare(`UPDATE threads SET ${column} = ? WHERE id = ?`).run(columnValue(value), id);
        }
        if (patch.title !== undefined) {
          db.prepare("UPDATE threads SET title_is_placeholder = 0 WHERE id = ?").run(id);
        }
        // For the tree's metrics. The nodes above a reopened one are active again too, but keep
        // their report: only the node itself was reopened. Null stays null: its past is unknown.
        const isReopened = before.lifecycle === "completed" && patch.lifecycle === "active";
        if (isReopened && patch.reportedAt === null) {
          db.prepare("UPDATE threads SET was_reopened = was_reopened | 1 WHERE id = ?").run(id);
        }
        if (patch.reportResult === "blocked") {
          db.prepare("UPDATE threads SET was_blocked = was_blocked | 1 WHERE id = ?").run(id);
        }
        const linkFields = [
          patch.parentId,
          patch.afterId,
          patch.startedEarly,
          patch.dependsOn,
          patch.needs,
          patch.waitKinds,
        ];
        if (linkFields.some((value) => value !== undefined)) {
          const isFinished = (dep: ThreadId) => isFinishedLifecycle(getThread(dep)?.lifecycle);
          writeLinks(id, {
            links: linksAfter(before, patch, isFinished),
            needs: patch.needs,
            handOvers: handOversAfter(before, patch),
          });
        }
        const event = workEventOf(before.lifecycle, patch.lifecycle ?? before.lifecycle);
        if (event !== undefined) onWork?.({ threadId: id, event });
        return mustThread(id);
      });
      if (updated !== undefined) {
        emit([id, ...followers].map((changed) => ({ kind: "thread" as const, id: changed })));
      }
      return updated;
    },

    setHandOver({ id, from, state, text }) {
      db.prepare(
        `UPDATE thread_deps SET state = ?, given = ?
         WHERE thread_id = ? AND depends_on = ? AND kind = 'one'`,
      ).run(state, text ?? null, id, from);
      emit([{ kind: "thread", id }]);
    },

    handedOverTo(id) {
      return db
        .prepare(
          `SELECT depends_on, given FROM thread_deps
           WHERE thread_id = ? AND state <> 'refused' AND given IS NOT NULL ORDER BY position`,
        )
        .all(id)
        .map((raw) => {
          const row = GivenRowSchema.parse(raw);
          return { from: row.depends_on, text: row.given };
        });
    },

    deleteThreads({ treeId, ids }) {
      const followers: ThreadId[] = [];
      store.transaction(() => {
        if (ids.includes(treeId)) {
          db.prepare("DELETE FROM trees WHERE id = ?").run(treeId);
        } else {
          followers.push(...closeGap(db, { treeId, ids }));
          // One statement: `parent_id` is checked at its end, so the order does not matter.
          db.prepare(
            "DELETE FROM threads WHERE tree_id = ? AND id IN (SELECT value FROM json_each(?))",
          ).run(treeId, JSON.stringify(ids));
        }
      });
      emit([...ids, ...followers].map((id) => ({ kind: "thread" as const, id })));
      emit([{ kind: "tree", id: treeId }]);
    },

    touch: (id) => emit([{ kind: "thread", id }]),

    batch(fn) {
      if (held !== undefined) return fn();
      const changes: RecordChange[] = [];
      held = changes;
      let result;
      try {
        result = store.transaction(fn);
      } finally {
        held = undefined;
      }
      emit(changes);
      return result;
    },

    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
