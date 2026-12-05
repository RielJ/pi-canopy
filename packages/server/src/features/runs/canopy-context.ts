/**
 * The `canopy.context` system prompt section (FR-19): where the agent is in the thread graph.
 *
 * It shows the root (title, repo, base commit), the lineage titles, the thread's kind, mode and
 * brief, and (M2) the fork-group siblings with their statuses and summaries
 * ({@link siblingsFromProjection}). For a build thread (M4.2) it adds the worktree path, the
 * branch and the start commit, and says what the run's tools may do: the `canopy` extension's
 * read-only discuss tools, or the build extension's coding tools ({@link ContextTools}).
 *
 * Byte stability: Durable re-sends a section only when its rendered text changes
 * (`PromptInput.shown`, pi-durable `dist/harness/types.d.ts:396-418`; the section patches in
 * `dist/harness/prompt.js`), and a changed system prompt breaks the provider's cache prefix. The
 * text therefore holds only values that change on a user action (a rename, a mode switch), never
 * clocks, counts, or run state. Siblings' statuses therefore come from their lifecycle (Draft,
 * Active, Done, Dropped), which changes a few times per branch, never from run state.
 *
 * Short ids (W12.5): every thread the section names (itself, the root, the lineage, the
 * dependencies, the siblings) carries `thread:<short id>`, the in-app link target (spec §8.x item 5),
 * so the agent can link it. A short id lengthens only when a new thread shares its prefix, which
 * changes the text; that is rare and expected.
 *
 * Own source (W13.7, tree-roles FR-P1): when the root's repository is pi-canopy itself (its
 * `package.json` is named `pi-canopy`), the section says so. Its AGENTS.md reaches the model
 * through `project_context`.
 *
 * Improve drivers (FR-I2) are standalone discussions: the section names neither the Improve HEAD
 * as their root nor a lineage or siblings. It says this is an Improve discussion on the project's
 * repository and, once launched, names the feature root ({@link CanopyContextInput.driver}).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";
import type { Note } from "@pi-canopy/shared/journal/journal";
import { noteText } from "@pi-canopy/shared/journal/recall";
import { readNote } from "@/features/journal/journal-store";
import type { Context } from "@earendil-works/chord/context";
import { type DocumentReader, type PromptSection, section } from "@earendil-works/pi-durable";
import type { HandoffBar } from "@pi-canopy/shared/threads/handoff";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { agentRole, isHeadLed, leadsTree, threadRole } from "@pi-canopy/shared/threads/thread-role";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { git } from "@/features/threads/repo";
import { liveShortIds, shortIdOf } from "@/features/threads/views/short-ids";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { planBranchOf } from "@/features/plans/plan-docs";
import { discussSource } from "./tools/discuss-source";

/**
 * The spec calls this section `canopy.context`, but Durable section keys must match
 * `/^[a-z][a-z0-9_-]*$/` (harness/registry.ts), so the key uses `_` instead of `.`.
 */
export const CANOPY_CONTEXT_SECTION_KEY = "canopy_context";

/** A fork-group sibling as the section shows it. */
export type CanopyContextSibling = {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly summary: string | null;
};

/** Which tool set the conversation has: the discuss tools or the build coding tools. */
export type ContextTools = "discuss" | "build";

/**
 * A `dependsOn` thread (FR-W1). `changedFiles` is set for a Done build blocker: what its branch
 * changed, so the waiter knows where to look.
 */
export type ContextDependency = ContextThread & {
  readonly changedFiles?: readonly string[];
  /** Tree workflow C3: the note a Done blocker stored with `finish`; it replaces the summary. */
  readonly note?: Note;
};

/** Most changed files a handoff line lists before "and N more". */
export const MAX_HANDOFF_FILES = 40;

/** A thread the section names, with its id. */
export type ContextThread = {
  readonly id: string;
  readonly doc: ThreadDoc;
};

