import { z } from "zod";
import { ProjectIdSchema, ThreadIdSchema } from "../keys";
import { RequestIdSchema } from "../route";

/**
 * Shells (sessions spec §5.8): a real terminal, such as `zsh` running `pnpm dev`. Not a pi session.
 * It opens in the project folder, or in the folder the session or agent it belongs to works in.
 */

/** Also its tmux session name, so nothing tmux gives a meaning to (`:`, `.`, `=`, `$`). */
export const ShellIdSchema = z
  .string()
  .regex(/^[a-z0-9-]{1,40}$/)
  .brand<"ShellId">();
export type ShellId = z.infer<typeof ShellIdSchema>;

/**
 * - `not_started`: nothing runs. A new shell, or one whose tmux is gone, as after a reboot.
 * - `asleep`: nothing runs, and its last output is kept for the next key (SH-5).
 * - `idle`: at its prompt.
 * - `running`: a command has the terminal.
 */
export const ShellStateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not_started") }),
  z.object({ kind: z.literal("asleep") }),
  z.object({ kind: z.literal("idle") }),
  z.object({ kind: z.literal("running"), command: z.string().min(1) }),
]);
export type ShellState = z.infer<typeof ShellStateSchema>;

export const ShellTitleSchema = z.string().trim().min(1).max(80);

export const ShellSchema = z.object({
  id: ShellIdSchema,
  projectId: ProjectIdSchema,
  /** The session or agent it was opened from; null for a shell in the project folder. */
  threadId: ThreadIdSchema.nullable(),
  /** The owner's name for it. Null: show the running command, else {@link Shell.program}. */
  title: ShellTitleSchema.nullable(),
  /** `zsh`. */
  program: z.string().min(1),
  /** The folder it starts in, absolute. */
  folder: z.string().min(1),
  /**
   * The node whose worktree {@link Shell.folder} is, and the nodes above it: removing one of them
   * removes the folder and ends the shell (SH-9). Empty for the project folder.
   */
  endsWith: z.array(ThreadIdSchema),
  state: ShellStateSchema,
  /** Opens the same shell in a normal terminal on the machine canopy runs on (SH-4). */
  attachCommand: z.string().min(1),
});
export type Shell = z.infer<typeof ShellSchema>;

export const ShellParamsSchema = z.object({ shellId: ShellIdSchema });

export const ProjectShellsResponseSchema = z.object({ shells: z.array(ShellSchema) });

/** How many shells each device shows now, by its session id. A device with none is left out. */
export const ShellsByDeviceResponseSchema = z.object({
  counts: z.record(z.string(), z.number().int().positive()),
});

export const CreateShellRequestSchema = z.object({
  requestId: RequestIdSchema,
  threadId: ThreadIdSchema.optional(),
});

export const RenameShellRequestSchema = z.object({
  requestId: RequestIdSchema,
  /** Null goes back to the name it gets by itself. */
  title: ShellTitleSchema.nullable(),
});
