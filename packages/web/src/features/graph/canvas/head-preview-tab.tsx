import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyText } from "@/features/files/copy-button";
import {
  isActive,
  isSettling,
  usePreviewActions,
  useThreadPreviews,
} from "@/features/thread-panel/overview/previews-queries";
import { shortUrl } from "@/features/thread-panel/overview/previews-section";
import { cn } from "@/lib/utils";
import type { PreviewCommand, PreviewView } from "@pi-canopy/shared/contract/previews/preview";
import { ArrowUpRightIcon, CopyIcon, PlayIcon, RotateCcwIcon, SquareIcon } from "lucide-react";
import type { Emphasis } from "./graph-context";

/** The preview the tab shows: the newest one still running, coming up, or failed. */
export function shownPreview(previews: readonly PreviewView[]): PreviewView | undefined {
  const newest = previews[0];
  if (newest === undefined || newest.state === "stopped") return undefined;
  return newest;
}

/** `mac:7431` for a tailnet URL; `this Mac :7431` when only the local proxy serves it. */
export function previewLinkText(preview: Pick<PreviewView, "url" | "localUrl">): string {
  if (preview.url !== null) return shortUrl(preview.url);
  const port = URL.canParse(preview.localUrl) ? new URL(preview.localUrl).port : "";
  return port === "" ? "this Mac" : `this Mac :${port}`;
}

/** Tab chrome: flush with the card's top border, at its top right. `nodrag nopan` for React Flow. */
const TAB =
  "nodrag nopan pointer-events-auto absolute right-3 bottom-full z-10 flex h-6 max-w-[calc(100%-1.5rem)] items-center gap-1.5 rounded-t-md border border-b-0 bg-card text-micro text-card-foreground";

const DOT = "size-1.5 shrink-0 rounded-full";

/**
 * A HEAD's preview tab (`.pi/plans/preview-spec.md`): Run preview at rest, then the state, the
 * link with Copy and Stop while it runs, and Retry when it failed. It sits outside the card's
 * button, like the tree-wait chip, so its controls never open the chat. Hidden when the project
 * has no preview commands or the thread has no repo; the Overview's Previews fold links to them.
 */
export function HeadPreviewTab({ threadId, emphasis }: { threadId: string; emphasis: Emphasis }) {
  const previews = useThreadPreviews(threadId);
  const actions = usePreviewActions(threadId);
  const data = previews.data;
  if (data === undefined || !data.available || data.entries.length === 0) return null;
  const preview = shownPreview(data.previews);
  const dim = emphasis === "dim" && "opacity-60";

  if (preview === undefined) {
    return (
      <div data-testid="head-preview-tab" className={cn(TAB, "px-0.5", dim)}>
        <RunButton
          entries={data.entries}
          pending={actions.start.isPending}
          onRun={(name) => actions.start.mutate(name)}
        />
      </div>
    );
  }

  const stop = (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      disabled={actions.stop.isPending}
      onClick={() => actions.stop.mutate(preview.id)}
      aria-label={`Stop preview ${preview.name}`}
      title="Stop"
      className="hover:text-destructive"
    >
      <SquareIcon aria-hidden />
    </Button>
  );

  if (isSettling(preview.state)) {
    return (
      <div data-testid="head-preview-tab" className={cn(TAB, "pr-0.5 pl-2", dim)}>
        <span
          aria-hidden
          className={cn(DOT, "animate-pulse bg-status-attention motion-reduce:animate-none")}
        />
        <span className="font-medium">Starting</span>
        <code className="min-w-0 truncate font-mono text-muted-foreground">{preview.name}</code>
        {stop}
      </div>
    );
  }

  if (preview.state === "failed") {
    return (
      <div data-testid="head-preview-tab" className={cn(TAB, "pr-0.5 pl-2", dim)}>
        <span aria-hidden className={cn(DOT, "bg-status-failed")} />
        <span className="min-w-0 truncate text-destructive" title={preview.error ?? undefined}>
          {preview.exit?.code === undefined || preview.exit.code === null
            ? "Preview failed"
            : `Exited ${preview.exit.code}`}
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={actions.start.isPending}
          onClick={() => actions.start.mutate(preview.name)}
        >
          <RotateCcwIcon aria-hidden />
          Retry
        </Button>
      </div>
    );
  }

  const href = preview.url ?? preview.localUrl;
  return (
    <div data-testid="head-preview-tab" className={cn(TAB, "pr-0.5 pl-2", dim)}>
      <span aria-hidden className={cn(DOT, "bg-status-done")} />
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        title={href}
        aria-label={`Open preview ${preview.name}`}
        className="flex min-w-0 items-center gap-0.5 font-mono text-primary hover:underline hover:underline-offset-2"
      >
        <span className="truncate">{previewLinkText(preview)}</span>
        <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
      </a>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        onClick={() => void copyText(href)}
        aria-label="Copy preview link"
        title="Copy link"
      >
        <CopyIcon aria-hidden />
      </Button>
      {isActive(preview.state) ? stop : null}
    </div>
  );
}

/** One command: a button. Several: a menu that names each. */
function RunButton({
  entries,
  pending,
  onRun,
}: {
  entries: readonly PreviewCommand[];
  pending: boolean;
  onRun(name: string): void;
}) {
  const [only] = entries;
  if (entries.length === 1 && only !== undefined) {
    return (
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={pending}
        onClick={() => onRun(only.name)}
        title={only.command}
        className="text-muted-foreground hover:text-foreground"
      >
        <PlayIcon aria-hidden />
        Run preview
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={pending}
          className="text-muted-foreground hover:text-foreground"
        >
          <PlayIcon aria-hidden />
          Run preview
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {entries.map((entry) => (
          <DropdownMenuItem key={entry.name} onClick={() => onRun(entry.name)}>
            <span className="font-medium">{entry.name}</span>
            <code className="ml-2 truncate font-mono text-xs text-muted-foreground">
              {entry.command}
            </code>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
