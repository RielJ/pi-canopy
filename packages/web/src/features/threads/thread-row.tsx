import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { nodeTag, numberHint } from "./node-tag";

/**
 * The thread row layout of Chats (W11.1) and Next (W11.2). The title is a link stretched over the
 * whole row (`after:inset-0`), so clicking anywhere opens the chat; the meta line's links and the
 * trailing actions sit above it (`relative z-10`) and stay separate tab stops. On `md` and up the
 * status sits right-aligned before the actions; below `md` it moves under the meta line. The short
 * id leads the meta line, under the title, so titles start at the row's edge; `waits on` links name
 * other rows by it.
 */
export function ThreadRowLayout({
  shortId,
  number,
  nodeLabel,
  title,
  rootId,
  threadId,
  hash,
  label,
  badge,
  meta,
  status,
  hint,
  actions,
  highlighted = false,
}: {
  shortId: string;
  /** Its number in its tree, shown on hover. */
  number?: number | undefined;
  /** Its ID in its tree, shown instead of the short id. */
  nodeLabel?: string | undefined;
  title: string;
  rootId: string;
  threadId: string;
  /** Scroll target in the chat, without `#` (`plan-<planId>`). */
  hash?: string;
  /** The row's accessible name: the full title, then what a sighted reader sees on the row. */
  label: string;
  /** A chip after the title (Branch). Decoration: `label` carries it. */
  badge?: ReactNode;
  /** The dot-separated meta line, after the short id. */
  meta?: ReactNode;
  status?: ReactNode;
  /** What opening the row does ("Open chat"), shown at the end. Decoration: `label` carries it. */
  hint?: ReactNode;
  actions?: ReactNode;
  /** A `waits on` link just jumped here. */
  highlighted?: boolean;
}) {
  return (
    <li
      data-short-id={shortId}
      data-highlighted={highlighted ? "" : undefined}
      className={cn(
        "relative flex min-h-14 items-center gap-3 rounded-lg py-2 pr-1.5 pl-3",
        "transition-[background-color,box-shadow] duration-150 ease-out",
        "has-[a[data-row]:focus-visible]:ring-3 has-[a[data-row]:focus-visible]:ring-ring/50",
        "data-highlighted:bg-primary/10 data-highlighted:ring-2 data-highlighted:ring-primary/40",
        "[@media(hover:hover)_and_(pointer:fine)]:not-data-highlighted:hover:bg-muted/60",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            from="/p/$projectId"
            to="/p/$projectId/r/$rootId/t/$threadId"
            params={{ rootId, threadId }}
            hash={hash}
            data-row=""
            aria-label={label}
            title={title}
            dir="auto"
            className={cn(
              "min-w-0 truncate text-start text-sm font-medium outline-none",
              "after:absolute after:inset-0 after:rounded-lg after:content-['']",
              "[-webkit-tap-highlight-color:transparent]",
            )}
          >
            {title}
          </Link>
          {badge === undefined ? null : (
            <span aria-hidden className="flex shrink-0">
              {badge}
            </span>
          )}
        </div>
        {/* The padding (cancelled by the margin) keeps a `waits on` link's 24 px or 44 px hit area
            inside the clip that `truncate` sets. */}
        <p className="-my-1 truncate py-1 text-xs text-muted-foreground pointer-coarse:-my-3.5 pointer-coarse:py-3.5">
          {/* Above the row's link, so hovering it shows the number. */}
          <span
            aria-hidden
            title={numberHint({ nodeLabel, number })}
            className="relative z-10 font-mono"
          >
            {nodeTag({ nodeLabel, number, shortId })}
          </span>
          {meta === undefined ? null : (
            <>
              <span aria-hidden> · </span>
              {meta}
            </>
          )}
        </p>
        {status === undefined ? null : <div className="flex pt-1 md:hidden">{status}</div>}
      </div>
      {status === undefined ? null : <div className="hidden shrink-0 md:flex">{status}</div>}
      {hint === undefined ? null : (
        <div aria-hidden className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {hint}
        </div>
      )}
      {actions === undefined ? null : (
        <div className="relative z-10 flex shrink-0 items-center gap-1">{actions}</div>
      )}
    </li>
  );
}

export type MetaPart = { readonly key: string; readonly node: ReactNode };

/** Join meta parts with a middle dot; parts may hold links. */
export function MetaLine({ parts }: { parts: readonly MetaPart[] }) {
  return parts.map((part, index) => (
    <span key={part.key}>
      {index > 0 ? <span aria-hidden> · </span> : null}
      {part.node}
    </span>
  ));
}
