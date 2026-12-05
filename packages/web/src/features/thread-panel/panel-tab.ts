import { useState } from "react";
import { z } from "zod";

export const PANEL_TABS = ["overview", "files", "lineage"] as const;
const PanelTabSchema = z.enum(PANEL_TABS);
export type PanelTab = z.infer<typeof PanelTabSchema>;

const KEY = "pi-canopy.thread-panel.tab";

function readTab(): PanelTab {
  try {
    const parsed = PanelTabSchema.safeParse(localStorage.getItem(KEY));
    return parsed.success ? parsed.data : "overview";
  } catch {
    return "overview";
  }
}

/** True when `value` names a panel tab; Radix hands tab changes over as plain strings. */
export function isPanelTab(value: string): value is PanelTab {
  return PanelTabSchema.safeParse(value).success;
}

/**
 * The side panel's open tab (SP-2): Overview first, then the last tab chosen on this device, for
 * every thread. `opensOn` overrides the remembered tab for a panel opened to show one tab.
 */
export function usePanelTab(opensOn?: PanelTab) {
  const [tab, setTab] = useState(() => opensOn ?? readTab());
  const choose = (next: PanelTab) => {
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Storage full or blocked: the tab still changes, it is just not remembered.
    }
    setTab(next);
  };
  return [tab, choose] as const;
}
