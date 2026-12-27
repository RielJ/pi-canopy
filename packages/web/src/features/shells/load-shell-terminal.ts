/** xterm is large, and most visits open no shell, so it has its own chunk. */
export const loadShellTerminal = () => import("./shell-terminal");

/** Fetches that chunk before a shell opens. A failure only means the shell fetches it itself. */
export function preloadShellTerminal(): void {
  loadShellTerminal().catch(() => undefined);
}
