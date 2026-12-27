/**
 * The "By node" dock (pi-kit NY-1, NY-2): what this thread and the nodes below it ask the user, one
 * tab per node. The thread's own approvals and prompts are in the stepper instead. Answers are
 * drafts until Send, which sends the ready ones of the open tab to their node. An answer to a node
 * below does not wake the thread itself (NY-3).
 */
import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ThreadSync } from "@/features/sync/thread-store";
import { DockItemView } from "./dock-item";
import { type DockGroup, dockGroups, nodePath, readyItems, sendLabel } from "./drafts";
import { NodeLink } from "./node-link";
import { useSendAnswers } from "./send-answers";

export function NeedsYouDock({
  threadId,
  store,
}: {
  threadId: ThreadId;
  store: ThreadSync["store"];
}) {
  const view = useStore(store, (state) => state.needsYou);
  const groups = useMemo(() => dockGroups(view, threadId), [view, threadId]);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, CardAnswer>>(new Map());
  const [picked, setPicked] = useState<string | undefined>();
  const [isMinimized, setIsMinimized] = useState(false);
  const { sent, errors, send } = useSendAnswers(threadId);
  const current = groups.find(({ node }) => node.threadId === picked) ?? groups[0];
  if (current === undefined) return null;

  const isOwn = (group: DockGroup) => group.node.threadId === threadId;
  const tabName = (group: DockGroup) => (isOwn(group) ? "This chat" : nodePath(group.node));
  const total = groups.reduce((sum, { items }) => sum + items.length, 0);
  const setDraft = (key: string, draft: CardAnswer | undefined) =>
    setDrafts((all) => {
      const next = new Map(all);
      if (draft === undefined) next.delete(key);
      else next.set(key, draft);
      return next;
    });

  return (
    <section
      aria-label="Waiting on you in this tree"
      data-role="needs-you-dock"
      className="mx-auto mb-2 w-[calc(100%-2rem)] max-w-[calc(48rem-2rem)] rounded-xl border bg-card text-card-foreground"
    >
      <Tabs value={current.node.threadId} onValueChange={setPicked} className="gap-0">
        <div className="flex min-w-0 items-center gap-2 px-3 py-1.5">
          <span className="shrink-0 text-xs font-medium tabular-nums">{total} waiting</span>
          {isMinimized ? (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {groups.length === 1 ? tabName(current) : `${groups.length} nodes`}
            </span>
          ) : (
            <div className="min-w-0 flex-1 overflow-x-auto">
              <TabsList variant="line" aria-label="Nodes waiting on you">
                {groups.map((group) => (
                  <TabsTrigger
                    key={group.node.threadId}
                    value={group.node.threadId}
                    title={tabName(group)}
                  >
                    <span className="max-w-48 truncate">{tabName(group)}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {group.items.length}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
          )}
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-expanded={!isMinimized}
            aria-label={isMinimized ? "Show the asks" : "Hide the asks"}
            onClick={() => setIsMinimized((value) => !value)}
          >
            {isMinimized ? <ChevronUpIcon /> : <ChevronDownIcon />}
          </Button>
        </div>
        {isMinimized ? null : (
          <TabsContent value={current.node.threadId} className="border-t">
            <ul className="flex max-h-[40dvh] flex-col divide-y overflow-y-auto">
              {current.items.map((item) => (
                <DockItemView
                  key={item.card.key}
                  item={item}
                  draft={drafts.get(item.card.key)}
                  busy={sent.has(item.card.key)}
                  error={errors.get(item.card.key)}
                  onDraft={(draft) => setDraft(item.card.key, draft)}
                />
              ))}
            </ul>
            <DockFooter
              group={current}
              isOwn={isOwn(current)}
              ready={readyItems(
                current.items.filter(({ card }) => !sent.has(card.key)),
                drafts,
              )}
              onSend={send}
            />
          </TabsContent>
        )}
      </Tabs>
    </section>
  );
}

function DockFooter({
  group: { node, items },
  isOwn,
  ready,
  onSend,
}: {
  group: DockGroup;
  /** The page's own thread asks, so there is no other node to name or open. */
  isOwn: boolean;
  ready: ReturnType<typeof readyItems>;
  onSend: ReturnType<typeof useSendAnswers>["send"];
}) {
  const label = sendLabel(ready.length, items.length);
  const receiver = isOwn ? "this chat" : node.title;
  return (
    <div className="flex items-center gap-3 border-t px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        Goes to {receiver}
      </span>
      {isOwn ? null : <NodeLink node={node}>Open node</NodeLink>}
      <Button
        type="button"
        size="sm"
        disabled={ready.length === 0}
        aria-label={`${label} to ${receiver}`}
        className="h-9 pointer-coarse:h-11"
        onClick={() => onSend(ready)}
      >
        {label}
      </Button>
    </div>
  );
}
