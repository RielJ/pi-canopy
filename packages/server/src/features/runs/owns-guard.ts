/**
 * Tree workflow U2c (section 5, "`owns` is never a hard block"): a build node that writes into
 * another live node's `owns` gets a warning in the tool result, and the owner gets an
 * `owner-notice` journal entry for its next turn (C3 delivers it). Nothing is blocked.
 *
 * - `write` and `edit` name their path. Bash changes are found by comparing
 *   `git status --porcelain` before and after the call. Only this node writes in its worktree, so
 *   every new change belongs to the call. A second change to a file that was already dirty
 *   shows no new status line and is not reported.
 * - An owner is a live node in the same tree whose plan branch lists `owns`: not this node, and
 *   not one of its ancestors, whose area contains its children's work by design.
 * - A path inside this node's own `owns`, or one no node owns, gets no warning.
 * - U7: a path a live node this node spawned owns was handed over: it warns, even inside `owns`.
 * - A path a parent granted after Launch (`ThreadDoc.ownsGranted`) joins the node's `owns`. When
 *   another live node owns it too, it is shared: a write by either warns the other.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import type { Plan } from "@pi-canopy/shared/threads/plan";
import { ownedPathsOverlap, ownsWithGranted } from "@pi-canopy/shared/threads/plan-structure";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { PlanStore } from "@/features/plans/plan-store";
import { git } from "@/features/threads/repo";
import type { ThreadProjection } from "@/features/threads/views/projection";

/** One owned path of another live node in the tree. */
export type TreeOwner = { readonly ownerId: string; readonly path: string };

/** What a node needs to check its writes: its own `owns`, and the other owners in its tree. */
export type NodeOwns = {
  readonly rootId: string;
  readonly own: readonly string[];
  readonly others: readonly TreeOwner[];
  /**
   * Tree workflow U7: paths this node handed to live nodes it spawned. They leave its `own`, so a
   * write there warns. A planned child's paths stay shared with its parent (FR-P3 nesting).
   */
  readonly handed?: readonly TreeOwner[];
  /**
   * Other owners' paths that overlap a granted path on either side (`ThreadDoc.ownsGranted`).
   * Shared, so a write there warns even inside `own`.
   */
  readonly shared?: readonly TreeOwner[];
};

/** The thread fields {@link nodeOwns} reads; `id` is the thread id. */
export type OwnsNode = { readonly id: string } & Pick<
  ThreadDoc,
  "rootId" | "parentId" | "planId" | "lifecycle" | "archived" | "ownsGranted"
> & { readonly deletedAt?: number | undefined };

/** The reads {@link nodeOwns} needs, so tests pass plain data. */
export type OwnsView = {
  thread(id: string): OwnsNode | undefined;
  /** Every thread whose `rootId` is `rootId`. */
  members(rootId: string): readonly OwnsNode[];
  plan(id: string): Plan | undefined;
};

type OwnsThread = Pick<OwnsNode, "id" | "planId" | "ownsGranted">;

/** The {@link OwnsView} over the live projection and plan store. */
export function ownsViewOf(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  plans: Pick<PlanStore, "get"> | undefined,
): OwnsView {
  return {
    thread: (id) => {
      const found = projection.thread(id);
      return found === undefined ? undefined : { ...found.doc, id: found.id };
    },
    members: (rootId) =>
      projection
        .threads()
        .filter((thread) => thread.doc.rootId === rootId)
        .map((thread) => ({ ...thread.doc, id: thread.id })),
    plan: (id) => plans?.get(id),
  };
}

function isLiveOwner(thread: OwnsNode): boolean {
  return (
    thread.deletedAt === undefined &&
    !thread.archived &&
    (thread.lifecycle === "draft" || thread.lifecycle === "active")
  );
}

/** The `owns` of the launched plan branch that created `thread`. */
function plannedOwns(view: OwnsView, thread: OwnsThread): readonly string[] {
  if (thread.planId === undefined) return [];
  const plan = view.plan(thread.planId);
  if (plan?.state !== "launched") return [];
  const { threadIds } = plan.launched;
  return plan.branches.find((branch) => threadIds[branch.key] === thread.id)?.owns ?? [];
}

/** `thread`'s whole `owns`: its launched plan branch's, then the paths its parent granted. */
export function ownsOf(view: OwnsView, thread: OwnsThread): readonly string[] {
  return ownsWithGranted({ planned: plannedOwns(view, thread), granted: thread.ownsGranted });
}

