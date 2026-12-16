/**
 * Tree milestones in the driver chat (multi-tree Grow FR-M1 to FR-M3). When one of a driver's
 * trees launches, starts after waiting, turns Done, merges or closes, the driver's conversation
 * gets a `canopy.tree_milestone` entry: a model message the driver reads on its next turn, and data
 * the web shows as a row. It is a `write`: it never starts a run.
 *
 * One watcher per feed compares each feature root with what it saw last and writes the new events.
 * It records what it finds at boot without writing, so trees from before a restart repeat nothing.
 * Thread trees feed it from the threads projection; pi trees from their docs
 * (`pi-trees/milestones/pi-milestones.ts`).
 * The release watcher writes `blocked` and `release_failed`, which are not fields of the root.
 * Each entry's request id is `milestone:<rootId>:<event>`, so a repeat adds nothing.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, SubmissionDraft } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  TREE_MILESTONE_ENTRY_KIND,
  type TreeMilestoneEntryData,
  type TreeMilestoneEvent,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { Logger } from "pino";
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";
import type { ThreadProjection } from "@/features/threads/views/projection";

type Blocker = { readonly rootId: string; readonly title: string };

export type MilestoneInput = {
  readonly rootId: string;
  readonly event: TreeMilestoneEvent;
  /** `waiting` and `blocked`: the trees in question. */
  readonly blockers?: readonly Blocker[];
  /** `release_failed`: why. */
  readonly reason?: string;
};

function quoted(blockers: readonly Blocker[] | undefined): string {
  return (blockers ?? []).map((blocker) => `"${blocker.title}"`).join(", ");
}

/** The sentence the driver reads and the web shows. */
export function milestoneText(title: string, input: MilestoneInput): string {
  const tree = `Tree "${title}"`;
  switch (input.event) {
    case "launched":
      return `${tree} launched.`;
    case "waiting":
      return `${tree} launched. It waits for ${quoted(input.blockers)} to merge, then starts from the base branch.`;
    case "released":
      return `${tree} started: every tree it waited for has merged.`;
    case "done":
      return `${tree} is done. Merge into base waits for the user.`;
    case "merged":
      return `${tree} merged into its base branch.`;
    case "closed":
      return `${tree} was closed.`;
    case "blocked":
      return `${tree} cannot start: ${quoted(input.blockers)} was closed and will never merge. Propose a new tree for that work, or the user can close this one.`;
    case "release_failed":
      return `${tree} did not start: ${input.reason ?? "its branch could not be moved"}. The user must resolve it.`;
  }
}

/** The driver conversation entry for one milestone (FR-M2). */
export function milestoneDraft(
  title: string,
  input: MilestoneInput,
  now: number,
): SubmissionDraft & { type: "write" } {
  const text = milestoneText(title, input);
  const data: TreeMilestoneEntryData = {
    rootId: input.rootId,
    title,
    event: input.event,
    text,
    ...(input.blockers === undefined ? {} : { blockers: [...input.blockers] }),
  };
  return {
    type: "write",
    requestId: `milestone:${input.rootId}:${input.event}`,
    entry: {
      kind: TREE_MILESTONE_ENTRY_KIND,
      model: [{ role: "user", content: `[Tree milestone] ${text}`, timestamp: now }],
      data,
    },
  };
}

export type AppendMilestone = (input: MilestoneInput) => Promise<void>;

/** The tree a milestone is about: its title and the driver whose chat gets it. */
export type MilestoneTree = { readonly title: string; readonly driverId: string };

/** A thread tree's title and driver, from its HEAD's doc. */
function threadTree(
  projection: Pick<ThreadProjection, "thread">,
  rootId: string,
): MilestoneTree | undefined {
  const doc = projection.thread(rootId)?.doc;
  if (doc?.featureOf === undefined) return undefined;
  return { title: doc.title, driverId: doc.featureOf };
}

/**
 * Writes one milestone into the driver conversation of the tree `input.rootId`. `tree` names the
 * tree's title and driver; by default the thread tree's HEAD doc does.
 */
export function milestoneWriter({
  harness,
  projection,
  context,
  now = Date.now,
  tree = (rootId) => threadTree(projection, rootId),
}: {
  harness: Pick<Harness, "commit" | "conversation">;
  projection: Pick<ThreadProjection, "thread">;
  context: Context;
  now?: () => number;
  tree?: (rootId: string) => MilestoneTree | undefined;
}): AppendMilestone {
  return async (input) => {
    const found = tree(input.rootId);
    if (found === undefined) return;
    const driver = projection.thread(found.driverId);
    if (driver === undefined || driver.doc.deletedAt !== undefined) return;
    const conversation = await harness.conversation(driver.conversationId, context);
    if (conversation === undefined) return;
    const draft = milestoneDraft(found.title, input, now());
    await harness.commit(async (tx) => {
      await conversation.submit(tx, draft);
    }, context);
  };
}

