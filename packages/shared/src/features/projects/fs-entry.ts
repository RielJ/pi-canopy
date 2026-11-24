import { z } from "zod";
import { AbsolutePathSchema } from "./project";

/**
 * The Add project folder browser (loop factory spec FR-P10). Only directories under the browse
 * roots are listed; symlinks are resolved before the check.
 */
export const FsEntrySchema = z.object({
  /** The folder's base name. */
  name: z.string().min(1),
  /** Absolute realpath. */
  path: AbsolutePathSchema,
  /** The folder is a git repo (has `.git`). */
  isGit: z.boolean(),
});
export type FsEntry = z.infer<typeof FsEntrySchema>;