function overlapsAny(path: string, paths: readonly string[] | undefined): boolean {
  return (paths ?? []).some((other) => ownedPathsOverlap(path, other));
}

/** `threadId`'s own `owns` and the owners its writes are checked against. */
export function nodeOwns(view: OwnsView, threadId: string): NodeOwns | undefined {
  const self = view.thread(threadId);
  if (self === undefined) return undefined;
  const ancestors = new Set<string>();
  for (let id = self.parentId; id !== null && !ancestors.has(id);) {
    ancestors.add(id);
    id = view.thread(id)?.parentId ?? null;
  }
  const owners = view
    .members(self.rootId)
    .filter((member) => member.id !== threadId && !ancestors.has(member.id) && isLiveOwner(member));
  const pathsOf = (member: OwnsNode) =>
    ownsOf(view, member).map((path) => ({ ownerId: member.id, path }));
  const others = owners.flatMap(pathsOf);
  const handed = owners
    .filter(
      (member) => member.planId !== undefined && view.plan(member.planId)?.threadId === threadId,
    )
    .flatMap(pathsOf);
  const own = ownsOf(view, self);
  const granted = ownsWithGranted({ planned: [], granted: self.ownsGranted });
  const shared = owners.flatMap((member) => {
    const theirGrants = ownsWithGranted({ planned: [], granted: member.ownsGranted });
    return pathsOf(member).filter(
      ({ path }) =>
        overlapsAny(path, granted) || (theirGrants.includes(path) && overlapsAny(path, own)),
    );
  });
  return {
    rootId: self.rootId,
    own,
    others,
    ...(handed.length === 0 ? {} : { handed }),
    ...(shared.length === 0 ? {} : { shared }),
  };
}

/**
 * U8: every `owns` path in `rootId`'s tree, Done nodes included, for routing a conflict with base.
 * Skips deleted and archived nodes.
 */
export function treeOwners(view: OwnsView, rootId: string): readonly TreeOwner[] {
  return view
    .members(rootId)
    .filter((member) => member.deletedAt === undefined && !member.archived)
    .flatMap((member) => ownsOf(view, member).map((path) => ({ ownerId: member.id, path })));
}

function inside(path: string, owned: string): boolean {
  return path === owned || path.startsWith(`${owned}/`);
}

/** `path` relative to `worktree` with `/` separators; undefined when it is outside. */
export function repoPath(worktree: string, path: string): string | undefined {
  const rel = relative(worktree, resolve(worktree, path));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return rel.split(sep).join("/");
}

/** One path written into another node's `owns`. */
export type OwnsHit = { readonly path: string; readonly ownerId: string };

/** The paths among `paths` that land in another node's `owns`, one hit per path. */
export function ownsHits(
  owns: Pick<NodeOwns, "own" | "others" | "handed" | "shared">,
  paths: Iterable<string>,
): OwnsHit[] {
  const hits: OwnsHit[] = [];
  for (const path of new Set(paths)) {
    const taker =
      owns.handed?.find((given) => inside(path, given.path)) ??
      owns.shared?.find((other) => inside(path, other.path));
    if (taker !== undefined) {
      hits.push({ path, ownerId: taker.ownerId });
      continue;
    }
    if (owns.own.some((owned) => inside(path, owned))) continue;
    const owner = owns.others.find((other) => inside(path, other.path));
    if (owner !== undefined) hits.push({ path, ownerId: owner.ownerId });
  }
  return hits;
}

/** The tool-result warning for `hits`; `shortId` names each owner. */
export function ownsWarning(hits: readonly OwnsHit[], shortId: (id: string) => string): string {
  const lines = hits.map((hit) => `- ${hit.path}: node ${shortId(hit.ownerId)} owns it`);
  return [
    "Outside your owns. The write went through, and each owner is told at its next turn:",
    ...lines,
    "Expect a merge conflict on these files, or leave them to their owner. If your brief needs " +
      'these files, ask your parent (to: "parent") to add them to your owns with update_node.',
  ].join("\n");
}

export type GitRun = typeof git;

/** Path → its whole status record. */
export type StatusRecords = ReadonlyMap<string, string>;

