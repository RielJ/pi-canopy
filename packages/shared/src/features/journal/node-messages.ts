/**
 * Messages between pi-engine nodes (option1-rewrite.md slice 30). `report` tells a node's parent
 * what it did, and the user when the node is a tree's HEAD; `message_node` reaches the HEAD of
 * another tree in the same project. Both queue behind the recipient's current turn and start one
 * when it is idle. Questions between nodes keep `ask` and `reply` (`messaging.ts`).
 */
import { z } from "zod";
import { MESSAGE_TEXT_MAX } from "./messaging";

export const REPORT_TOOL_NAME = "report";
export const MESSAGE_NODE_TOOL_NAME = "message_node";

const MessageText = z.string().trim().min(1).max(MESSAGE_TEXT_MAX);

export const ReportArgsSchema = z.strictObject({
  text: MessageText.describe(
    "Markdown. What you did or found, what is left, and what your parent needs to decide. " +
      "Paths, commands and ids in `code`.",
  ),
});
export type ReportArgs = z.infer<typeof ReportArgsSchema>;

export const MessageNodeArgsSchema = z.strictObject({
  to: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("The id or title of another tree's HEAD in this project."),
  text: MessageText.describe("What that tree's HEAD should know or do."),
});
export type MessageNodeArgs = z.infer<typeof MessageNodeArgsSchema>;
