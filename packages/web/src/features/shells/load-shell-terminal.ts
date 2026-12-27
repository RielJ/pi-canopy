/** xterm is large, and most visits open no shell, so it has its own chunk. */
export const loadShellTerminal = () => import("./shell-terminal");

/**
 * Fetches that chunk and its font before a shell opens. A failure only means the shell fetches them
 * itself.
 */
export function preloadShellTerminal(): void {
  loadShellTerminal()
    .then(({ loadShellFont }) => loadShellFont())
    .catch(() => undefined);
}
