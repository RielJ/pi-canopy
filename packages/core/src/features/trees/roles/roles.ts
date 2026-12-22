/**
 * A node's role decides two things: the canopy tools it gets (`tools/tool-list.ts`) and its system
 * prompt (`prompts.ts`). Nothing else reads it.
 */
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { z } from "zod";

/**
 * `lead` splits work into children; `build` changes code; `discuss` explores and decides; `driver`
 * plans one feature with the user (`grow/start-driver.ts`).
 */
export const ThreadRoleSchema = z.enum(["lead", "build", "discuss", "driver"]);
export type ThreadRole = z.infer<typeof ThreadRoleSchema>;

/** The role of a thread created without one: a tree's head leads, any other follows its mode. */
export function defaultRole(thread: {
  readonly parentId: string | null;
  readonly mode: ThreadMode;
}): ThreadRole {
  return thread.parentId === null ? "lead" : thread.mode;
}
