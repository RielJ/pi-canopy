import { cn } from "@/lib/utils";
import { placeName, type PickedLines } from "./comments-model";

/** Where a comment is: `session.ts:34-40`, and what is special about those lines. */
export function CommentPlace({ at, className }: { at: PickedLines; className?: string }) {
  return (
    <span className={cn("flex min-w-0 flex-wrap items-center gap-x-2 text-xs", className)}>
      <span title={at.path} className="min-w-0 truncate font-mono text-foreground">
        {placeName(at)}
      </span>
      {at.side === "old" ? (
        <span className="text-muted-foreground">
          {at.endLine === undefined ? "removed line" : "removed lines"}
        </span>
      ) : null}
      {at.changedInTurn === undefined ? null : (
        <span className="text-amber-700 dark:text-amber-400">
          outdated · changed in turn {at.changedInTurn}
        </span>
      )}
    </span>
  );
}

/** The code a comment is on. */
export function CommentQuote({ quote }: { quote: string }) {
  if (quote.trim() === "") return null;
  return (
    // No overscroll-contain: a short quote would keep the swipe from the page.
    <pre className="max-h-40 overflow-y-auto border-l-2 pl-2.5 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap text-muted-foreground">
      {quote}
    </pre>
  );
}
