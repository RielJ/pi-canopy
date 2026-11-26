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
 * Improve (W13.7): when the root has `system: "improve"`, the section says the repository is
 * pi-canopy's own source and, when the repository has an `AGENTS.md`, names its path.
 *
 * Improve drivers (FR-I2) are standalone discussions: the section names neither the Improve HEAD
 * as their root nor a lineage or siblings. It says this is an Improve discussion on the project's
 * repository and, once launched, names the feature root ({@link CanopyContextInput.driver}).
 */
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { type DocumentReader, type PromptSection, section } from "@earendil-works/pi-durable";
import type { HandoffBar } from "@pi-canopy/shared/threads/handoff";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { git } from "@/features/threads/repo";
import { liveShortIds, shortIdOf } from "@/features/threads/views/short-ids";
import { ThreadDocs } from "@/features/threads/thread-docs";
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
export type ContextDependency = ContextThread & { readonly changedFiles?: readonly string[] };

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
  /** Default: every thread's short id is its id. */
  readonly shortId?: (id: string) => string;
  /** W13.7: set when the root is the Improve root. */
  readonly improve?: { readonly agentsPath: string | null };
  /**
   * FR-I2: set when the thread is an Improve driver. The lineage's root only supplies the
   * repository; the root, lineage and sibling lines are left out.
   */
  readonly driver?: { readonly featureRoot: ContextThread | undefined };
};

const MAX_LINEAGE = 32;

/** Pure: the section text for one thread. */
/** Discuss mode's rule for paths outside the repository (outside-reads). */
const OUTSIDE_READS_LINE =
  "To read outside the repository, pass a path starting with / or ~/ to read, ls, grep, or rg in run. " +
  "The user approves each folder once; until then the tool asks them and you stop and wait. " +
  "Secret paths (keys, .env files, credentials, ~/.ssh, session logs) are always refused. ";

/** How to ask the user, in every mode: options as buttons, the recommended one first. */
const ASK_USER_LINE =
  "Call ask_user when you need the user's decision. When the answer is a choice, " +
  'give 2-4 options, the recommended one first with " (Recommended)" at the end of its label; ' +
  "the user can always type their own answer.";

/**
 * How to shape the reply that ends a turn. The chat's outline lists only that reply and its
 * markdown headings (FR-31), so its first line and headings are what the user navigates by.
 */
const FINAL_REPLY_LINE =
  "While working, keep text between tool calls to a short note or none; the user reads the reply that ends the turn. " +
  "Start that final reply with one line that answers the question or states the outcome. " +
  "When it covers more than one topic, give each topic its own ## heading named for the topic " +
  '("Auth token expiry", not "Details"), so the outline lists one line per topic.';

/** What a non-build thread's discuss tools see, in the words of the mode line. */
function discussWhere(thread: ContextThread, root: ContextThread): string {
  const source = discussSource({ thread: thread.doc, root: root.doc });
  return source.kind === "feature"
    ? `the feature branch ${source.branch} at its latest commit, which includes the nodes merged into it so far`
    : "the repository at the base commit";
}

/** Discuss threads verify work themselves instead of proposing a thread to run the checks. */
const RUN_CHECKS_LINE =
  "run also runs the repository's own check scripts (for example pnpm test, pnpm test <file>, pnpm typecheck, " +
  "pnpm lint, just ci): use them to check that work is complete before proposing a thread for it. " +
  "Tools from enabled pi extensions (such as ffgrep and fffind) run in that same scratch checkout. ";

