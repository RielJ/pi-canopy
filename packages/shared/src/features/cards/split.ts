/** The agents a session wants to split its work into, as the user reviews them (SP-1). */
import { z } from "zod";
import { OwnedPathSchema } from "../plans/owned-path";
import { TaskSlugSchema } from "../tasks/task";
import { ThreadModeSchema } from "../threads/thread-fields";

/** Agents one split may add. */
export const MAX_SPLIT_AGENTS = 12;

const Name = z.string().trim().min(1);

export const SplitAgentSchema = z.object({
  title: Name.max(200),
  /** Its first message, and all it sees of the conversation. */
  brief: Name,
  /** What must be true at the end. */
  doneWhen: z.array(Name).optional(),
  mode: ThreadModeSchema,
  /** It splits its own work further. */
  lead: z.boolean().optional(),
  /** What must be done first, by index in the same list. */
  dependsOn: z.array(z.int().min(0)).optional(),
  /** Nodes of the tree that must be done first, by title or ID. */
  dependsOnTitles: z.array(Name).optional(),
  /** Only in cards from before `after`: agents it continues without waiting for them. */
  buildsOn: z.array(Name).optional(),
  /** Which one of those it comes after, by title or ID. Absent: the one furthest down. */
  after: Name.optional(),
  /** It comes after none of them. */
  independent: z.boolean().optional(),
  /** It takes the place of this earlier agent, which then comes after it. */
  before: Name.optional(),
  /** Why it waits, for the nodes where that was said. */
  needs: z
    .array(
      z.object({
        node: Name,
        need: Name,
        /** Absent: until that node is done. */
        until: z.literal("handed_over").optional(),
      }),
    )
    .optional(),
  owns: z.array(OwnedPathSchema).optional(),
  /** `provider/id`. Absent: the profile's model, else the session's. */
  model: Name.optional(),
  /** Absent: the profile's skills. */
  skills: z.array(Name).optional(),
  profile: Name.optional(),
  /** The project task it works on. */
  task: TaskSlugSchema.optional(),
});
export type SplitAgent = z.infer<typeof SplitAgentSchema>;

/** Whether any of them changes files: a lead's own agents can, too. */
export const splitBuilds = (agents: readonly Pick<SplitAgent, "mode" | "lead">[]): boolean =>
  agents.some(({ mode, lead }) => mode === "build" || lead === true);

export const SplitAgentsSchema = z.array(SplitAgentSchema).min(1).max(MAX_SPLIT_AGENTS);

export const SplitProposalSchema = z.object({
  agents: SplitAgentsSchema,
  /** The profiles the user can pick; empty for a harness without them. */
  profiles: z.array(z.string()),
  /** The session has no worktree yet, so it moves into one first when `splitBuilds`. */
  movesSession: z.boolean(),
});
export type SplitProposal = z.infer<typeof SplitProposalSchema>;
