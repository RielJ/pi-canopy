/** Arguments of the tools that add and edit children. Their field texts are what the model reads. */
import { MAX_SPLIT_AGENTS } from "@pi-canopy/shared/cards/split";
import { OwnedPathSchema } from "@pi-canopy/shared/plans/owned-path";
import { TaskSlugSchema } from "@pi-canopy/shared/tasks/task";
import { ThreadModeSchema } from "@pi-canopy/shared/threads/thread-fields";
import { AfterDropSchema } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";

/** Children one `propose_children` call may add. */
export const MAX_CHILDREN_PER_CALL = MAX_SPLIT_AGENTS;

const Title = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1);

export const ChildTaskSchema = TaskSlugSchema.optional().describe(
  "The open project task this is the work of, by slug (search_tasks). Canopy links it, so the user " +
    "sees who works on it, and marks it done when the work is merged.",
);

const WaitsForSchema = z.array(
  z.strictObject({
    node: Text.describe("Its ID (3A.4A), or its exact title."),
    need: Text.max(300).describe(
      "What is needed from it, in a few words: the shared colour file. The waiting node reads this " +
        "in its brief.",
    ),
    until: z
      .enum(["done", "handed_over"])
      .optional()
      .describe(
        "done (default): until that node is done; its report comes along, and the code of a Build " +
          "node. handed_over: only until that node hands over this one thing, while it works on. " +
          "Its code does not come along, so use done for files that must be on the branch.",
      ),
  }),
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
  after: Text.optional().describe(
    "The child of yours it comes after: the one whose work it continues, fixes or checks, done ones " +
      "too. By ID (3A.4A), or by exact title, also of a child in this call. It starts when that one " +
      "is done, from its code. From your second call on, give this, `before` or `independent`.",
  ),
  independent: z
    .boolean()
    .optional()
    .describe("true when it is new work that comes after none of your children."),
  before: Text.optional().describe(
    "A child of an earlier call that has not started. This one takes its place, and that child then " +
      "comes after this one.",
  ),
  waitsFor: WaitsForSchema.optional().describe(
    "Other nodes that must be done first, besides `after`: any node of the tree, or a child in this " +
      "call. This does not change its place.",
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

const NodeRef = Text.describe("A node below you: its ID (3A.4A), or its exact title.");

export const RemoveNodeArgsSchema = z.strictObject({
  threadId: NodeRef,
  reason: Text.describe("Why the node is no longer needed."),
  after: AfterDropSchema.optional().describe(
    "What happens to the nodes that come after it and have not started. stay (default): they keep " +
      "their place. up: they take its place. drop: they are removed too, with the ones after them. " +
      "With stay and up they wait for what it still waited for.",
  ),
});

export const MoveNodeArgsSchema = z
  .strictObject({
    threadId: NodeRef,
    after: NodeRef.optional().describe(
      "The node it comes after from now on, with the same lead. It waits for that one instead of " +
        "the one it came after.",
    ),
    before: NodeRef.optional().describe(
      "The node it goes in front of, with the same lead and not started either.",
    ),
    independent: z.literal(true).optional().describe("It comes after no node any more."),
    only: z
      .boolean()
      .optional()
      .describe(
        "true: the nodes after it stay and close the gap. Default: they move along with it.",
      ),
  })
  .refine(
    ({ after, before, independent }) =>
      [after, before, independent].filter((place) => place !== undefined).length === 1,
    { message: "Give one of after, before, independent" },
  );
export type MoveNodeArgs = z.output<typeof MoveNodeArgsSchema>;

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
    waitsFor: WaitsForSchema.optional().describe(
      "Every node it waits for besides the one it comes after, replacing the old list. [] waits for " +
        "none of them. Its place in the tree stays.",
    ),
    startEarly: z
      .boolean()
      .optional()
      .describe(
        "true: it does not wait for the node it comes after. Its place stays. false: it waits again.",
      ),
    owns: z
      .array(OwnedPathSchema)
      .min(1)
      .optional()
      .describe("Repository paths to add to what a Build node owns."),
  })
  .refine(
    ({ threadId: _threadId, ...fields }) =>
      Object.values(fields).some((field) => field !== undefined),
    { message: "Give at least one of title, brief, doneWhen, waitsFor, startEarly, owns" },
  );
export type UpdateNodeArgs = z.output<typeof UpdateNodeArgsSchema>;
