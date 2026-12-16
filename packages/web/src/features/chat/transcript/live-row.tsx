import { Spinner } from "@/components/ui/spinner";
import { RotateCwIcon } from "lucide-react";
import { AssistantParts, answerStart } from "./message-rows";
import { Step } from "./step";
import type { LiveRow as LiveRowView } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import { useStreamedParts } from "../thread-context";

/**
 * The run in flight: its thinking and calls as the run's last steps, then the text streaming at
 * full width, where the answer will stay; a retry notice; or a working step. It is the only row
 * that reads `pi.live.generation`, so a token re-renders this row alone. `quiet` hides the visible
 * "Working…" step: the running activity group above already spins and counts the run's calls, and
 * one spinner is enough. A call still being written hides it too: its row spins and says Writing….
 * Screen readers still hear the status.
 */
export function LiveRow({ row, quiet = false }: { row: LiveRowView; quiet?: boolean }) {
  const content = useStreamedParts(row);
  const { retry } = row;
  const split = answerStart(content);
  const streamingText = split < content.length;
  // The stream appends to the last part, so a call there is still being written.
  const last = content.at(-1);
  const writingCallId = last?.type === "toolCall" ? last.id : undefined;

  const working =
    quiet || writingCallId !== undefined ? (
      <p className="sr-only" role="status" aria-busy="true">
        Working…
      </p>
    ) : (
      <Step icon={<Spinner />} role="status" aria-busy="true">
        <p className="flex min-h-7 items-center text-sm text-muted-foreground">Working…</p>
      </Step>
    );

  // Nothing generated yet (a tool runs, or the request is in flight): the working step alone.
  if (content.length === 0 && retry === undefined) {
    return <div data-role="assistant">{working}</div>;
  }

  return (
    <article className="flex min-w-0 flex-col gap-3" data-role="assistant" aria-busy="true">
      {split === 0 && streamingText ? null : (
        <div>
          <AssistantParts
            content={content.slice(0, split)}
            layout="steps"
            streaming
            writingCallId={writingCallId}
            running
          />
          {streamingText ? null : working}
        </div>
      )}
      {streamingText ? (
        <AssistantParts
          content={content.slice(split)}
          layout="answer"
          streaming
          writingCallId={writingCallId}
          running
        />
      ) : null}
      {retry === undefined ? null : (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <RotateCwIcon aria-hidden className="size-3.5" />
          Retrying after an error (attempt {retry.attempt}): {retry.error}
        </p>
      )}
    </article>
  );
}
