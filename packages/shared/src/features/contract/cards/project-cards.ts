import { z } from "zod";
import {
  CardIdSchema,
  CardPromptSchema,
  CardSourceSchema,
  CardStateSchema,
} from "../../engine/cards";
import { TsSchema } from "../keys";

/**
 * A card of a Terminal tab (extension dialog, approval, ask), without `owner` and `holdUntil`
 * (0 reads). The refinements of the old schema stay on the server, which builds the cards.
 */
export const ProjectCardSchema = z.object({
  id: CardIdSchema,
  source: CardSourceSchema,
  prompt: CardPromptSchema,
  status: CardStateSchema,
  createdAt: TsSchema,
});
export type ProjectCard = z.infer<typeof ProjectCardSchema>;

export const ListProjectCardsResponseSchema = z.object({ cards: z.array(ProjectCardSchema) });
export type ListProjectCardsResponse = z.infer<typeof ListProjectCardsResponseSchema>;

export const AnswerProjectCardResponseSchema = z.object({
  card: ProjectCardSchema,
  /** False when the session had already parked: the answer starts a resume prompt instead. */
  deliveredLive: z.boolean(),
});
export type AnswerProjectCardResponse = z.infer<typeof AnswerProjectCardResponseSchema>;
