/** Arguments of the tools that add and edit children. Their field texts are what the model reads. */
import { OwnedPathSchema } from "@pi-canopy/shared/plans/owned-path";
import { ThreadModeSchema } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";

/** Children one `propose_children` call may add. */
export const MAX_CHILDREN_PER_CALL = 12;

const Title = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1);

const ProposedChildSchema = z.strictObject({
  title: Title.describe("Short title for the node card. Unique among your children."),
  brief: Text.describe(
    "The child's first message: the goal, the acceptance bar, what is out of scope, and the " +
      "context it needs. It sees nothing else of your conversation.",
  ),
  mode: ThreadModeSchema.describe("build to change code; discuss to explore and decide."),
  lead: z
    .boolean()
    .optional()
    .describe("true when the child splits its work into children of its own. Default false."),
  dependsOn: z
    .array(z.int().min(0))
    .optional()
    .describe(
      "Children in this call that must be done first, by their index in the list (0 is first).",
    ),
  dependsOnTitles: z
    .array(Title)
    .optional()
    .describe("Children you added in earlier calls that must be done first, by exact title."),
  owns: z
    .array(OwnedPathSchema)
    .optional()
    .describe(
      "Build children: the repository path prefixes this child changes (src/auth, docs/api.md).",
    ),
});
export type ProposedChild = z.output<typeof ProposedChildSchema>;

export const ProposeChildrenArgsSchema = z.strictObject({
  children: z
    .array(ProposedChildSchema)
    .min(1)
    .max(MAX_CHILDREN_PER_CALL)
    .refine(
      (children) => new Set(children.map((child) => child.title)).size === children.length,
      "Each child needs its own title.",
    ),
});

const NodeRef = Text.describe("A node below you: its id from list_nodes, or its exact title.");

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
    dependsOn: z
      .array(NodeRef)
      .optional()
      .describe("Every node it waits for, replacing the old list. [] waits for none."),
    owns: z
      .array(OwnedPathSchema)
      .min(1)
      .optional()
      .describe("Repository paths to add to what a Build node owns."),
  })
  .refine(
    ({ title, brief, dependsOn, owns }) =>
      [title, brief, dependsOn, owns].some((field) => field !== undefined),
    { message: "Give at least one of title, brief, dependsOn, owns" },
  );
export type UpdateNodeArgs = z.output<typeof UpdateNodeArgsSchema>;
