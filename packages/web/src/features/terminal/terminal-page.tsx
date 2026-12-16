import { Button } from "@/components/ui/button";
import { usePanelState } from "@/components/ui/responsive-panel";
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
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type {
  TerminalSessionHolder,
  TerminalTab,
} from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { terminalThreadId } from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { FolderIcon, GitForkIcon, LockIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import type { CardId } from "@pi-canopy/shared/contract/cards/cards";
import {
  useCloseTerminalTab,
  useCompactTerminal,
  useCreateTerminalTab,
  type NewTab,
  useTerminalTabs,
} from "./queries";
import { useTerminalSlashCommands } from "./slash-commands";
import { answerableCards, CardStepper, DeferredHint, stepperCards } from "./terminal-cards";
import { TerminalHeader } from "./terminal-header";
import { holderLabel, TerminalHistory } from "./terminal-history";
import { TerminalModelPicker } from "./terminal-model-picker";
import { useTerminalChatSource } from "./terminal-source";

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
  const history = usePanelState();
  const list = tabs.data ?? [];

  const goTo = (id: string) =>
    void navigate({ to: "/p/$projectId/terminal/$tabId", params: { projectId, tabId: id } });
  const openTab = (from: NewTab = {}) =>
    create.mutate(from, {
      onSuccess: (tab) => {
        history.setOpen(false);
        goTo(tab.id);
      },
      onError: (error) => toast.error(`Couldn't open the tab: ${errorMessage(error)}`),
    });
  const openNew = () => openTab();
  const openHistory = () => {
    const from = document.activeElement;
    history.openFrom(from instanceof HTMLElement ? from : null);
  };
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
    body = (
      <TerminalChat
        key={tab.id}
        projectId={projectId}
        tab={tab}
        onNew={openNew}
        onHistory={openHistory}
        onFork={() => openTab({ resumeId: tab.resumeId, fork: true })}
        forking={create.isPending}
      />
    );
  }

  return (
    <>
      <HeaderSlot>
        <TerminalHeader
          projectId={projectId}
          tabs={list}
          activeId={tabId}
          onNew={openNew}
          onClose={closeTab}
          onHistory={openHistory}
          creating={create.isPending}
        />
      </HeaderSlot>
      {body}
      <TerminalHistory
        projectId={projectId}
        panel={history}
        busy={create.isPending}
        onOpen={(entry, { fork }) => {
          if (!fork && entry.openTabId !== undefined) {
            history.setOpen(false);
            goTo(entry.openTabId);
            return;
          }
          openTab({ resumeId: entry.resumeId, fork });
        }}
      />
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

/**
 * One tab's chat: its transcript on `terminal:<tabId>` and a composer that sends to pi, with the
 * model picker and pi's `/` commands. While the agent waits on cards, the card stepper takes the
 * composer's place.
 */
function TerminalChat({
  projectId,
  tab,
  onNew,
  onHistory,
  onFork,
  forking,
}: {
  projectId: string;
  tab: TerminalTab;
  onNew: () => void;
  onHistory: () => void;
  /** Opens a new tab on a copy of this one's session. */
  onFork: () => void;
  forking: boolean;
}) {
  const sync = useThreadSync(terminalThreadId(tab.id));
  const source = useTerminalChatSource({ projectId, tabId: tab.id });
  const [modelOpen, setModelOpen] = useState(false);
  const compact = useCompactTerminal(tab.id);
  const commands = useTerminalSlashCommands(tab.id, {
    model: () => setModelOpen(true),
    new: onNew,
    resume: onHistory,
    compact: () =>
      compact.mutate(undefined, {
        onSuccess: () => toast.success("Context compacted"),
        onError: (error) => toast.error(`Couldn't compact: ${errorMessage(error)}`),
      }),
  });

  const decisionCards = useStore(sync.store, (state) => state.cards);
  const cards = useMemo(() => answerableCards(decisionCards), [decisionCards]);
  const [skipped, setSkipped] = useState<ReadonlySet<CardId>>(new Set());
  const pending = stepperCards(cards, skipped);
  const deferred = cards.length - pending.length;

  return (
    <section aria-label="Terminal" className={cn(PAGE_FRAME, "flex flex-1 flex-col")}>
      <ChatDropzone
        source={source}
        store={sync.store}
        projectId={projectId}
        commands={commands}
        placeholder="Message pi, / for commands"
        slots={{
          mode: <CwdChip cwd={tab.cwd} />,
          leading: (
            <TerminalModelPicker
              projectId={projectId}
              tab={tab}
              open={modelOpen}
              onOpenChange={setModelOpen}
            />
          ),
        }}
        above={
          deferred > 0 && pending.length === 0 ? (
            <DeferredHint count={deferred} onReview={() => setSkipped(new Set())} />
          ) : undefined
        }
        instead={
          tab.readOnly !== undefined ? (
            <ReadOnlyNotice holder={tab.readOnly.holder} onFork={onFork} forking={forking} />
          ) : pending.length === 0 ? undefined : (
            <CardStepper
              cards={pending}
              total={cards.length}
              onSkip={(card) => setSkipped((set) => new Set(set).add(card.id))}
              onWrite={() => setSkipped(new Set(cards.map((card) => card.id)))}
            />
          )
        }
      >
        <Transcript sync={sync} />
      </ChatDropzone>
    </section>
  );
}

/**
 * Instead of the composer while another pi writes the tab's session: canopy only reads the file,
 * so new turns go to a copy in a new tab.
 */
function ReadOnlyNotice({
  holder,
  onFork,
  forking,
}: {
  holder: TerminalSessionHolder;
  onFork: () => void;
  forking: boolean;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-muted/40 px-3 py-2.5 text-sm"
    >
      <LockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-muted-foreground">
        <span className="font-medium text-foreground">Read-only.</span> {holderLabel(holder)} has
        this session open.
      </p>
      <Button type="button" size="sm" onClick={onFork} disabled={forking}>
        <GitForkIcon aria-hidden />
        Fork into new tab
      </Button>
    </div>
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
