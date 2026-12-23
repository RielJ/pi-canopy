/**
 * `propose_build`: a session's head is ready to change files, and the user says where (BU-1 to BU-7
 * of sessions-spec.md). The call opens one Ready to build card and returns at once. The answer:
 *
 * - Project folder: the head's guard opens for the folder it is in. The new guard reaches the
 *   session with the message that tells the head to go on.
 * - Own worktree: the head moves when it is quiet (`editing/start-editing.ts`), and hears it there.
 * - Not now: nothing changes, and the head can propose again later.
 */
import {
  BUILD_OPTIONS,
  type BuildOption,
  BuildOptionSchema,
  type CardAnswer,
} from "@pi-canopy/shared/cards/cards";
import type { CheckoutView } from "@pi-canopy/shared/cards/project-cards";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";
import { ApiRouteError } from "@/app/errors";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { CardStore } from "../cards/card-store";
import type { Editing } from "../editing/start-editing";
import { canopyNote } from "../messages/node-texts";
import type { ThreadRecords, TreeRecord } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { commitCheckout, readCheckout, startRepo } from "./checkout";

export interface BuildChoices {
  readonly tool: NodeTool;
  /** The project folder of the thread's tree, as it is now. */
  checkout(threadId: ThreadId): Promise<CheckoutView>;
  /**
   * Before a worktree is cut: commits the uncommitted files when the user said so, and returns
   * where the worktree starts. Undefined when the answer cuts none. Throws an `ApiRouteError` when
   * the user has not said what happens to the files, or they changed since the user looked.
   */
  prepare(args: {
    readonly threadId: ThreadId;
    readonly answer: CardAnswer;
  }): Promise<Repo | undefined>;
  /** Saves the choice and tells the head; null is "Not now". Use inside a batch. */
  answered(args: {
    readonly threadId: ThreadId;
    readonly choice: BuildOption | null;
    /** What `prepare` returned. */
    readonly start: Repo | undefined;
    readonly key: string;
  }): void;
}

const REASON_MAX = 300;

const conflict = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 409, code: "conflict", message });

export function createBuildChoices({
  records,
  cards,
  outbox,
  editing,
  kick,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree" | "listTrees" | "updateTree">;
  cards: Pick<CardStore, "open" | "list">;
  outbox: Pick<NodeOutbox, "post">;
  editing: Pick<Editing, "refusal" | "request">;
  kick: (treeId: TreeId) => void;
}): BuildChoices {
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
      if (answer.kind !== "build" || answer.choice !== "own_worktree") return undefined;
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
      return startRepo(repo);
    },

    tool: defineNodeTool({
      name: "propose_build",
      description:
        "You cannot change files until the user chose where. Call this when you know what to " +
        "change, before the first change. Recommend `own_worktree` (a separate branch) for real " +
        "work, and `project_folder` (the user's own checkout) for a small change they want to see " +
        "at once. The call returns at once; end your turn after it, and the choice arrives as " +
        "your next message.",
      args: z.strictObject({
        recommend: BuildOptionSchema,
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
        const isAsked = cards
          .list({ threadId })
          .some(({ card, state }) => card.kind === "build" && state.kind === "open");
        if (isAsked) return toolError(`The user has not answered yet. ${END_YOUR_TURN}`);
        const canMove = editing.refusal(threadId) === undefined;
        const options = BUILD_OPTIONS.filter((option) => option !== "own_worktree" || canMove);
        const usedBy = folderUsedBy(tree);
        const isAdvised =
          options.includes(recommend) && !(recommend === "project_folder" && usedBy !== null);
        cards.open({
          threadId,
          sourceKey: `build:${key}`,
          content: {
            kind: "build",
            reason,
            options,
            recommended: isAdvised ? recommend : null,
            folderUsedBy: usedBy,
          },
          purpose: { kind: "buildChoice" },
        });
        return {
          ...toolText(`The user chooses where you build. ${END_YOUR_TURN}`),
          afterCommit: async () => kick(tree.id),
        };
      },
    }),

    answered({ threadId, choice, start, key }) {
      const thread = records.getThread(threadId);
      if (thread === undefined) return;
      if (choice === null) {
        outbox.post({
          key,
          threadId,
          text: canopyNote(
            "The user does not want to build now. Change no files. Go on with the conversation, " +
              "and call `propose_build` again when they ask for the change.",
          ),
        });
        return;
      }
      records.updateTree({
        id: thread.treeId,
        patch: { buildChoice: choice, ...(start === undefined ? {} : { base: start }) },
      });
      if (choice === "own_worktree") {
        editing.request(threadId);
        return;
      }
      outbox.post({
        key,
        threadId,
        text: canopyNote(
          "The user chose the project folder: you can change files here now. It is their own " +
            "checkout, so leave their uncommitted changes alone. Go on with the change.",
        ),
      });
    },
  };
}