/** Every event `doc` shows now, in the order they happen. */
function shownEvents(doc: ThreadDoc): TreeMilestoneEvent[] {
  const events: TreeMilestoneEvent[] = [];
  events.push((doc.waitsOn?.length ?? 0) > 0 ? "waiting" : "launched");
  if (doc.released !== undefined) events.push("released");
  if (doc.featureDone !== undefined) events.push("done");
  if (doc.mergeState === "merged") events.push("merged");
  if (doc.closed !== undefined) events.push("closed");
  return events;
}

const LAUNCH_EVENTS: ReadonlySet<TreeMilestoneEvent> = new Set(["launched", "waiting"]);

/** The events of `shown` not written yet. A tree launches once, waiting or not. */
export function unseenEvents(
  shown: readonly TreeMilestoneEvent[],
  seen: ReadonlySet<TreeMilestoneEvent>,
): TreeMilestoneEvent[] {
  const launched = seen.has("launched") || seen.has("waiting");
  return shown.filter((event) => !seen.has(event) && !(launched && LAUNCH_EVENTS.has(event)));
}

/** The events of `doc` the watcher writes, given which it saw before. */
export function newEvents(
  doc: ThreadDoc,
  seen: ReadonlySet<TreeMilestoneEvent>,
): TreeMilestoneEvent[] {
  return unseenEvents(shownEvents(doc), seen);
}

/** One tree as the watcher sees it: the events it shows now. */
export type MilestoneRoot = {
  readonly id: string;
  readonly events: readonly TreeMilestoneEvent[];
  /** `waiting`: the trees it waits for. */
  readonly blockers?: () => Blocker[];
};

/** Where the watcher reads trees from: thread trees, or pi trees. */
export type MilestoneFeed = {
  ready(): Promise<void>;
  /** The feature trees that have a driver, and not deleted. */
  roots(): readonly MilestoneRoot[];
  subscribe(listener: () => void): () => void;
};

/** The projection reads the watcher needs, so a test can pass plain rows. */
export type MilestoneProjection = {
  ready(): Promise<void>;
  thread(id: string): { readonly id: string; readonly doc: ThreadDoc } | undefined;
  threads(): readonly { readonly id: string; readonly doc: ThreadDoc }[];
  subscribe(listener: () => void): () => void;
};

/** Thread trees: feature roots of a driver, read from the threads projection. */
function projectionFeed(projection: MilestoneProjection): MilestoneFeed {
  function blockersOf(doc: ThreadDoc): Blocker[] {
    return (doc.waitsOn ?? []).map((rootId) => ({
      rootId,
      title: projection.thread(rootId)?.doc.title ?? rootId,
    }));
  }
  return {
    ready: () => projection.ready(),
    subscribe: (listener) => projection.subscribe(listener),
    roots: () =>
      projection
        .threads()
        .filter(
          ({ doc }) =>
            isFeatureRoot(doc) && doc.featureOf !== undefined && doc.deletedAt === undefined,
        )
        .map(({ id, doc }) => ({ id, events: shownEvents(doc), blockers: () => blockersOf(doc) })),
  };
}

export function watchMilestones({
  projection,
  append,
  log,
}: {
  projection: MilestoneProjection;
  append: AppendMilestone;
  log: Pick<Logger, "error">;
}): { stop(): void; settled(): Promise<void> } {
  return watchMilestoneFeed({ feed: projectionFeed(projection), append, log });
}

/**
 * Writes each tree's new events. It records what it finds at boot without writing, so trees from
 * before a restart repeat nothing.
 */
export function watchMilestoneFeed({
  feed,
  append,
  log,
}: {
  feed: MilestoneFeed;
  append: AppendMilestone;
  log: Pick<Logger, "error">;
}): { stop(): void; settled(): Promise<void> } {
  let stopped = false;
  let booted = false;
  let passQueued = false;
  let pass: Promise<void> = Promise.resolve();
  const seen = new Map<string, Set<TreeMilestoneEvent>>();

  async function runPass(): Promise<void> {
    for (const root of feed.roots()) {
      if (stopped) return;
      if (!booted) {
        seen.set(root.id, new Set(root.events));
        continue;
      }
      const events = seen.get(root.id) ?? new Set<TreeMilestoneEvent>();
      seen.set(root.id, events);
      for (const event of unseenEvents(root.events, events)) {
        events.add(event);
        try {
          await append({
            rootId: root.id,
            event,
            ...(event === "waiting" ? { blockers: root.blockers?.() ?? [] } : {}),
          });
        } catch (err: unknown) {
          log.error({ err, rootId: root.id, event }, "tree milestone not written");
        }
      }
    }
    booted = true;
  }

  function schedule(): void {
    if (stopped || passQueued) return;
    passQueued = true;
    pass = pass.then(async () => {
      passQueued = false;
      if (!stopped) await runPass();
    });
  }

  const unsubscribe = feed.subscribe(() => schedule());
  pass = feed.ready().then(() => runPass());

  return {
    stop() {
      stopped = true;
      unsubscribe();
    },
    async settled() {
      await pass;
    },
  };
}
