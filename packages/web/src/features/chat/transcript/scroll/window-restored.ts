let isRestored = false;

/** A chat that was hidden put the window back where its reader left it, or was hidden again. */
export function setWindowRestored(next: boolean): void {
  isRestored = next;
}

/**
 * Whether the navigation that just rendered showed such a chat; asking forgets it. The router
 * would scroll the window to its top then.
 */
export function takeWindowRestored(): boolean {
  const taken = isRestored;
  isRestored = false;
  return taken;
}
