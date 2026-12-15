import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { ChatDropzone } from "@/features/chat/composer/composer";
import { PAGE_FRAME } from "@/features/chat/page-frame";
import { Transcript } from "@/features/chat/transcript/transcript";
import { useThreadSync } from "@/features/sync/sync-provider";
import { HeaderSlot } from "@/lib/header-slot";
import { cn } from "@/lib/utils";
import { terminalThreadId, type TerminalTab } from "@pi-canopy/shared/terminal/terminal-api";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { FolderIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useCloseTerminalTab, useCreateTerminalTab, useTerminalTabs } from "./queries";
import { useTerminalChatSource } from "./terminal-source";
import { TerminalTabStrip } from "./terminal-tabs";

/**
 * The project's Terminal (option1-rewrite.md, "Terminal tab"): plain pi sessions in the project's
 * checkout, outside every tree and the graph. Tabs sit in the header; the open tab is a chat with
 * the same transcript and composer as a thread. Without a tab id it opens the most recent tab.
 */
export function TerminalPage({ projectId, tabId }: { projectId: string; tabId?: string }) {
  const tabs = useTerminalTabs(projectId);
  const create = useCreateTerminalTab(projectId);
  const close = useCloseTerminalTab(projectId);
  const navigate = useNavigate();
  const list = tabs.data ?? [];

  const openNew = () =>
    create.mutate(undefined, {
      onSuccess: (tab) =>
        void navigate({
          to: "/p/$projectId/terminal/$tabId",
          params: { projectId, tabId: tab.id },
        }),
    });
  const closeTab = (tab: TerminalTab) =>
    close.mutate(tab.id, {
      onSuccess: () => {
        if (tab.id !== tabId) return;
        const next = list.filter((other) => other.id !== tab.id).at(-1);
        void navigate(
          next === undefined
            ? { to: "/p/$projectId/terminal", params: { projectId } }
            : { to: "/p/$projectId/terminal/$tabId", params: { projectId, tabId: next.id } },
        );
      },
    });

  const tab = list.find((candidate) => candidate.id === tabId);
  let body: ReactNode = null;
  if (tabs.isError) {
    body = <Notice title="Terminal tabs didn't load">{tabs.error.message}</Notice>;
  } else if (tabs.data === undefined) {
    body = null;
  } else if (tabId === undefined) {
    const recent = list.toSorted((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
    body =
      recent === undefined ? (
        <Notice
          title="No tabs open"
          action={
            <Button type="button" onClick={openNew} disabled={create.isPending}>
              New tab
            </Button>
          }
        >
          A tab runs pi in this project's checkout, with your pi extensions, skills and settings.
        </Notice>
      ) : (
        <Navigate
          to="/p/$projectId/terminal/$tabId"
          params={{ projectId, tabId: recent.id }}
          replace
        />
      );
  } else if (tab === undefined) {
    body = <Notice title="This tab is closed">Its session is still in History.</Notice>;
  } else {
    body = <TerminalChat key={tab.id} projectId={projectId} tab={tab} />;
  }

  return (
    <>
      <HeaderSlot>
        <TerminalTabStrip
          projectId={projectId}
          tabs={list}
          activeId={tabId}
          onNew={openNew}
          onClose={closeTab}
          creating={create.isPending}
        />
      </HeaderSlot>
      {body}
    </>
  );
}

function Notice({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      {action === undefined ? null : <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** One tab's chat: its transcript on `terminal:<tabId>` and a composer that sends to pi. */
function TerminalChat({ projectId, tab }: { projectId: string; tab: TerminalTab }) {
  const sync = useThreadSync(terminalThreadId(tab.id));
  const source = useTerminalChatSource({ projectId, tabId: tab.id });
  return (
    <section aria-label="Terminal" className={cn(PAGE_FRAME, "flex flex-1 flex-col")}>
      <ChatDropzone
        source={source}
        store={sync.store}
        projectId={projectId}
        placeholder="Message pi"
        slots={{ mode: <CwdChip cwd={tab.cwd} /> }}
      >
        <Transcript sync={sync} />
      </ChatDropzone>
    </section>
  );
}

/** The tab's working folder: its last segment, the full path on hover. */
function CwdChip({ cwd }: { cwd: string }) {
  const name = cwd.split("/").findLast((segment) => segment !== "") ?? cwd;
  return (
    <span
      title={cwd}
      className="flex h-9 min-w-0 shrink items-center gap-1.5 px-1.5 text-sm font-medium text-muted-foreground"
    >
      <FolderIcon aria-hidden className="size-4 shrink-0" />
      <span className="sr-only">Working folder </span>
      <span className="truncate font-mono text-xs">{name}</span>
    </span>
  );
}
