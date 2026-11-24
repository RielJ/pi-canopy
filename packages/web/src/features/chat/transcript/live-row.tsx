import { Spinner } from "@/components/ui/spinner";
import { RotateCwIcon } from "lucide-react";
import { ASSISTANT_CARD, AssistantParts } from "./message-rows";
import { cn } from "@/lib/utils";
import { useLiveGeneration } from "../thread-context";
import type { ToolResultMessage } from "./transcript-model";

const NO_RESULTS: ReadonlyMap<string, ToolResultMessage> = new Map();

/**
 * The run in flight: the partial answer as it streams, a retry notice, or a working indicator. It
 * is the only row that reads `pi.live.generation`, so a token re-renders this row alone.
 * `quiet` drops the visible "Working…" line: the running activity group above already shows a
 * spinner and the run's call count, and one spinner is enough. Screen readers still hear the status.
 */
export function LiveRow({ quiet = false }: { quiet?: boolean }) {
  const generation = useLiveGeneration();
  const content = generation?.message?.content ?? [];
  const retry = generation?.retry;
  const streamingText = content.some((part) => part.type === "text" && part.text !== "");

  // Nothing generated yet (a tool runs, or the request is in flight): a status line, not an
  // empty reply card.
  if (content.length === 0 && retry === undefined) {
    if (quiet) {
      return (
        <p className="sr-only" data-role="assistant" role="status" aria-busy="true">
          Working…
        </p>
      );
    }
    return (
      <p
        className="flex items-center gap-2 px-1 text-xs text-muted-foreground"
        data-role="assistant"
        role="status"
        aria-busy="true"
      >
        <Spinner className="size-3.5" />
        Working…
      </p>
    );
  }

  return (
    <article
      className={cn(ASSISTANT_CARD, "flex min-w-0 flex-col gap-3")}
      data-role="assistant"
      aria-busy="true"
    >
      <AssistantParts content={content} results={NO_RESULTS} streaming />
      {retry === undefined ? null : (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <RotateCwIcon aria-hidden className="size-3.5" />
          Retrying after an error (attempt {(generation?.attempt ?? 0) + 1}): {retry.error}
        </p>
      )}
      {streamingText || quiet ? null : (
        <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <Spinner className="size-3.5" />
          Working…
        </p>
      )}
    </article>
  );
}
