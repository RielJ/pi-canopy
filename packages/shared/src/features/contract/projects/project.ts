import { z } from "zod";
import { ProjectIdSchema } from "../keys";

/** One switcher dot: how many threads of `projectId` need the user. */
export const ProjectNeedsYouSchema = z.object({
  projectId: ProjectIdSchema,
  needsYou: z.number().int().min(0),
});
export type ProjectNeedsYou = z.infer<typeof ProjectNeedsYouSchema>;

/** An absolute filesystem path. The server never resolves a relative one. */
export const AbsolutePathSchema = z.string().startsWith("/", { message: "path must be absolute" });
export type AbsolutePath = z.infer<typeof AbsolutePathSchema>;

export const ProjectNameSchema = z.string().trim().min(1).max(200);

/** A git branch name as the user typed it; the server checks it exists. */
export const BranchNameSchema = z.string().trim().min(1).max(255);
