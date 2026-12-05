import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ReactNode } from "react";
import { isPanelTab, usePanelTab, type PanelTab } from "./panel-tab";

const LABELS = {
  overview: "Overview",
  lineage: "Lineage",
} as const satisfies Record<PanelTab, string>;

/**
 * The side panel's tabs (chat side panel SP-1 to SP-4). Each tab scrolls on its own; the tab last
 * chosen on this device opens first.
 */
export function PanelTabs({
  overview,
  lineage,
  opensOn,
}: {
  overview: ReactNode;
  lineage: ReactNode;
  /** The tab to open on instead of the remembered one: the mobile sheet's openers ask for Lineage. */
  opensOn?: PanelTab;
}) {
  const [tab, setTab] = usePanelTab(opensOn);
  const panes = { overview, lineage } as const satisfies Record<PanelTab, ReactNode>;
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (isPanelTab(value)) setTab(value);
      }}
      className="min-h-0 flex-1 gap-3"
    >
      <TabsList variant="line" className="mx-1 h-8 shrink-0">
        {Object.entries(LABELS).map(([value, label]) => (
          <TabsTrigger key={value} value={value} className="px-2 text-xs pointer-coarse:h-10">
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {Object.entries(panes).map(([value, pane]) => (
        <TabsContent
          key={value}
          value={value}
          className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1"
        >
          {pane}
        </TabsContent>
      ))}
    </Tabs>
  );
}