export function renderCanopyContext(input: CanopyContextInput): string {
  const { thread, lineage, driver } = input;
  const siblings = driver === undefined ? input.siblings : [];
  const tools = input.tools ?? "discuss";
  const shortId = input.shortId ?? ((id: string) => id);
  const ref = (id: string): string => `thread:${shortId(id)}`;
  const named = ({ id, doc }: ContextThread): string => `"${doc.title}" (${ref(id)})`;
  const root = lineage[0] ?? thread;
  const lines = [`You are working in a pi-canopy thread: ${named(thread)}.`];
  lines.push(`Thread kind: ${thread.doc.kind}. Mode: ${thread.doc.mode}.`);
  const repo = root.doc.repo;
  if (driver !== undefined) {
    const where =
      repo === undefined
        ? ""
        : ` on repository ${repo.path}, base branch ${repo.baseBranch} at ${repo.baseSha}`;
    lines.push(`This is an Improve discussion${where}. It is not part of a thread graph.`);
    lines.push(
      driver.featureRoot === undefined
        ? "Not launched yet: no feature root exists."
        : `Feature root: ${named(driver.featureRoot)}.`,
    );
  } else if (repo !== undefined) {
    lines.push(
      `Root: ${named(root)}, repository ${repo.path}, base branch ${repo.baseBranch} at ${repo.baseSha}.`,
    );
  }
  if (input.improve !== undefined) {
    const rules =
      input.improve.agentsPath === null
        ? ""
        : ` Follow the project's rules in ${input.improve.agentsPath}.`;
    lines.push(`Improve: this repository is pi-canopy's own source code.${rules}`);
  }
  if (driver === undefined && lineage.length > 0) {
    lines.push(`Lineage: ${[...lineage, thread].map(named).join(" > ")}.`);
  }
  if (thread.doc.brief !== null) lines.push(`Brief: ${thread.doc.brief}`);
  const bar = featureBar(root, thread, lineage.length);
  if (bar !== undefined) {
    lines.push(`Feature goal: ${bar.goal}`);
    lines.push(`Feature acceptance bar: ${bar.acceptanceBar}`);
  }
  lines.push(...escalationLines(root, thread, lineage.length));
  const dependencies = input.dependencies ?? [];
  if (dependencies.length > 0) {
    const listed = dependencies.map(
      ({ id, doc }) => `"${doc.title}" (${ref(id)}, ${siblingStatus(doc)})`,
    );
    lines.push(`Depends on: ${listed.join(", ")}.`);
    for (const dependency of dependencies) {
      const handoff = handoffLines(dependency);
      if (handoff.length > 0) lines.push(...handoff);
    }
  }
  if (siblings.length > 0) {
    lines.push("Fork-group siblings:");
    for (const sibling of siblings) {
      const summary = sibling.summary === null ? "" : ` — ${sibling.summary}`;
      lines.push(`- "${sibling.title}" (${ref(sibling.id)}, ${sibling.status})${summary}`);
    }
  }
  lines.push("To link a thread in a reply, use a Markdown link to its thread:<short id>.");
  lines.push(FINAL_REPLY_LINE);
  const build = thread.doc.build;
  if (build !== undefined) {
    lines.push(
      `Build worktree: ${build.worktree}, branch ${build.branch}, started from ${build.startSha}.`,
    );
  }
  if (tools === "build") {
    lines.push(
      "Build mode: read, write, edit and bash work in the build worktree, which is the working directory. " +
        "Commit your work on the build branch as you go, with descriptive commit messages. " +
        "Never push, never add or change remotes, and never check out, reset or move the base branch " +
        "or another branch; write and edit outside the worktree are refused. " +
        "Run only the tests that cover what you changed, plus the typecheck and lint for the files you touched. " +
        "Never rerun passing tests to look for flakiness, and run the whole suite only when the user asks. " +
        ASK_USER_LINE,
    );
  } else if (build !== undefined) {
    lines.push(
      "Discuss mode: tools are read-only. read, ls and grep see the build branch at its latest commit; " +
        "run executes allowlisted commands in a scratch checkout of that commit, moved forward when the branch moves. " +
        RUN_CHECKS_LINE +
        "Uncommitted changes in the build worktree are not visible. You cannot switch modes: when the " +
        "user wants the build continued, tell them to send their message with Build, not Send. " +
        OUTSIDE_READS_LINE +
        ASK_USER_LINE,
    );
  } else {
    lines.push(
      `Discuss mode: tools are read-only. read, ls and grep see ${discussWhere(thread, root)}; ` +
        "run executes allowlisted commands in a scratch checkout of that commit, moved forward when the commit changes. " +
        RUN_CHECKS_LINE +
        OUTSIDE_READS_LINE +
        ASK_USER_LINE,
    );
  }
  return lines.join("\n");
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
 * topics its plan sends to the user. The HEAD has no parent; it asks the user.
 */
function escalationLines(root: ContextThread, thread: ContextThread, depth: number): string[] {
  if (!isHeadLed(root.doc)) return [];
  const lines: string[] = [];
  if (depth > 0) {
    lines.push(
      "Questions: call ask_user with for: parent when the handoff doc or the acceptance bar " +
        "covers the answer; your parent answers. Use for: user for scope changes, " +
        "acceptance-bar changes, credentials, and actions outside the repository.",
    );
    const notes = thread.doc.askUser ?? [];
    if (notes.length > 0) lines.push(`Ask the user (for: user) about: ${notes.join("; ")}.`);
  }
  if (depth === 0 || thread.doc.mode === "discuss") {
    const up =
      depth === 0 ? "ask the user with ask_user" : "ask your parent with ask_user (for: parent)";
    lines.push(
      "When a child asks you a question, answer it with answer_child. When the handoff doc does " +
        `not cover it, ${up}, quoting the child's question and naming the child, then answer the ` +
        "child once you know.",
    );
    lines.push(
      "When a Build child under you finishes, judge it against the acceptance bar. If it fails, " +
        "call reopen_child with a tag (tests, acceptance, scope or build) and the feedback it " +
        "needs; it reopens and gets your feedback as its next message. After two reopens, or " +
        "the same tag twice, the user decides instead.",
    );
  }
  if (depth === 0) {
    lines.push(
      "You decide when the feature is done. When its results meet the acceptance bar, call " +
        "mark_feature_done with the feature summary. Nothing merges on its own: the user clicks " +
        "Merge into base, or asks you to merge and you call merge_feature. Both wait until " +
        "every node is completed and none needs the user. Any other message is feedback, " +
        "which starts another round.",
    );
  }
  return lines;
}

/**
 * FR-W1: what a Done blocker hands its waiter: its branch, the files it changed and its summary.
 * Empty for a blocker that is not Done. Stable once the blocker is Done, so the text stays cached.
 */
export function handoffLines({ doc, changedFiles }: ContextDependency): string[] {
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
  if (doc.summary !== null) lines.push(`- Summary: ${doc.summary}`);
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
export function threadGraphFromProjection(projection: () => ThreadProjection): ThreadGraph {
  return {
    siblings: (threadId, thread) => siblingsFromProjection(projection(), threadId, thread),
    shortId: (id) => shortIdOf(liveShortIds(projection()), id),
    changedFiles: createChangedFiles(),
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

/** W13.7: the Improve line's input for `root`, or `undefined` when it is not the Improve root. */
export async function improveContext(
  root: ThreadDoc,
): Promise<CanopyContextInput["improve"] | undefined> {
  if (root.system !== "improve") return undefined;
  if (root.repo === undefined) return { agentsPath: null };
  const agentsPath = join(root.repo.path, "AGENTS.md");
  const exists = await access(agentsPath).then(
    () => true,
    () => false,
  );
  return { agentsPath: exists ? agentsPath : null };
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
      dependencies.push(
        changedFiles === undefined
          ? { id, doc: dependency }
          : { id, doc: dependency, changedFiles },
      );
    }
    const improve = await improveContext(lineage[0]?.doc ?? doc);
    let driver: CanopyContextInput["driver"];
    if (improve !== undefined && doc.kind !== "head") {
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
      shortId: graph.shortId,
      tools,
      ...(improve === undefined ? {} : { improve }),
    });
  });
}
