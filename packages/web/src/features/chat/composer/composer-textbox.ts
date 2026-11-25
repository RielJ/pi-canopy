/** The composer's message textbox id, so a card in the transcript can move focus to it. */
export const COMPOSER_TEXTBOX_ID = "composer-message-text";

/** Focus the open chat's message textbox; a no-op when the page has none. */
export function focusComposer(): void {
  const textbox = document.getElementById(COMPOSER_TEXTBOX_ID);
  if (textbox instanceof HTMLElement) textbox.focus();
}
