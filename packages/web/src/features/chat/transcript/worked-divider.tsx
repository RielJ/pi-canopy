import { formatWorked, type TurnWork } from "./turn-work";

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * "Worked for 52s · 6 calls · 2 files +30 −4": one quiet rule between a turn's tool lines and its
 * answer, so the answer reads as the result of the work above it.
 */
export function WorkedDivider({ work }: { work: TurnWork }) {
  return (
    <div
      className="mb-3 flex items-center gap-3 text-xs text-muted-foreground"
      data-testid="worked-divider"
    >
      <span className="h-px flex-1 bg-border" aria-hidden />
      <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
        {work.ms === undefined ? null : <span>Worked for {formatWorked(work.ms)}</span>}
        {work.ms === undefined ? null : <span aria-hidden>·</span>}
        <span>{plural(work.calls, "call")}</span>
        {work.files === 0 ? null : (
          <>
            <span aria-hidden>·</span>
            <span>{plural(work.files, "file")}</span>
            <span className="text-status-done">+{work.added}</span>
            <span className="text-destructive">−{work.removed}</span>
          </>
        )}
      </span>
      <span className="h-px flex-1 bg-border" aria-hidden />
    </div>
  );
}
