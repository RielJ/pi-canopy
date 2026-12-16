import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { TerminalTab } from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, HistoryIcon, PlusIcon, XIcon } from "lucide-react";
import { TerminalTabStrip } from "./terminal-tabs";

/** Touch targets: menu rows grow to 40 px on a coarse pointer. */
const ITEM_CLASS = "pointer-coarse:min-h-10";

interface TabsProps {
  projectId: string;
  tabs: readonly TerminalTab[];
  activeId: string | undefined;
  onNew: () => void;
  onClose: (tab: TerminalTab) => void;
  onHistory: () => void;
  creating: boolean;
}

/**
 * The Terminal's header slot: the tab strip from `sm` up; on a phone the tabs collapse into one
 * dropdown named after the open tab, with New tab and Close tab.
 */
export function TerminalHeader(props: TabsProps) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className="hidden min-w-0 sm:block">
        <TerminalTabStrip {...props} />
      </div>
      <div className="min-w-0 sm:hidden">
        <TabMenu {...props} />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="History"
        title="History"
        onClick={props.onHistory}
        className="shrink-0 text-muted-foreground pointer-coarse:size-10"
      >
        <HistoryIcon aria-hidden />
      </Button>
    </div>
  );
}

function TabMenu({
  projectId,
  tabs,
  activeId,
  onNew,
  onClose,
  creating,
}: Omit<TabsProps, "onHistory">) {
  const navigate = useNavigate();
  const active = tabs.find((tab) => tab.id === activeId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-label={`Terminal tab: ${active?.title ?? "none"}. Switch tab`}
          className="h-9 max-w-[60vw] min-w-0 gap-1 px-2 text-sm font-medium"
        >
          <span className="truncate">{active?.title ?? "Terminal"}</span>
          {tabs.length > 1 ? (
            <span className="text-xs text-muted-foreground tabular-nums">{tabs.length}</span>
          ) : null}
          <ChevronDownIcon aria-hidden className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[min(18rem,calc(100vw-1rem))]">
        {tabs.length > 0 ? (
          <DropdownMenuRadioGroup
            value={activeId ?? ""}
            onValueChange={(tabId) =>
              void navigate({ to: "/p/$projectId/terminal/$tabId", params: { projectId, tabId } })
            }
          >
            {tabs.map((tab) => (
              <DropdownMenuRadioItem key={tab.id} value={tab.id} className={ITEM_CLASS}>
                <span className="truncate">{tab.title}</span>
                {tab.status === "waiting" ? (
                  <span className="ml-auto text-xs text-status-attention">waiting</span>
                ) : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ) : null}
        {tabs.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem className={ITEM_CLASS} disabled={creating} onSelect={onNew}>
          <PlusIcon aria-hidden />
          New tab
        </DropdownMenuItem>
        {active === undefined ? null : (
          <DropdownMenuItem className={ITEM_CLASS} onSelect={() => onClose(active)}>
            <XIcon aria-hidden />
            Close tab
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
