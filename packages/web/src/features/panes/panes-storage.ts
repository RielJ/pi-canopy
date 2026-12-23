import { PaneLayoutSchema, type PaneLayout } from "./layout";

/** What this device remembers about its panes (sessions spec PA-5, PA-6), in localStorage. */

const KEYS_OFF = "pi-canopy.pane-keys-off";
const layoutKey = (projectId: string) => `pi-canopy.panes.${projectId}`;

/** The project's saved layout; undefined when there is none, or an older version's that no longer fits. */
export function loadLayout(projectId: string): PaneLayout | undefined {
  const saved = localStorage.getItem(layoutKey(projectId));
  if (saved === null) return undefined;
  try {
    return PaneLayoutSchema.safeParse(JSON.parse(saved)).data;
  } catch {
    return undefined;
  }
}

export function saveLayout(projectId: string, layout: PaneLayout): void {
  localStorage.setItem(layoutKey(projectId), JSON.stringify(layout));
}

/** The `Ctrl-a` keys are on until this device switches them off. */
export function arePaneKeysOn(): boolean {
  return localStorage.getItem(KEYS_OFF) === null;
}

export function setPaneKeysOn(isOn: boolean): void {
  if (isOn) localStorage.removeItem(KEYS_OFF);
  else localStorage.setItem(KEYS_OFF, "1");
}
