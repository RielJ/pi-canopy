/**
 * `propose_build`: a session's head is ready to change files, and the user says where (BU-1 to BU-7
 * of sessions-spec.md). The call opens one Ready to build card and returns at once. The answer:
 *
 * - Project folder: the head's guard opens for the folder it is in. The new guard reaches the
 *   session with the message that tells the head to go on.
 * - Own worktree: the head moves when it is quiet (`editing/start-editing.ts`), and hears it there.
 * - Split into agents: a head's `propose_children` opens the card with the agents to review. The
 *   approved ones are written with the answer. When one builds and the head has no worktree, the
 *   head moves first and they start after it (`children/start-ready.ts`), because their work lands
 *   on its branch.
 * - Separate sessions: a head's `start_sessions` opens the card with the features to review. The
 *   approved ones start as sessions of their own (`start-sessions.ts`); this one builds nothing.
 * - Not now: nothing changes, and the head can propose again later.
 */
import type { AnswerableCard, BuildOption, CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { CheckoutView } from "@pi-canopy/shared/cards/project-cards";
import { type SplitAgent, splitBuilds } from "@pi-canopy/shared/cards/split";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";
import { ApiRouteError } from "@/app/errors";
import type { ChildTasks } from "@/features/tasks/child-tasks";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { CardContent, CardStore } from "../cards/card-store";
import { addChildren, checkChildren, doneWhenWarning } from "../children/add-children";
import type { ProposedChild } from "../children/child-args";
import type { ChildSettings } from "../children/child-settings";
import type { ChildScheduler } from "../children/scheduler";
import type { Editing } from "../editing/start-editing";
import { canopyNote } from "../messages/node-texts";
import type { RunSettings } from "../records/run-settings";
import type { ThreadRecords, TreeRecord } from "../records/thread-records";
import { workFolderTexts } from "../roles/prompts";
import type { NodeOutbox } from "../sessions/node-outbox";
import {
  defineLoadingTool,
  defineNodeTool,
  type NodeTool,
  type ToolOutcome,
  toolError,
  toolText,
} from "../tools/define-tool";
import {
  projectScratch,
  treeShared,
  usableFolders,
  type WorkFolderPaths,
} from "../worktrees/scratch-folder";
import { commitCheckout, readCheckout, startRepo } from "./checkout";
import { startSessions, StartSessionsArgsSchema } from "./start-sessions";

export interface BuildChoices {
  readonly tool: NodeTool;
  /** `start_sessions` */
  readonly sessionsTool: NodeTool;
  /**
   * Opens the card for a split the head proposed. Undefined when nobody has to be asked: the node
   * is no head, or the user said not to ask again and the head needs no worktree first.
   */
  askSplit(args: {
    readonly threadId: ThreadId;
    readonly key: string;
    readonly reason: string | undefined;
    readonly children: readonly ProposedChild[];
    /** One entry per child, in order. */
    readonly runSettings: readonly RunSettings[];
    readonly profiles: readonly string[];
  }): ToolOutcome | undefined;
  /** The project folder of the thread's tree, as it is now. */
  checkout(threadId: ThreadId): Promise<CheckoutView>;
  /**
   * What the answer needs before it is saved. Looks up what the agents of a split run with. Before
   * a worktree is cut, commits the uncommitted files when the user said so. Throws an
   * `ApiRouteError` when an agent cannot start as asked, when the user has not said what happens to
   * the files, or when they changed since the user looked.
   */
  prepare(args: {
    readonly threadId: ThreadId;
    readonly answer: CardAnswer;
  }): Promise<PreparedBuild>;
  /**
   * Saves the choice and tells the head. Use inside a batch: it throws when the agents no longer
   * fit the tree. Run what it returns once the batch committed.
   */
  answered(args: {
    readonly threadId: ThreadId;
    readonly card: AnswerableCard;
    readonly answer: CardAnswer;
    readonly prepared: PreparedBuild;
    readonly key: string;
  }): (() => Promise<void>) | undefined;
}

export type PreparedBuild = {
  /** Where the worktree of the head, or of each new session, starts; absent when none is cut. */
  readonly start?: Repo;
  /** What each agent of a split runs with, in order. */
  readonly runSettings?: readonly RunSettings[];
  /** The head's folders for files that are not the project's, when it builds in the project folder. */
  readonly folders?: WorkFolderPaths;
};

/** What `propose_build` offers: the head builds alone. */
const ALONE = ["own_worktree", "project_folder"] as const satisfies readonly BuildOption[];
const REASON_MAX = 300;

const conflict = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 409, code: "conflict", message });

