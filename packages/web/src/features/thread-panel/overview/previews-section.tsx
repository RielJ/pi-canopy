import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopyButton, copyText } from "@/features/files/copy-button";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type {
  PreviewCommand,
  PreviewState,
  PreviewView,
} from "@pi-canopy/shared/contract/previews/preview";
import { Link } from "@tanstack/react-router";
import {
  AppWindowIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  PlayIcon,
  RotateCwIcon,
  SquareIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Attention, Fold } from "./fold";
import {
  isActive,
  isSettling,
  usePreviewActions,
  usePreviewLog,
  useThreadPreviews,
} from "./previews-queries";

/** The log fold shows this many of the newest lines. */
const LOG_TAIL = 80;

const STATE_LABEL: Record<PreviewState, string> = {
  preparing: "Preparing",
  starting: "Starting",
  ready: "Running",
  failed: "Failed",
  stopped: "Stopped",
};

const STATE_DOT: Record<PreviewState, string> = {
  preparing: "bg-status-running motion-safe:animate-pulse",
  starting: "bg-status-running motion-safe:animate-pulse",
  ready: "bg-status-done",
  failed: "bg-status-failed",
  stopped: "bg-muted-foreground/40",
};

/** `https://mac.tail1.ts.net:7431/` → `mac:7431`: the host's first label and the port. */
export function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.split(".")[0] ?? parsed.hostname;
    return parsed.port === "" ? host : `${host}:${parsed.port}`;
  } catch {
    return url;
  }
}

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`;
}

/** What the closed fold says: how many run, or that one failed. */
function summaryOf(previews: readonly PreviewView[]): ReactNode {
  const settling = previews.filter((preview) => isSettling(preview.state)).length;
  const ready = previews.filter((preview) => preview.state === "ready").length;
  if (settling > 0) return `${settling} starting`;
  if (ready > 0) return `${ready} running`;
  if (previews[0]?.state === "failed") return <Attention>failed</Attention>;
  return "None";
}

function UrlLine({ preview }: { preview: PreviewView }) {
  const url = preview.url ?? preview.localUrl;
  return (
    <div className="mt-1 flex min-w-0 items-center gap-1 pl-3.5 text-xs">
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        title={url}
        className="inline-flex min-w-0 items-center gap-1 font-mono text-[11.5px] text-foreground underline-offset-2 hover:underline"
      >
        <span className="truncate">{shortUrl(url)}</span>
        <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
      <CopyButton label="Copy preview URL" copy={() => copyText(url)} />
      {preview.url === null ? <span className="text-muted-foreground">this Mac only</span> : null}
    </div>
  );
}

function SourceLine({
  preview,
  refreshing,
  onRefresh,
}: {
  preview: PreviewView;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const source = preview.source;
  if (source === null) return null;
  if (source.kind === "worktree") {
    return (
      <p className="mt-0.5 pl-3.5 text-xs text-muted-foreground">
        Live worktree: edits show as they land
      </p>
    );
  }
  return (
    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 pl-3.5 text-xs text-muted-foreground">
      <span className="truncate">
        At <code className="font-mono text-[11.5px]">{source.commit.slice(0, 7)}</code>
        {source.behind > 0 ? (
          <Attention>, {plural(source.behind, "commit")} behind</Attention>
        ) : null}
      </span>
      {source.behind > 0 && isActive(preview.state) ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={refreshing}
          onClick={onRefresh}
          className="ml-auto"
        >
          <RotateCwIcon aria-hidden />
          Refresh
        </Button>
      ) : null}
    </div>
  );
}

function LogFold({ preview }: { preview: PreviewView }) {
  const [open, setOpen] = useState(false);
  const log = usePreviewLog({
    previewId: preview.id,
    enabled: open,
    live: isActive(preview.state),
  });
  const lines = log.data?.lines.slice(-LOG_TAIL) ?? [];
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-1 pl-3.5">
      <CollapsibleTrigger className="inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 transition-transform duration-150 motion-reduce:transition-none",
            !open && "-rotate-90",
          )}
        />
        Log
      </CollapsibleTrigger>
      <CollapsibleContent>
        {log.isError ? (
          <p role="alert" className="mt-1 text-xs text-destructive">
            Couldn't load the log: {errorMessage(log.error)}
          </p>
        ) : (
          <pre
            aria-label={`${preview.name} log`}
            className="mt-1 max-h-48 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-snug break-all whitespace-pre-wrap"
          >
            {log.data === undefined
              ? "Loading…"
              : lines.length === 0
                ? "No output yet."
                : lines.join("\n")}
          </pre>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function EntryRow({
  entry,
  preview,
  actions,
}: {
  entry: PreviewCommand;
  /** The newest preview of this entry, if any. */
  preview: PreviewView | undefined;
  actions: ReturnType<typeof usePreviewActions>;
}) {
  const active = preview !== undefined && isActive(preview.state);
  const starting = actions.start.isPending && actions.start.variables === entry.name;
  const stopping = actions.stop.isPending && actions.stop.variables === preview?.id;
  const refreshing = actions.refresh.isPending && actions.refresh.variables === preview?.id;
  return (
    <li className="py-1.5">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            preview === undefined ? "bg-muted-foreground/40" : STATE_DOT[preview.state],
          )}
        />
        <span className="font-medium">{entry.name}</span>
        {preview === undefined ? (
          <code className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground">
            {entry.command}
          </code>
        ) : (
          <span className="text-muted-foreground">{STATE_LABEL[preview.state]}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {active ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={stopping}
              onClick={() => actions.stop.mutate(preview.id)}
              aria-label={`Stop ${entry.name}`}
            >
              <SquareIcon aria-hidden />
              Stop
            </Button>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={starting}
              onClick={() => actions.start.mutate(entry.name)}
              aria-label={`Start ${entry.name}`}
            >
              <PlayIcon aria-hidden />
              Start
            </Button>
          )}
        </span>
      </div>
      {preview === undefined ? null : (
        <>
          {preview.state === "ready" ? <UrlLine preview={preview} /> : null}
          {active ? (
            <SourceLine
              preview={preview}
              refreshing={refreshing}
              onRefresh={() => actions.refresh.mutate(preview.id)}
            />
          ) : null}
          {preview.state === "failed" && preview.error !== null ? (
            <p className="mt-0.5 pl-3.5 text-xs break-words text-destructive">{preview.error}</p>
          ) : null}
          <LogFold preview={preview} />
        </>
      )}
    </li>
  );
}

function SettingsLink({ projectId, children }: { projectId: string; children: ReactNode }) {
  return (
    <Link
      to="/p/$projectId/settings"
      params={{ projectId }}
      hash="previews"
      className="mt-1.5 inline-block text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
    >
      {children}
    </Link>
  );
}

/**
 * The thread's previews (`.pi/plans/preview-spec.md`): each of the project's preview commands with
 * Start, and while one runs its URL (tailnet, or this Mac only), where it runs, Stop, Refresh when
 * its commit is behind, and its log.
 */
export function PreviewsSection({ projectId, threadId }: { projectId: string; threadId: string }) {
  const query = useThreadPreviews(threadId);
  const actions = usePreviewActions(threadId);
  const data = query.data;
  const failure = [actions.start, actions.stop, actions.refresh].find((each) => each.isError);
  return (
    <Fold
      fold="previews"
      threadId={threadId}
      icon={AppWindowIcon}
      title="Previews"
      summary={data === undefined ? undefined : summaryOf(data.previews)}
    >
      {data === undefined ? (
        query.isError ? (
          <p role="alert" className="text-xs text-destructive">
            Couldn't load previews: {errorMessage(query.error)}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">Loading…</p>
        )
      ) : !data.available ? (
        <p className="text-xs text-muted-foreground">This thread has no repository to run.</p>
      ) : data.entries.length === 0 ? (
        <>
          <p className="text-xs text-muted-foreground">
            No preview commands yet, such as <code className="font-mono">pnpm dev</code>.
          </p>
          <SettingsLink projectId={projectId}>Add one in Settings</SettingsLink>
        </>
      ) : (
        <>
          <ul className="flex flex-col">
            {data.entries.map((entry) => (
              <EntryRow
                key={entry.name}
                entry={entry}
                preview={data.previews.find((preview) => preview.name === entry.name)}
                actions={actions}
              />
            ))}
          </ul>
          {failure === undefined ? null : (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {errorMessage(failure.error)}
            </p>
          )}
          <SettingsLink projectId={projectId}>Edit preview commands</SettingsLink>
        </>
      )}
    </Fold>
  );
}
