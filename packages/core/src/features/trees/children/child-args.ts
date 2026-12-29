/** Arguments of the tools that add and edit children. Their field texts are what the model reads. */
import { MAX_SPLIT_AGENTS } from "@pi-canopy/shared/cards/split";
import { OwnedPathSchema } from "@pi-canopy/shared/plans/owned-path";
import { TaskSlugSchema } from "@pi-canopy/shared/tasks/task";
import { ThreadModeSchema } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";

/** Children one `propose_children` call may add. */
export const MAX_CHILDREN_PER_CALL = MAX_SPLIT_AGENTS;

const Title = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1);

export const ChildTaskSchema = TaskSlugSchema.optional().describe(
  "The open project task this is the work of, by slug (search_tasks). Canopy links it, so the user " +
    "sees who works on it, and marks it done when the work is merged.",
);

const ProposedChildSchema = z.strictObject({
  title: Title.describe("Short title for the node card. Unique among your children."),
  brief: Text.describe(
    "The child's first message: the goal, what is out of scope, and the context it needs. It " +
      "sees nothing else of your conversation.",
  ),
  doneWhen: z
    .array(Text)
    .optional()
    .describe(
      "What must be true at the end, one short check per entry, such as a command that passes. The " +
        "child gets it with its brief, and you get it back with its report. Give it to every " +
        "build child.",
    ),
  mode: ThreadModeSchema.describe("build to change code; discuss to explore and decide."),
  lead: z
    .boolean()
    .optional()
    .describe(
      "true when the child splits its work into children of its own. With mode build it also has a " +
        "branch of its own, where their work lands. Default false.",
    ),
  dependsOn: z
    .array(z.int().min(0))
    .optional()
    .describe(
      "Children in this call that must be done first, by their index in the list (0 is first).",
    ),
  dependsOnTitles: z
    .array(Title)
    .optional()
    .describe(
      "Children you added in earlier calls that must be done first, by number (#3) or exact title.",
    ),
  buildsOn: z
    .array(Title)
    .optional()
    .describe(
      "Children you added in earlier calls that this one continues, fixes or checks, done ones too, " +
        "by number (#3) or exact title. It does not wait for them. From your second call on, give " +
        "this or a dependency; [] means new work that continues none of them.",
    ),
  owns: z
    .array(OwnedPathSchema)
    .optional()
    .describe(
      "Build children: the repository path prefixes this child changes (src/auth, docs/api.md).",
    ),
  model: Text.optional().describe(
    "The model it runs with, as provider/id or a name like sonnet. Leave out for your own.",
  ),
  task: ChildTaskSchema,
  skills: z
    .array(Text)
    .optional()
    .describe("Skills it reads before it starts, by name. Replaces the profile's skills."),
});

/** For a harness with agent definitions (SP-3). */
const ProfiledChildSchema = ProposedChildSchema.extend({
  profile: Text.optional().describe(
    "One of the user's agent definitions, by name: the child gets its instructions, model and " +
      "skills. An unknown name is answered with the valid ones.",
  ),
});
export type ProposedChild = z.output<typeof ProfiledChildSchema>;

const childrenOf = <S extends z.ZodType<{ readonly title: string }>>(child: S) =>
  z.strictObject({
    children: z
      .array(child)
      .min(1)
      .max(MAX_CHILDREN_PER_CALL)
      .refine(
        (children) => new Set(children.map(({ title }) => title)).size === children.length,
        "Each child needs its own title.",
      ),
    reason: Text.max(300)
      .optional()
      .describe("HEAD only: one line for the user on why you split the work like this."),
  });

export const ProposeChildrenArgsSchema = childrenOf(ProposedChildSchema);
export const ProposeProfiledChildrenArgsSchema = childrenOf(ProfiledChildSchema);

const NodeRef = Text.describe("A node below you: its number (#3), or its exact title.");

export const RemoveNodeArgsSchema = z.strictObject({
  threadId: NodeRef,
  reason: Text.describe("Why the node is no longer needed."),
});

export const MoveNodeArgsSchema = z.strictObject({
  threadId: NodeRef,
  parentId: NodeRef.describe(
    "The new parent: yourself or a node below you, not the moved node or one below it.",
  ),
});

export const UpdateNodeArgsSchema = z
  .strictObject({
    threadId: NodeRef,
    title: Title.optional(),
    brief: Text.optional().describe(
      "The whole new brief. A node that has not started starts from it; a started one gets it as " +
        "its next message.",
    ),
    doneWhen: z
      .array(Text)
      .optional()
      .describe(
        "Everything that must be true at the end, replacing the old list. A started node gets it " +
          "as its next message.",
      ),
    dependsOn: z
      .array(NodeRef)
      .optional()
      .describe(
        "Every node it waits for, replacing the old list. [] waits for none. A node you take out " +
          "stays in buildsOn.",
      ),
    buildsOn: z
      .array(NodeRef)
      .optional()
      .describe(
        "Every sibling it continues without waiting, replacing the old list. A started node takes " +
          "it too: it only changes its place in the tree.",
      ),
    owns: z
      .array(OwnedPathSchema)
      .min(1)
      .optional()
      .describe("Repository paths to add to what a Build node owns."),
  })
  .refine(
    ({ title, brief, doneWhen, dependsOn, buildsOn, owns }) =>
      [title, brief, doneWhen, dependsOn, buildsOn, owns].some((field) => field !== undefined),
    { message: "Give at least one of title, brief, doneWhen, dependsOn, buildsOn, owns" },
  );
export type UpdateNodeArgs = z.output<typeof UpdateNodeArgsSchema>;