/** The agent as the user reviews it: with the model and the skills its profile brings. */
function agentOf(child: ProposedChild, { model, startAs }: RunSettings): SplitAgent {
  const skills = startAs?.skills?.map(({ name }) => name);
  return {
    ...child,
    ...(model === undefined ? {} : { model: `${model.provider}/${model.id}` }),
    ...(skills === undefined ? {} : { skills }),
  };
}

export function createBuildChoices({
  records,
  cards,
  outbox,
  editing,
  scheduler,
  settings,
  tasks,
  now,
}: {
  records: ThreadRecords;
  cards: Pick<CardStore, "open" | "list">;
  outbox: Pick<NodeOutbox, "post">;
  editing: Pick<Editing, "isPending" | "refusal" | "request">;
  scheduler: Pick<ChildScheduler, "kick" | "startReady">;
  settings: Pick<ChildSettings, "load" | "profileNames">;
  tasks: ChildTasks;
  now: () => number;
}): BuildChoices {
  const kick = scheduler.kick;
  const canMove = (threadId: ThreadId): boolean => editing.refusal(threadId) === undefined;

  const isAsked = (threadId: ThreadId): boolean =>
    cards
      .list({ threadId })
      .some(({ card, state }) => card.kind === "build" && state.kind === "open");

  /** Opens the card, and parks the head on it. */
  function ask(args: {
    readonly tree: TreeRecord;
    readonly key: string;
    readonly content: Omit<Extract<CardContent, { kind: "build" }>, "kind">;
    readonly told: string;
  }): ToolOutcome {
    cards.open({
      threadId: args.tree.id,
      sourceKey: `build:${args.key}`,
      content: { kind: "build", ...args.content },
      purpose: { kind: "buildChoice" },
    });
    return {
      ...toolText(`${args.told} ${END_YOUR_TURN}`),
      afterCommit: async () => kick(args.tree.id),
    };
  }

  /** The places the head can still build alone in: none once the user chose one. */
  const aloneOptions = (tree: TreeRecord): BuildOption[] =>
    tree.buildChoice === null
      ? ALONE.filter((option) => option !== "own_worktree" || canMove(tree.id))
      : [];

  /** The title of another open session that changes files in the same folder. */
  function folderUsedBy(tree: TreeRecord): string | null {
    const other = records
      .listTrees()
      .find(
        (each) =>
          each.id !== tree.id &&
          each.repo.path === tree.repo.path &&
          each.buildChoice === "project_folder" &&
          each.closed === null &&
          records.getThread(each.id)?.archived === false,
      );
    return other?.title ?? null;
  }

  function repoOf(threadId: ThreadId): Repo {
    const treeId = records.getThread(threadId)?.treeId;
    const tree = treeId === undefined ? undefined : records.getTree(treeId);
    if (tree === undefined) {
      throw new ApiRouteError({ status: 404, code: "not_found", message: "This session is gone." });
    }
    return tree.repo;
  }

  async function checkout(threadId: ThreadId): Promise<CheckoutView> {
    const view = await readCheckout(repoOf(threadId));
    if (!view.ok) throw conflict(`Canopy cannot read the project folder: ${view.error}`);
    return view.value;
  }

  return {
    checkout,

    async prepare({ threadId, answer }) {
      if (answer.kind !== "build") return {};
      if (answer.choice === "project_folder") {
        const { path } = repoOf(threadId);
        // The card is the head's, and a head has its tree's id.
        const scratch = projectScratch(path, threadId);
        const shared = treeShared(path, threadId);
        return { folders: await usableFolders({ writes: true, scratch, shared }) };
      }
      const { agents } = answer;
      let runSettings: readonly RunSettings[] | undefined;
      if (answer.choice === "split" && agents !== undefined) {
        const checked = checkChildren({ records, editorId: threadId, children: agents });
        if (!checked.ok) throw conflict(checked.error);
        const loaded = await settings.load(agents, threadId);
        if (!loaded.ok) throw conflict(loaded.error);
        runSettings = loaded.value;
      }
      const found = runSettings === undefined ? {} : { runSettings };
      const needsWorktree =
        answer.choice === "own_worktree" ||
        answer.choice === "separate" ||
        (agents !== undefined && splitBuilds(agents) && canMove(threadId));
      if (!needsWorktree) return found;
      const repo = repoOf(threadId);
      const { uncommitted } = answer;
      if (uncommitted?.kind !== "leave") {
        const view = await checkout(threadId);
        if (uncommitted === undefined) {
          if (view.total > 0) throw conflict("The project folder has uncommitted files.");
        } else {
          if (view.version !== uncommitted.seen) {
            throw conflict("The files in the project folder changed. Check the list again.");
          }
          if (view.commitProblem !== null) throw conflict(view.commitProblem);
          if (view.total > 0) {
            const done = await commitCheckout({ path: repo.path, message: uncommitted.message });
            if (!done.ok) throw conflict(`The commit failed: ${done.error}`);
          }
        }
      }
      return { ...found, start: await startRepo(repo) };
    },

    askSplit({ threadId, key, reason, children, runSettings, profiles }) {
      const thread = records.getThread(threadId);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      if (thread?.parentId !== null || tree === undefined) return undefined;
      const movesSession = canMove(threadId);
      // Cutting a worktree asks about the uncommitted files, so the first split is always reviewed.
      if (tree.splitsUnasked && !(movesSession && splitBuilds(children))) return undefined;
      if (isAsked(threadId) || editing.isPending(threadId)) {
        return toolError(`The user's last build choice is not done yet. ${END_YOUR_TURN}`);
      }
      const warning = doneWhenWarning(children);
      return ask({
        tree,
        key,
        content: {
          reason: reason ?? "",
          options: ["split", ...aloneOptions(tree)],
          recommended: "split",
          folderUsedBy: folderUsedBy(tree),
          split: {
            agents: children.map((child, index) => agentOf(child, runSettings[index] ?? {})),
            profiles: [...profiles],
            movesSession,
          },
        },
        told:
          "Nothing started yet: the user reviews the split, and can change it." +
          (warning === undefined ? "" : ` ${warning}`),
      });
    },

    tool: defineNodeTool({
      name: "propose_build",
      description:
        "You cannot change files until the user chose where. Call this when you know what to " +
        "change, before the first change. Recommend `own_worktree` (a separate branch) for real " +
        "work, and `project_folder` (the user's own checkout) for a small change they want to see " +
        "at once. For work with parts that can run independently, call `propose_children` instead: " +
        "it asks the same question. The call returns at once; end your turn after it, and the choice arrives as " +
        "your next message.",
      args: z.strictObject({
        recommend: z.enum(ALONE),
        reason: z
          .string()
          .trim()
          .min(1)
          .max(REASON_MAX)
          .describe("One line for the user: what you will change, and why you recommend this."),
      }),
      execute({ recommend, reason }, { threadId, key }) {
        const thread = records.getThread(threadId);
        const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
        if (thread?.parentId !== null || tree === undefined || tree.closed !== null) {
          return toolError("Only the HEAD of an open tree proposes a build.");
        }
        if (tree.buildChoice !== null) {
          return toolError(
            tree.buildChoice === "separate"
              ? "The user chose separate sessions: this one changes no files."
              : "The user already chose where you change files. Go on with the change.",
          );
        }
        if (isAsked(threadId)) {
          return toolError(`The user has not answered yet. ${END_YOUR_TURN}`);
        }
        const options = ALONE.filter((option) => option !== "own_worktree" || canMove(threadId));
        const usedBy = folderUsedBy(tree);
        const isAdvised =
          options.includes(recommend) && !(recommend === "project_folder" && usedBy !== null);
        return ask({
          tree,
          key,
          content: {
            reason,
            options,
            recommended: isAdvised ? recommend : null,
            folderUsedBy: usedBy,
          },
          told: "The user chooses where you build.",
        });
      },
    }),

    sessionsTool: defineLoadingTool({
      name: "start_sessions",
      description:
        "Start separate sessions for features that share no work, so each can be reviewed and " +
        "merged on its own. Each session gets your brief and builds on its own branch. The user " +
        "reviews them first. For the parts of one feature, call `propose_children` instead. End " +
        "your turn after this call.",
      args: StartSessionsArgsSchema,
      async load({ sessions }, threadId) {
        // The user can also have them built as the agents of one split.
        const agents = sessions.map((session) => ({ ...session, mode: "build" as const }));
        const loaded = await settings.load(agents, threadId);
        if (!loaded.ok) return loaded;
        const profiles = await settings.profileNames(threadId);
        return {
          ok: true,
          value: {
            agents: agents.map((agent, index) => agentOf(agent, loaded.value[index] ?? {})),
            profiles,
          },
        };
      },
      execute({ sessions, reason }, { threadId, key }, { agents, profiles }) {
        const thread = records.getThread(threadId);
        const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
        if (thread?.parentId !== null || tree === undefined || tree.closed !== null) {
          return toolError("Only the HEAD of an open tree starts sessions.");
        }
        if (isAsked(threadId) || editing.isPending(threadId)) {
          return toolError(`The user's last build choice is not done yet. ${END_YOUR_TURN}`);
        }
        const refusal = tasks.refusal(threadId, sessions);
        if (refusal !== undefined) return toolError(refusal);
        const canSplit =
          agents.length > 1 && checkChildren({ records, editorId: threadId, children: agents }).ok;
        return ask({
          tree,
          key,
          content: {
            reason,
            options: ["separate", ...(canSplit ? (["split"] as const) : []), ...aloneOptions(tree)],
            recommended: "separate",
            folderUsedBy: folderUsedBy(tree),
            sessions,
            ...(canSplit ? { split: { agents, profiles, movesSession: canMove(threadId) } } : {}),
          },
          told: "Nothing started yet: the user reviews the sessions, and can change them.",
        });
      },
    }),

    answered({ threadId, card, answer, prepared, key }) {
      const tree = records.getTree(records.getThread(threadId)?.treeId ?? threadId);
      if (tree === undefined) return undefined;
      const tell = (text: string) => outbox.post({ key, threadId, text: canopyNote(text) });
      const choice = answer.kind === "build" ? answer.choice : null;
      if (answer.kind !== "build" || choice === null) {
        const hasPlan =
          card.kind === "build" && (card.split !== undefined || card.sessions !== undefined);
        tell(
          hasPlan && tree.buildChoice !== null
            ? "The user does not want this. Nothing started. Ask them how to go on, or do the " +
                "work yourself."
            : "The user does not want to build now. Change no files. Go on with the conversation, " +
                "and propose it again when they ask for the change.",
        );
        return undefined;
      }
      const { start, runSettings = [], folders = {} } = prepared;
      if (choice === "separate") {
        if (start === undefined) throw conflict("Canopy did not read where the sessions start.");
        const started: TreeId[] = startSessions({
          records,
          outbox,
          tasks,
          starterId: threadId,
          sessions: answer.sessions ?? [],
          start,
          key,
          now,
        });
        // A session that already builds somewhere keeps doing so.
        if (tree.buildChoice === null) {
          records.updateTree({ id: tree.id, patch: { buildChoice: "separate" } });
        }
        return async () => started.forEach(kick);
      }
      if (start !== undefined) {
        records.updateTree({ id: tree.id, patch: { buildChoice: "own_worktree", base: start } });
        // Before the agents are written: they start once it is done.
        editing.request(threadId);
      }
      switch (choice) {
        case "own_worktree":
          return undefined;
        case "project_folder":
          records.updateTree({ id: tree.id, patch: { buildChoice: choice } });
          tell(
            [
              "The user chose the project folder: you can change files here now. It is their own " +
                "checkout, so leave their uncommitted changes alone.",
              // Its system prompt is from before it could write.
              ...workFolderTexts(folders),
              "Go on with the change.",
            ].join(" "),
          );
          return undefined;
        case "split": {
          if (answer.dontAskAgain === true) {
            records.updateTree({ id: tree.id, patch: { splitsUnasked: true } });
          }
          const children = answer.agents ?? [];
          const added = addChildren({
            records,
            scheduler,
            tasks,
            editorId: threadId,
            children,
            runSettings,
          });
          if (!added.ok) throw conflict(added.error);
          // The move tells the head about them (`editing/start-editing.ts`).
          if (start === undefined) tell(`The user approved the split. ${added.value}`);
          return undefined;
        }
        default: {
          const _exhaustive: never = choice;
          return _exhaustive;
        }
      }
    },
  };
}