/** What the section reads from the thread graph besides `canopy.threads` documents. */
export type ThreadGraph = {
  /** The fork-group siblings of a thread, in group order. */
  siblings(threadId: string, thread: ThreadDoc): readonly CanopyContextSibling[];
  /** The short id of a thread (W12.5); the id itself when it has none. */
  shortId(id: string): string;
  /**
   * Thread-structure FR-W1: the files a build changed between two commits, sorted; undefined
   * when git cannot tell. Absent: dependencies show no changed files.
   */
  changedFiles?(input: {
    readonly repoPath: string;
    readonly from: string;
    readonly to: string;
  }): Promise<readonly string[] | undefined>;
  /** C5a: the live nodes of the thread's tree, the thread itself left out. Absent: no roster. */
  roster?(threadId: string): readonly RosterEntry[];
  /** FR-P1: whether the repository at `repoPath` is pi-canopy's own source. Absent: never. */
  ownSource?(repoPath: string): Promise<boolean>;
};

/** One node of the tree roster (tree workflow C5a): the names `ask` and `send` take. */
export type RosterEntry = {
  readonly id: string;
  readonly title: string;
  /** The paths its plan branch owns; empty for a node no plan created. */
  readonly owns: readonly string[];
  /**
   * Multi-tree Grow FR-X4. Absent: a node of the thread's own tree. `driver`: the HEAD's driver.
   * `tree`: the HEAD of another of the driver's trees.
   */
  readonly scope?: "driver" | "tree";
  /** `tree` only: the titles of the trees it waits for. */
  readonly waitsOn?: readonly string[];
};

/** No siblings, and every thread's short id is its id. */
export const EMPTY_THREAD_GRAPH: ThreadGraph = { siblings: () => [], shortId: (id) => id };

export type CanopyContextInput = {
  readonly thread: ContextThread;
  /** Default `discuss`. */
  readonly tools?: ContextTools;
  /** Root first, the thread's parent last; empty for a root. */
  readonly lineage: readonly ContextThread[];
  /** The thread's `dependsOn`, in its order; unreadable ones left out. */
  readonly dependencies?: readonly ContextDependency[];
  readonly siblings: readonly CanopyContextSibling[];
  /** C5a: the other nodes of a HEAD-led tree. */
  readonly roster?: readonly RosterEntry[];
  /** Default: every thread's short id is its id. */
  readonly shortId?: (id: string) => string;
  /** FR-P1: set when the root's repository is pi-canopy's own source. */
  readonly ownSource?: true;
  /** FR-P6: set when the node's plan branch has accept commands for `finish` to run. */
  readonly accept?: true;
  /**
   * FR-I2: set when the thread is an Improve driver. The lineage's root only supplies the
   * repository; the root, lineage and sibling lines are left out.
   */
  readonly driver?: { readonly featureRoot: ContextThread | undefined };
};

const MAX_LINEAGE = 32;

/** Discuss tools reach outside the repository only through folders the user approved. */
const OUTSIDE_READS_LINE =
  "A path starting with / or ~/ reaches outside the repository (read, ls, grep, rg in run) once " +
  "the user approves its folder; until then the call asks them and you wait. Secret paths (keys, " +
  ".env files, credentials, ~/.ssh, session logs) are always refused.";

/**
 * How to shape a turn. The chat's outline lists only the reply that ends a turn and its markdown
 * headings (FR-31), so its first line and headings are what the user navigates by.
 */
const REPLY_LINE =
  "Link a thread as [title](thread:<short id>). End each turn with a reply whose first line " +
  "answers the question or states the outcome; give each topic its own ## heading named for it " +
  '("Auth token expiry", not "Details"). Between tool calls, write a short note or nothing.';

/** What the discuss `run` tool runs, and that checks are for verifying work in place. */
const RUN_LINE =
  "run executes commands in a scratch checkout of that commit. git reads, rg and the repository's " +
  "check scripts (test, typecheck, lint, ci) run at once; other commands wait for the user's " +
  "approval. Verify work with the check scripts yourself instead of proposing a thread to do it. " +
  "Tools from enabled pi extensions run in the same checkout.";

/** What a non-build thread's discuss tools see. */
function discussWhere(
  thread: ContextThread,
  root: ContextThread,
  parent: ContextThread | undefined,
): string {
  const source = discussSource({ thread: thread.doc, root: root.doc, parent: parent?.doc });
  if (source.kind === "parent_build")
    return `branch ${source.branch} of your parent build node at its latest commit, with all of its work`;
  if (source.kind === "feature")
    return `the feature branch ${source.branch} at its latest commit, with every node merged into it so far`;
  return source.branch === undefined
    ? "the repository at the base commit"
    : `the base branch ${source.branch} at its latest commit`;
}

