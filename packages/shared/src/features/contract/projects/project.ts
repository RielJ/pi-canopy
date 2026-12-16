import { z } from "zod";
import { ProjectIdSchema } from "../keys";

/** One switcher dot: how many threads of `projectId` need the user. */
export const ProjectNeedsYouSchema = z.object({
  projectId: ProjectIdSchema,
  needsYou: z.number().int().min(0),
});
export type ProjectNeedsYou = z.infer<typeof ProjectNeedsYouSchema>;
