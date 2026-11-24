import { z } from "zod";

/**
 * Names a thread or plan node picks (loop factory FR-I4). A leaf module: `thread-doc.ts` and
 * `plan.ts` both import it. Whether a name exists is checked server-side.
 */

/** A skill name as pi's frontmatter `name` (FR-S1). */
export const SkillNameSchema = z.string().trim().min(1).max(200);
export type SkillName = z.infer<typeof SkillNameSchema>;

/** An extension id as `ExtensionView.id` (FR-E1). */
export const ExtensionIdSchema = z.string().trim().min(1).max(500);
export type ExtensionId = z.infer<typeof ExtensionIdSchema>;
