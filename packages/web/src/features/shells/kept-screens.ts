export type KeptScreens<T> = {
  /** The screen kept under `id`. The caller has it alone until it gives it back. */
  take(id: string): T | undefined;
  /** Keep a screen as the newest; past the limit the oldest goes. */
  keep(id: string, screen: T): void;
  clear(): void;
};

/** The screens of the shells left last, so going back to one shows it before it is connected. */
export function createKeptScreens<T extends { dispose(): void }>(limit: number): KeptScreens<T> {
  const screens = new Map<string, T>();
  const drop = (id: string) => {
    screens.get(id)?.dispose();
    screens.delete(id);
  };
  return {
    take(id) {
      const screen = screens.get(id);
      screens.delete(id);
      return screen;
    },
    keep(id, screen) {
      // Two panes may have shown the same shell.
      drop(id);
      screens.set(id, screen);
      for (const old of [...screens.keys()].slice(0, -limit)) drop(old);
    },
    clear() {
      for (const id of screens.keys()) drop(id);
    },
  };
}
