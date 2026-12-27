/** xterm is large, and most visits open no shell, so it has its own chunk. */
export const loadShellTerminal = async () => {
  loaded = await import("./shell-terminal");
  return loaded;
};

let loaded: typeof import("./shell-terminal") | undefined;

/**
 * The chunk if it is here already. `lazy` suspends on its first render even then, and React keeps a
 * fallback up for 300 ms.
 */
export const loadedShellTerminal = () => loaded;

/**
 * Fetches that chunk and its font before a shell opens. A failure only means the shell fetches them
 * itself.
 */
export function preloadShellTerminal(): void {
  loadShellTerminal()
    .then(({ loadShellFont }) => loadShellFont())
    .catch(() => undefined);
}
