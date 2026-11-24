import { create } from "zustand";

/**
 * Whether an install, update or uninstall answered `toolsNeedRestart` (FR-28, W3.6) since the last
 * restart. The banner also shows for any extension row with `toolsNeedRestart`; this covers the
 * cases a list does not (an uninstalled package has no row left).
 */
interface RestartNeededState {
  needed: boolean;
}

export const useRestartNeeded = create<RestartNeededState>(() => ({ needed: false }));

/** Call with an install, update or uninstall response's `toolsNeedRestart`. */
export function noteToolsNeedRestart(toolsNeedRestart: boolean) {
  if (toolsNeedRestart) useRestartNeeded.setState({ needed: true });
}

/** After a restart: the new server loaded every tool. */
export function clearRestartNeeded() {
  useRestartNeeded.setState({ needed: false });
}