/** Space-separated fields before the path, per porcelain v2 record type. */
const FIELDS_BEFORE_PATH: Readonly<Record<string, number>> = { "1": 8, "2": 9, u: 10, "?": 1 };

/**
 * Parse `git status --porcelain=v2 -z`. v2 is used because every record starts with its type
 * letter: `git()` trims stdout, which would eat v1's leading space (` M a.ts`). A rename record
 * (`2 …`) is followed by its original path as a separate NUL field, which is skipped.
 */
export function parseStatus(stdout: string): StatusRecords {
  const records = new Map<string, string>();
  const fields = stdout.split("\0");
  for (let i = 0; i < fields.length; i += 1) {
    const record = fields[i] ?? "";
    const type = record.slice(0, 1);
    const before = FIELDS_BEFORE_PATH[type];
    if (type === "2") i += 1;
    if (before === undefined) continue;
    const path = record.split(" ").slice(before).join(" ");
    if (path !== "") records.set(path, record);
  }
  return records;
}

/** The status records of `worktree`, untracked files listed one by one; undefined if git fails. */
export async function statusRecords(
  worktree: string,
  run: GitRun = git,
): Promise<StatusRecords | undefined> {
  const status = await run(worktree, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
  return status.kind === "ok" ? parseStatus(status.stdout) : undefined;
}

/** The paths whose status record is new or different in `after`. */
export function changedPaths(before: StatusRecords, after: StatusRecords): string[] {
  return [...after].filter(([path, record]) => before.get(path) !== record).map(([path]) => path);
}

/** The node and call a check runs for; `key` is unique per tool call. */
export type OwnsCall = {
  readonly key: string;
  readonly threadId: string;
  readonly worktree: string;
};

export type OwnsGuard = {
  /** Before a bash call runs: record the worktree status, when other nodes own paths. */
  beforeBash(call: OwnsCall): Promise<void>;
  /**
   * After a tool call: the warning for its writes into other nodes' `owns`, or undefined. Each
   * hit is also appended as an `owner-notice` for the owner. `path` is a write or edit's path;
   * without it, the paths come from the bash status recorded for `call.key`.
   */
  after(call: OwnsCall & { readonly path?: string }): Promise<string | undefined>;
};

export function createOwnsGuard(deps: {
  readonly owns: (threadId: string) => NodeOwns | undefined;
  readonly shortId: (id: string) => string;
  readonly append: (entry: JournalEntry) => Promise<unknown>;
  readonly now?: () => number;
  readonly run?: GitRun;
}): OwnsGuard {
  const run = deps.run ?? git;
  const now = deps.now ?? Date.now;
  // Status before each bash call that may need it. A call that never reaches `after` (a crash,
  // a restart) leaves one small entry; the map is bounded so that cannot grow without end.
  const before = new Map<string, StatusRecords>();
  const MAX_PENDING = 64;

  async function writtenPaths(call: OwnsCall & { readonly path?: string }): Promise<string[]> {
    if (call.path !== undefined) {
      const path = repoPath(call.worktree, call.path);
      return path === undefined ? [] : [path];
    }
    const start = before.get(call.key);
    if (start === undefined) return [];
    before.delete(call.key);
    const end = await statusRecords(call.worktree, run);
    return end === undefined ? [] : changedPaths(start, end);
  }

  return {
    async beforeBash(call) {
      const owns = deps.owns(call.threadId);
      if (owns === undefined || owns.others.length === 0) return;
      const status = await statusRecords(call.worktree, run);
      if (status === undefined) return;
      if (before.size >= MAX_PENDING) before.delete(before.keys().next().value ?? "");
      before.set(call.key, status);
    },
    async after(call) {
      const paths = await writtenPaths(call);
      if (paths.length === 0) return undefined;
      const owns = deps.owns(call.threadId);
      if (owns === undefined) return undefined;
      const hits = ownsHits(owns, paths);
      if (hits.length === 0) return undefined;
      const writer = deps.shortId(call.threadId);
      await Promise.all(
        hits.map((hit) =>
          deps.append({
            id: `owner-notice/${call.key}/${hit.path}`,
            rootId: owns.rootId,
            nodeId: call.threadId,
            at: now(),
            type: "owner-notice",
            path: hit.path,
            ownerId: hit.ownerId,
            text: `Node ${writer} changed ${hit.path} (your owns).`,
          }),
        ),
      );
      return ownsWarning(hits, deps.shortId);
    },
  };
}