/** The mode line: what this run's tools may do, and where. */
function modeLine(input: {
  readonly thread: ContextThread;
  readonly root: ContextThread;
  readonly parent: ContextThread | undefined;
  readonly tools: ContextTools;
  readonly accept: boolean;
}): string {
  const { thread, root, parent, tools } = input;
  const build = thread.doc.build;
  if (tools === "build") {
    const where =
      build === undefined
        ? "the build worktree"
        : `the build worktree ${build.worktree} (branch ${build.branch}, started from ${build.startSha})`;
    return (
      `Mode: build. read, write, edit and bash work in ${where}, the working directory. ` +
      "Commit on the build branch as you go, with descriptive messages; finish commits anything " +
      "left. Never push. Stay on your branch: switching or deleting branches and git worktree are " +
      "refused. Changing " +
      "remotes, moving another branch and writing outside the worktree wait for the user's " +
      "approval; if they deny it, continue another way. Run the tests that cover your change, plus typecheck and lint for " +
      "the files you touched. Run tests with run_check, one command per call; bash refuses " +
      "test runners. run_check uses the shared pi-check ledger, so an unchanged passing check may be reused. " +
      "Accept reused evidence unless you specifically need a fresh run; then pass force: true. Never rerun passing tests to look for flakiness; run the whole " +
      "suite only when asked. When the work is committed and checked, call finish once with your " +
      "note: what you built, the interfaces other nodes may use, your decisions, the gaps you " +
      "left, and how to verify it." +
      // Tree-roles FR-P6: only a node whose plan branch has accept commands runs them.
      (input.accept === true
        ? " finish runs your plan's accept commands; if one fails, fix it, commit, and call " +
          "finish again."
        : "") +
      // A `feature_build` node: the root building in place has no tree branch of its own to merge.
      (thread.id !== root.id && isFeatureRoot(root.doc)
        ? " In this feature tree, finish first merges the tree branch's latest commit into " +
          "your branch. If that conflicts, resolve the files it names, commit, and call finish again. " +
          "To get code another node landed before then, call tree_sync."
        : "")
    );
  }
  if (build !== undefined) {
    return (
      `Mode: discuss. Your tools change nothing. read, ls and grep see branch ${build.branch} at ` +
      `its latest commit; uncommitted changes in the build worktree are not visible. ${RUN_LINE} ` +
      "To continue the build, the user sends their message with Build, not Send. " +
      OUTSIDE_READS_LINE
    );
  }
  return (
    `Mode: discuss. Your tools change nothing. read, ls and grep see ${discussWhere(thread, root, parent)}. ` +
    `${RUN_LINE} ${OUTSIDE_READS_LINE}`
  );
}

