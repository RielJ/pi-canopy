import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ReactNode } from "react";
import { isPanelTab, usePanelTab, type PanelTab } from "./panel-tab";

const LABELS = {
  overview: "Overview",
  files: "Files",
  lineage: "Lineage",
} as const satisfies Record<PanelTab, string>;

/**
 * The side panel's tabs (chat side panel SP-1 to SP-4). Each tab scrolls on its own; the tab last
 * chosen on this device opens first.
 */
/** The panes the lineage components host without knowing them. */
export type ThreadPanes = {
  readonly overview: ReactNode;
  readonly files: ReactNode;
  /** Changed files the Files tab lists; shown beside its label once known and above zero. */
  readonly filesCount?: number;
};

export function PanelTabs({
  panes: hosted,
  lineage,
  opensOn,
}: {
  panes: ThreadPanes;
  lineage: ReactNode;
  /** The tab to open on instead of the remembered one: the mobile sheet's openers ask for Lineage. */
  opensOn?: PanelTab;
}) {
  const [tab, setTab] = usePanelTab(opensOn);
  const panes = {
    overview: hosted.overview,
    files: hosted.files,
    lineage,
  } as const satisfies Record<PanelTab, ReactNode>;
  const counts: Partial<Record<PanelTab, number>> = { files: hosted.filesCount };
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (isPanelTab(value)) setTab(value);
      }}
      className="min-h-0 flex-1 gap-3"
    >
      <TabsList variant="line" className="mx-1 h-8 shrink-0 focus-visible:outline-0">
        {Object.entries(LABELS).map(([value, label]) => {
          const count = isPanelTab(value) ? counts[value] : undefined;
          return (
            <TabsTrigger key={value} value={value} className="px-2 text-xs pointer-coarse:h-10">
              {label}
              {count === undefined || count === 0 ? null : (
                <>
                  <span
                    aria-hidden
                    className="bg-muted text-muted-foreground rounded-full px-1.5 text-[11px] leading-4 font-medium tabular-nums"
                  >
                    {count}
                  </span>
                  <span className="sr-only">, {count} changed</span>
                </>
              )}
            </TabsTrigger>
          );
        })}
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
