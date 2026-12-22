/**
 * `launch_tree`: a driver hands its plan to a new tree. The call changes nothing: it opens a card
 * with the brief and parks the driver. The user's yes writes the tree, its link to the driver and
 * the head's first message in the transaction that stores the answer, so one call makes at most
 * one tree, also after a restart.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import { ApiRouteError } from "@/app/errors";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { CardStore } from "../cards/card-store";
import { clipCardText } from "../cards/card-text";
import { resolveRepo } from "../create/resolve-repo";
import { canopyNote } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { defineNodeTool, type NodeTool, toolText } from "../tools/define-tool";

const LaunchTreeArgsSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).describe("The feature's name, as the tree's title."),
  brief: z
    .string()
    .trim()
    .min(1)
    .describe(
      "The first message of the new tree's HEAD: the goal, the acceptance bar, what is out of " +
        "scope, the decisions you made with the user, and the files that matter. It sees nothing " +
        "else of your conversation.",
    ),
});

/** What the user is asked about, and the key of the messages the answer sends. */
type LaunchAnswer = {
  readonly driverId: ThreadId;
  readonly title: string;
  readonly brief: string;
  /** Unique per card. */
  readonly key: string;
};

export type WriteLaunch = () => () => Promise<void>;

export interface TreeLaunch {
  readonly tool: NodeTool;
  /**
   * Reads the commit the tree starts from. Run what it returns inside the answer's batch, and what
   * that returns once the batch committed. Throws an `ApiRouteError` when the repo cannot start a
   * tree; the card then stays open.
   */
  prepare(launch: LaunchAnswer): Promise<WriteLaunch>;
  /** Tells the driver the user said no. For use inside a batch. */
  declined(launch: Pick<LaunchAnswer, "driverId" | "title" | "key">): void;
}

export function createTreeLaunch({
  records,
  cards,
  outbox,
  kick,
  now,
}: {
  records: Pick<ThreadRecords, "createTree" | "getThread" | "getTree">;
  cards: Pick<CardStore, "open">;
  outbox: Pick<NodeOutbox, "post">;
  kick: (treeId: TreeId) => void;
  now: () => number;
}): TreeLaunch {
  return {
    tool: defineNodeTool({
      name: "launch_tree",
      description:
        "Start building a feature you planned with the user: a new tree whose HEAD gets your " +
        "brief and works on its own branch. The user sees the brief and is asked first.",
      args: LaunchTreeArgsSchema,
      execute({ title, brief }, { threadId, key }) {
        cards.open({
          threadId,
          sourceKey: `launch-tree:${key}`,
          content: {
            kind: "prompt",
            origin: "canopy",
            prompt: {
              kind: "confirm",
              title: clipCardText(`Launch "${title}"?`),
              message: clipCardText(brief),
            },
          },
          purpose: { kind: "launchTree", title, brief },
        });
        return {
          ...toolText(`Nothing is launched yet: the user is asked first. ${END_YOUR_TURN}`),
          afterCommit: async () => {
            const treeId = records.getThread(threadId)?.treeId;
            if (treeId !== undefined) kick(treeId);
          },
        };
      },
    }),

    async prepare({ driverId, title, brief, key }) {
      const driver = records.getThread(driverId);
      const from = driver === undefined ? undefined : records.getTree(driver.treeId);
      if (driver === undefined || from === undefined) throw new Error(`No driver ${driverId}`);
      // The Improve tree can be weeks old: the feature starts from what is checked out now.
      const resolved = await resolveRepo({ path: from.repo.path });
      if (resolved.kind === "invalid") {
        throw new ApiRouteError({ status: 400, code: "repo_invalid", message: resolved.message });
      }
      return () => {
        const createdAt = now();
        const { head } = records.createTree({
          tree: {
            harness: from.harness,
            projectId: from.projectId,
            repo: resolved.repo,
            title,
            driverId,
            createdAt,
          },
          head: {
            id: randomUUID(),
            title,
            // Its own worktree: the branch the feature's nodes land on.
            mode: "build",
            runSettings: driver.runSettings,
            createdAt,
          },
        });
        outbox.post({ key: `${key}:brief`, threadId: head.id, text: brief });
        outbox.post({
          key,
          threadId: driverId,
          text: canopyNote(
            `The user agreed: "${title}" is launched as its own tree (${head.id}). Its HEAD has ` +
              "your brief and answers to the user, not to you.",
          ),
        });
        return async () => kick(head.id);
      };
    },

    declined({ driverId, title, key }) {
      outbox.post({
        key,
        threadId: driverId,
        text: canopyNote(
          `The user said no: "${title}" is not launched. Ask what to change in the plan.`,
        ),
      });
    },
  };
}