/** Pure: the section text for one thread. */
export function renderCanopyContext(input: CanopyContextInput): string {
  const { thread, lineage, driver } = input;
  const siblings = driver === undefined ? input.siblings : [];
  const shortId = input.shortId ?? ((id: string) => id);
  const ref = (id: string): string => `thread:${shortId(id)}`;
  const named = ({ id, doc }: ContextThread): string => `"${doc.title}" (${ref(id)})`;
  const root = lineage[0] ?? thread;
  const repo = root.doc.repo;
  // An Improve discussion reads the base branch as it is now; the root's `baseSha` is from when
  // the Improve project was made and goes stale as the branch moves. A build thread's worktree
  // starts at `baseSha`, so there it is the commit that matters.
  const where =
    repo === undefined
      ? ""
      : driver !== undefined
        ? `repository ${repo.path}, base branch ${repo.baseBranch} at its latest commit`
        : `repository ${repo.path}, base branch ${repo.baseBranch} at ${repo.baseSha}`;
  const lines: string[] = [];
  if (driver !== undefined) {
    lines.push(
      `Thread ${named(thread)}: an Improve discussion${where === "" ? "" : ` on ${where}`}.`,
    );
    lines.push(
      driver.featureRoot === undefined
        ? "Not launched yet: no feature root exists."
        : `Feature root: ${named(driver.featureRoot)}.`,
    );
  } else {
    const role = lineage.length === 0 && isHeadLed(root.doc) ? ", the HEAD of this feature" : "";
    lines.push(`Thread ${named(thread)}${role}.${where === "" ? "" : ` ${upper(where)}.`}`);
    if (lineage.length > 0) lines.push(`Lineage: ${[...lineage, thread].map(named).join(" > ")}.`);
  }
  if (input.ownSource !== undefined) lines.push("This repository is pi-canopy's own source code.");
  if (thread.doc.brief !== null) lines.push(`Brief: ${thread.doc.brief}`);
  const bar = featureBar(root, thread, lineage.length);
  if (bar !== undefined) {
    lines.push(`Feature goal: ${bar.goal}`);
    lines.push(`Feature acceptance bar: ${bar.acceptanceBar}`);
  }
  // The lineage holds every ancestor, which is all `threadRole` looks up.
  const lookup = (id: string) => [...lineage, thread].find((t) => t.id === id)?.doc;
  const role = threadRole(thread.doc, lookup);
  lines.push(...escalationLines(root, thread, lineage.length, leadsTree(role)));
  const roster = input.roster ?? [];
  const own = roster.filter((entry) => entry.scope === undefined);
  if (driver === undefined && isHeadLed(root.doc)) {
    lines.push(...rosterLines(own, ref));
    if (lineage.length === 0 && own.length > 0) lines.push(HEAD_FEEDBACK_LINE);
  }
  lines.push(...treeLines(roster, ref, driver !== undefined));
  const dependencies = input.dependencies ?? [];
  if (dependencies.length > 0) {
    const listed = dependencies.map(
      ({ id, doc }) => `"${doc.title}" (${ref(id)}, ${siblingStatus(doc)})`,
    );
    lines.push(`Depends on: ${listed.join(", ")}.`);
    for (const dependency of dependencies) lines.push(...handoffLines(dependency));
  }
  if (siblings.length > 0) {
    lines.push("Fork-group siblings:");
    for (const sibling of siblings) {
      const summary = sibling.summary === null ? "" : ` — ${sibling.summary}`;
      lines.push(`- "${sibling.title}" (${ref(sibling.id)}, ${sibling.status})${summary}`);
    }
  }
  const tools = input.tools ?? "discuss";
  lines.push(
    modeLine({ thread, root, parent: lineage.at(-1), tools, accept: input.accept === true }),
  );
  // Tree-roles FR-P8: the same rule that adds the discuss-edit extension (FR-DE1, FR-DE10).
  if (tools === "discuss" && agentRole(thread.doc, lookup).edits) lines.push(DISCUSS_EDIT_LINE);
  lines.push(REPLY_LINE);
  return lines.join("\n");
}

/** Tree-roles FR-P8: what a Discuss node may change itself, and when to hand off. */
const DISCUSS_EDIT_LINE =
  "You may make a small fix directly with write, edit and bash; it lands when your turn ends, " +
  "after the quick checks. Propose a Build node for bigger work.";

/**
 * Tree workflow U7: feedback the user sends the HEAD costs this one call, which routes it. Feedback
 * typed into a node's own chat reaches that node with no routing.
 */
const HEAD_FEEDBACK_LINE =
  "When the user gives feedback on the nodes' work, split it by the paths each node owns and " +
  "send each part to its owner. Keep a part only when no node owns it.";

/** The roster lists names and owns only: a status here would change the prompt every turn. */
const MAX_ROSTER = 40;

function rosterLines(roster: readonly RosterEntry[], ref: (id: string) => string): string[] {
  if (roster.length === 0) return [];
  const shown = roster.slice(0, MAX_ROSTER).map(({ id, title, owns }) => {
    const owned = owns.length === 0 ? "" : `, owns ${owns.join(", ")}`;
    return `- "${title}" (${ref(id)}${owned})`;
  });
  const more = roster.length - shown.length;
  return [
    "Tree roster (ask and send take these ids):",
    ...shown,
    ...(more > 0 ? [`- and ${more} more; tree_recall finds them.`] : []),
  ];
}

