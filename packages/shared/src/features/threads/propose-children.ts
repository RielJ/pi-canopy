/**
 * `propose_children` (option1-rewrite.md slice 31): a pi tree's HEAD or a sub-head adds child nodes
 * below itself. Unlike `propose_threads` there is no plan card: the children exist when the call
 * returns, and the ones with nothing to wait for start at once, up to the tree's wave cap.
 */
import { z } from "zod";
import { OwnedPathSchema } from "./plan-structure";

export const PROPOSE_CHILDREN_TOOL_NAME = "propose_children";

/** Children one call may add. */
export const MAX_CHILDREN_PER_CALL = 12;

const Title = z.string().trim().min(1).max(200);

export const ProposedChildSchema = z.strictObject({
  title: Title.describe("Short title for the node card. Unique among your children."),
  brief: z
    .string()
    .trim()
    .min(1)
    .describe(
      "The child's first message: the goal, the acceptance bar, what is out of scope, and the " +
        "context it needs. It sees nothing else of your conversation.",
    ),
  mode: z
    .enum(["build", "discuss"])
    .describe("build to change code; discuss to explore and decide."),
  lead: z
    .boolean()
    .optional()
    .describe(
      "true when the child splits its work into children of its own (a sub-head). Default false.",
    ),
  dependsOnTitles: z
    .array(Title)
    .optional()
    .describe(
      "Titles of your children, in this call or earlier ones, that must be done before this one " +
        "starts. Exact titles.",
    ),
  owns: z
    .array(OwnedPathSchema)
    .optional()
    .describe(
      "Build children: the repository path prefixes this child changes (src/auth, " +
        "docs/api.md). A write into another live node's owns goes through with a warning to " +
        "both. Leave it off for discuss children.",
    ),
});
export type ProposedChild = z.infer<typeof ProposedChildSchema>;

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
export type ProposeChildrenArgs = z.infer<typeof ProposeChildrenArgsSchema>;
