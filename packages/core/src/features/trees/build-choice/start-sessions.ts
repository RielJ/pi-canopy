/**
 * Sessions a head starts for features that are merged on their own (GR-1, GR-2). The user reviews
 * them on the Ready to build card (`propose-build.ts`); this writes the approved ones. Each is a
 * tree that links back to the session that started it and builds in its own worktree.
 */
import { randomUUID } from "node:crypto";
import { MAX_NEW_SESSIONS, type NewSessionPlan } from "@pi-canopy/shared/cards/separate";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";
import type { ChildTasks } from "@/features/tasks/child-tasks";
import { ChildTaskSchema } from "../children/child-args";
import { canopyNote } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";

export const StartSessionsArgsSchema = z.strictObject({
  sessions: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(200).describe("The feature's name."),
        brief: z
          .string()
          .trim()
          .min(1)
          .describe(
            "The session's first message: the goal, the acceptance bar, what is out of scope, the " +
              "decisions you made with the user, and the files that matter. It sees nothing else " +
              "of your conversation.",
          ),
        task: ChildTaskSchema,
      }),
    )
    .min(1)
    .max(MAX_NEW_SESSIONS)
    .refine(
      (sessions) => new Set(sessions.map(({ title }) => title)).size === sessions.length,
      "Each session needs its own title.",
    ),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("One line for the user: why these are separate features."),
});

/** Writes the sessions and tells the head. Use inside a batch. Returns the trees to kick after it. */
export function startSessions({
  records,
  outbox,
  tasks,
  starterId,
  sessions,
  start,
  key,
  now,
}: {
  readonly records: Pick<ThreadRecords, "createTree" | "getThread" | "getTree" | "updateThread">;
  readonly outbox: Pick<NodeOutbox, "post">;
  readonly tasks: Pick<ChildTasks, "take">;
  readonly starterId: ThreadId;
  readonly sessions: readonly NewSessionPlan[];
  /** Where each session's branch starts. */
  readonly start: Repo;
  readonly key: string;
  readonly now: () => number;
}): TreeId[] {
  const starter = records.getThread(starterId);
  const from = starter === undefined ? undefined : records.getTree(starter.treeId);
  if (starter === undefined || from === undefined) throw new Error(`No session ${starterId}`);
  const { startAs: _own, ...runSettings } = starter.runSettings;
  const createdAt = now();
  const started = sessions.map(({ title, brief, task }, index) => {
    const { head } = records.createTree({
      tree: {
        harness: from.harness,
        projectId: from.projectId,
        repo: start,
        title,
        driverId: starterId,
        createdAt: createdAt + index,
      },
      head: {
        id: randomUUID(),
        title,
        // Its own worktree: the user approved the build with this answer.
        mode: "build",
        runSettings,
        createdAt: createdAt + index,
      },
    });
    // Not taken: someone else has it by now. The session starts all the same.
    if (task !== undefined) tasks.take(head.id, task);
    outbox.post({ key: `${key}:brief:${index}`, threadId: head.id, text: brief });
    return { id: head.id, title };
  });
  // Its word that everything is finished no longer holds.
  records.updateThread({ id: starterId, patch: { pendingCompletion: null } });
  outbox.post({
    key,
    threadId: starterId,
    text: canopyNote(
      `The user agreed. These sessions started, each with your brief and its own branch: ${started
        .map(({ id, title }) => `"${title}" (${id})`)
        .join(
          ", ",
        )}. They answer to the user, not to you. You get a message when one is merged or ` +
        "closed. Do not build their work here. While they are open, ask the user with `ask_user`: " +
        'a question in plain text does not show as "Your turn". End your turn now.',
    ),
  });
  return started.map(({ id }) => id);
}