/**
 * Multi-tree Grow FR-X4: a HEAD's driver and the driver's other trees, or a driver's trees. Names
 * and waits only, like the roster, so the prompt stays the same from turn to turn.
 */
function treeLines(
  roster: readonly RosterEntry[],
  ref: (id: string) => string,
  isDriver: boolean,
): string[] {
  const lines: string[] = [];
  const lead = roster.find((entry) => entry.scope === "driver");
  if (lead !== undefined) {
    lines.push(
      `Your driver: "${lead.title}". Reach it with to: "driver": send to report, ask when you need a decision.`,
    );
  }
  const trees = roster.filter((entry) => entry.scope === "tree");
  if (trees.length === 0) return lines;
  lines.push(
    isDriver
      ? "Your trees (send and reply reach their HEADs by these ids):"
      : "Related trees of your driver (send and ask reach their HEADs, not their nodes):",
  );
  for (const tree of trees.slice(0, MAX_ROSTER)) {
    const waits = tree.waitsOn ?? [];
    const waiting =
      waits.length === 0 ? "" : `, waits for ${waits.map((t) => `"${t}"`).join(", ")}`;
    lines.push(`- "${tree.title}" (${ref(tree.id)}${waiting})`);
  }
  return lines;
}

function upper(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/**
 * Thread-structure FR-H3: a Discuss node of a head-led feature (a sub-head) sees the handoff doc's
 * goal and acceptance bar next to its own brief, which is its area's part of the node tree. The
 * HEAD has the whole doc as its first entry, and build nodes work from their briefs.
 */
function featureBar(
  root: ContextThread,
  thread: ContextThread,
  depth: number,
): HandoffBar | undefined {
  if (depth === 0 || thread.doc.mode !== "discuss" || !isHeadLed(root.doc)) return undefined;
  return root.doc.handoff;
}

/**
 * Thread-structure FR-E1, FR-E2: how a node of a HEAD-led feature routes its questions, and the
 * topics its plan sends to the user. The HEAD has no parent; it asks the user. The tools' own
 * descriptions carry the details (reopen limits, merge preconditions).
 */
function escalationLines(
  root: ContextThread,
  thread: ContextThread,
  depth: number,
  leads: boolean,
): string[] {
  if (!isHeadLed(root.doc)) return [];
  // Tree-roles I11: a feature launched from a UI card has no handoff doc, so no acceptance bar;
  // its nodes are judged against their briefs instead.
  const barred = root.doc.handoff !== undefined;
  const lines: string[] = [];
  if (depth > 0) {
    lines.push(
      'Questions: check tree_recall first, then ask({ to, kind, question }). to: "parent" (it ' +
        "holds the feature plan), a node of this tree, { ownerOf: <path> } for the node that owns " +
        'a file, or "you" for the user. Scope or acceptance-bar changes, credentials and actions ' +
        "outside the repository go to the user (kind product, secret or permission). To tell a " +
        "node something without waiting, use send.",
    );
    const notes = thread.doc.askUser ?? [];
    if (notes.length > 0) lines.push(`Ask the user (to: "you") about: ${notes.join("; ")}.`);
  }
  // Tree-roles FR-P7 (I32): ask_user sits beside ask here; questions route through ask (FR-E1).
  lines.push(
    "Use ask for questions to the tree. Use ask_user only for a question the user must answer.",
  );
  lines.push(
    "A question from another node arrives as [Question from ..., ask id ...]: answer it with " +
      "reply({ askId, answer }), from what you know or have read.",
  );
  // Tree-roles I22: only the HEAD and sub-heads judge children and edit the plan; a helper (a
  // manual fork or side quest) is not offered those tools.
  if (leads) {
    const up =
      depth === 0 ? 'the user (ask with to: "you")' : 'your parent (ask with to: "parent")';
    lines.push(
      "When the feature plan does not cover a child's question, ask " +
        `${up} first, quoting the question and naming the child.`,
    );
    lines.push(
      "When a Build child under you finishes, judge it against " +
        `${barred ? "the acceptance bar" : "its brief"}; if it falls short, call reopen_child ` +
        "with a tag and the feedback it needs.",
    );
    lines.push(
      "When the plan below you changes, edit it: list_nodes, then remove_node, move_node or " +
        "update_node. Remove drops a node's whole subtree; move a child out first to keep it.",
    );
    lines.push(
      "When a Build child needs files outside its owns, add them with update_node({ threadId, " +
        "owns }). Do not remove it and propose a new node for the same work: a path another node " +
        "owns becomes shared, and a write by either warns the other.",
    );
  }
  if (depth === 0) {
    lines.push(
      "You decide when the feature is done: once its results meet " +
        `${barred ? "the acceptance bar" : "your brief"}, call mark_feature_done with the ` +
        "feature summary. Merge only when the user asks (merge_feature).",
    );
  }
  return lines;
}

/**
 * FR-W1: what a Done blocker hands its waiter: its branch, the files it changed and its summary.
 * Empty for a blocker that is not Done. Stable once the blocker is Done, so the text stays cached.
 */
export function handoffLines({ doc, changedFiles, note }: ContextDependency): string[] {
  if (doc.deletedAt !== undefined || doc.lifecycle !== "completed") return [];
  const lines = [`Handoff from "${doc.title}":`];
  if (doc.build !== undefined) {
    const head = doc.build.headSha === undefined ? "" : ` at ${doc.build.headSha}`;
    lines.push(`- Branch: ${doc.build.branch}${head}.`);
  }
  if (changedFiles !== undefined && changedFiles.length > 0) {
    const shown = changedFiles.slice(0, MAX_HANDOFF_FILES);
    const more = changedFiles.length - shown.length;
    lines.push(`- Changed files: ${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`);
  }
  if (note !== undefined) {
    lines.push(`- Note: ${noteText(note).split("\n").join("\n  ")}`);
  } else if (doc.summary !== null) {
    lines.push(`- Summary: ${doc.summary}`);
  }
  return lines.length === 1 ? [] : lines;
}

/** A sibling's status as the section shows it: its lifecycle, so it changes rarely. */
export function siblingStatus(doc: ThreadDoc): string {
  if (doc.deletedAt !== undefined) return "Deleted";
  switch (doc.lifecycle) {
    case "draft":
      return "Draft";
    case "active":
      return "Active";
    case "completed":
      return "Done";
    case "dropped":
      return "Dropped";
    default: {
      const exhaustive: never = doc.lifecycle;
      return exhaustive;
    }
  }
}

/** The other branches of `threadId`'s fork group, in group order, from the projection. */
export function siblingsFromProjection(
  projection: ThreadProjection,
  threadId: string,
  thread: ThreadDoc,
): CanopyContextSibling[] {
  if (thread.forkGroupId === null) return [];
  const located = projection.forkGroup(thread.forkGroupId);
  return (located?.group.branchIds ?? []).flatMap((id) => {
    const sibling = id === threadId ? undefined : projection.thread(id);
    if (sibling === undefined) return [];
    return [
      {
        id,
        title: sibling.doc.title,
        status: siblingStatus(sibling.doc),
        summary: sibling.doc.lifecycle === "completed" ? sibling.doc.summary : null,
      },
    ];
  });
}

async function readThread(
  read: DocumentReader,
  id: string,
  context: Context,
): Promise<ThreadDoc | undefined> {
  const parsed = ThreadDocSchema.safeParse(await read.snapshot(ThreadDocs, id, context));
  return parsed.success ? parsed.data : undefined;
}

/** The thread graph from the live projection: siblings and short ids of live threads. */
export function threadGraphFromProjection(
  projection: () => ThreadProjection,
  roster?: ThreadGraph["roster"],
): ThreadGraph {
  return {
    ...(roster === undefined ? {} : { roster }),
    siblings: (threadId, thread) => siblingsFromProjection(projection(), threadId, thread),
    shortId: (id) => shortIdOf(liveShortIds(projection()), id),
    changedFiles: createChangedFiles(),
    ownSource: createOwnSource(),
  };
}

/** The `name` pi-canopy's root `package.json` has. */
const OWN_PACKAGE_NAME = "pi-canopy";

/**
 * FR-P1: whether a repository is pi-canopy's own source, read from its root `package.json` once
 * per path. A fork keeps the name and counts too.
 */
export function createOwnSource(): (repoPath: string) => Promise<boolean> {
  const known = new Map<string, Promise<boolean>>();
  return (repoPath) => {
    let found = known.get(repoPath);
    if (found === undefined) {
      found = readFile(join(repoPath, "package.json"), "utf8").then(
        (text) => {
          try {
            const parsed: unknown = JSON.parse(text);
            return (
              typeof parsed === "object" &&
              parsed !== null &&
              "name" in parsed &&
              parsed.name === OWN_PACKAGE_NAME
            );
          } catch {
            return false;
          }
        },
        () => false,
      );
      known.set(repoPath, found);
    }
    return found;
  };
}

/**
 * FR-W1: `git diff --name-only from to` in the repository, memoized: two commits never change,
 * so each pair runs git once. A failed diff is not memoized, so it is tried again next request.
 */
export function createChangedFiles(
  run: typeof git = git,
): NonNullable<ThreadGraph["changedFiles"]> {
  const known = new Map<string, readonly string[]>();
  return async ({ repoPath, from, to }) => {
    const key = `${repoPath}\0${from}\0${to}`;
    const hit = known.get(key);
    if (hit !== undefined) return hit;
    const result = await run(repoPath, ["diff", "--name-only", "-z", from, to, "--"]);
    if (result.kind !== "ok") return undefined;
    const files = result.stdout
      .split("\0")
      .filter((file) => file.length > 0)
      .sort();
    known.set(key, files);
    return files;
  };
}

/** The section. Renders nothing for a conversation without a `canopy.threads` row. */
export function createCanopyContextSection(
  graph: ThreadGraph = EMPTY_THREAD_GRAPH,
  tools: ContextTools = "discuss",
): PromptSection {
  return section(CANOPY_CONTEXT_SECTION_KEY, async (input, context) => {
    const threadId = String(input.conversationId);
    const doc = await readThread(input.read, threadId, context);
    if (doc === undefined) return undefined;
    const lineage: ContextThread[] = [];
    let parentId = doc.parentId;
    while (parentId !== null && lineage.length < MAX_LINEAGE) {
      const parent = await readThread(input.read, parentId, context);
      if (parent === undefined) break;
      lineage.unshift({ id: parentId, doc: parent });
      parentId = parent.parentId;
    }
    const repoPath = (lineage[0]?.doc ?? doc).repo?.path;
    const dependencies: ContextDependency[] = [];
    for (const id of doc.dependsOn) {
      const dependency = await readThread(input.read, id, context);
      if (dependency === undefined) continue;
      const build = dependency.build;
      const changedFiles =
        dependency.lifecycle === "completed" &&
        build?.headSha !== undefined &&
        repoPath !== undefined
          ? await graph.changedFiles?.({ repoPath, from: build.startSha, to: build.headSha })
          : undefined;
      const note =
        dependency.lifecycle === "completed"
          ? await readNote(input.read, dependency, context)
          : undefined;
      dependencies.push({
        id,
        doc: dependency,
        ...(changedFiles === undefined ? {} : { changedFiles }),
        ...(note === undefined ? {} : { note }),
      });
    }
    const improve = (lineage[0]?.doc ?? doc).system === "improve";
    const ownSource = repoPath !== undefined && (await graph.ownSource?.(repoPath)) === true;
    const planBranch =
      tools === "build"
        ? await planBranchOf(input.read, { threadId, thread: doc }, context)
        : undefined;
    const accept = (planBranch?.accept?.length ?? 0) > 0;
    let driver: CanopyContextInput["driver"];
    if (improve && doc.kind !== "head") {
      const rootId = doc.featureRootId;
      const featureRoot =
        rootId === undefined ? undefined : await readThread(input.read, rootId, context);
      driver = {
        featureRoot:
          rootId === undefined || featureRoot === undefined
            ? undefined
            : { id: rootId, doc: featureRoot },
      };
    }
    return renderCanopyContext({
      ...(driver === undefined ? {} : { driver }),
      thread: { id: threadId, doc },
      lineage,
      dependencies,
      siblings: graph.siblings(threadId, doc),
      ...(graph.roster === undefined ? {} : { roster: graph.roster(threadId) }),
      shortId: graph.shortId,
      tools,
      ...(ownSource ? { ownSource } : {}),
      ...(accept ? { accept } : {}),
    });
  });
}
