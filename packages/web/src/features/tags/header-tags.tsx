import { Button } from "@/components/ui/button";
import { ResponsivePanel, type PanelState } from "@/components/ui/responsive-panel";
import { useThreads } from "@/features/chat-list/queries";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { TagIcon } from "lucide-react";
import { useMemo } from "react";
import { useTagEdit } from "./queries";
import { SuggestionChip, TagChip } from "./tag-chips";
import { TagEditor } from "./tag-editor";
import { useRequestId } from "@/lib/use-request-id";

type ThreadTags = {
  readonly threadId: string;
  readonly rootId: string;
  readonly tags: readonly string[];
  readonly suggestedTags: readonly string[];
};

/**
 * The chat header's tag editor (W11.4): a popover by the control that opened it on a wide screen,
 * a bottom sheet on a phone.
 */
export function TagPanel({ panel, ...thread }: ThreadTags & { panel: PanelState }) {
  return (
    <ResponsivePanel
      panel={panel}
      title="Tags"
      description="Add, remove, accept or dismiss this thread's tags."
      anchor="trigger"
    >
      <TagPanelBody {...thread} />
    </ResponsivePanel>
  );
}

/** The trigger itself, kept apart so the header can place it with the status chips. */
export function TagEditTrigger({ panel, count }: { panel: PanelState; count: number }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={count === 0 ? "Add tags" : "Edit tags"}
      aria-haspopup="dialog"
      aria-expanded={panel.open}
      className="relative text-muted-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-2"
      onClick={(event) => panel.openFrom(event.currentTarget)}
    >
      <TagIcon />
    </Button>
  );
}

/**
 * The thread's tags and the agent's suggestions under the header title, or nothing when there
 * are none. Wide screens accept (`+`) and dismiss (`×`) suggestions in place. On a phone the row
 * is one line and a tap opens the editor sheet, whose chips have room for touch.
 */
export function HeaderTagRow({ panel, ...thread }: ThreadTags & { panel: PanelState }) {
  const phone = useMediaQuery(PHONE_QUERY);
  const { tags, suggestedTags } = thread;
  if (tags.length === 0 && suggestedTags.length === 0) return null;
  if (phone) {
    return (
      <button
        type="button"
        aria-label={`Tags: ${[...tags, ...suggestedTags.map((t) => `${t} (suggested)`)].join(", ")}. Edit tags`}
        className="-mx-1 flex min-h-7 min-w-0 items-center gap-1 overflow-hidden rounded-md px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring [mask-image:linear-gradient(to_right,black_85%,transparent)]"
        onClick={(event) => panel.openFrom(event.currentTarget)}
      >
        {tags.map((tag) => (
          <TagChip key={tag} tag={tag} />
        ))}
        {suggestedTags.map((tag) => (
          <SuggestionChip key={tag} tag={tag} />
        ))}
      </button>
    );
  }
  return <WideTagRow {...thread} />;
}

function WideTagRow({ threadId, tags, suggestedTags }: ThreadTags) {
  const edit = useTagEdit(threadId);
  const requestId = useRequestId();
  return (
    <ul aria-label="Tags" className="flex min-w-0 flex-wrap items-center gap-1 py-0.5">
      {tags.map((tag) => (
        <li key={tag}>
          <TagChip tag={tag} />
        </li>
      ))}
      {suggestedTags.map((tag) => (
        <li key={tag}>
          <SuggestionChip
            tag={tag}
            disabled={edit.isPending}
            onAccept={() => {
              const next = { kind: "accept", tag } as const;
              edit.mutate({ edit: next, requestId: requestId({ threadId, ...next }) });
            }}
            onDismiss={() => {
              const next = { kind: "dismiss", tag } as const;
              edit.mutate({ edit: next, requestId: requestId({ threadId, ...next }) });
            }}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * The editor in the panel. Mounted only while the panel is open, so the graph store's changes
 * don't rerender the header. Autocomplete offers the tags of every thread in the root's graph
 * topic and in the thread list (every root).
 */
function TagPanelBody({ threadId, rootId, tags, suggestedTags }: ThreadTags) {
  const graph = useGraphSubscription(rootId);
  const nodes = useGraphState(graph, (state) => state.nodes);
  const { data: rows } = useThreads(false);
  const existing = useMemo(
    () => [
      ...new Set([
        ...[...nodes.values()].flatMap((node) => node.tags ?? []),
        ...(rows ?? []).flatMap((row) => row.tags ?? []),
      ]),
    ],
    [nodes, rows],
  );
  const phone = useMediaQuery(PHONE_QUERY);
  return (
    <TagEditor
      threadId={threadId}
      tags={tags}
      suggestedTags={suggestedTags}
      existing={existing}
      autoFocus={!phone}
    />
  );
}
