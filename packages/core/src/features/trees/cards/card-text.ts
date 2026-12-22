import { CARD_TEXT_MAX } from "@pi-canopy/shared/cards/cards";

/** The text, cut to what one text of a card holds. */
export const clipCardText = (text: string): string =>
  text.length <= CARD_TEXT_MAX ? text : `${text.slice(0, CARD_TEXT_MAX - 1)}…`;
