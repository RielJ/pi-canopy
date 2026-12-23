import { Button } from "@/components/ui/button";
import { Markdown } from "../content/markdown";
import { StatusGlyph } from "@/features/threads/status-chip";
import { TriangleAlertIcon } from "lucide-react";
import type { WakingSend, WakingSends } from "./waking-sends";

function imageLabel(count: number): string {
  return count === 1 ? "1 image" : `${count} images`;
}

/** "Waking…" under a message on its way, or why it was not sent, with Retry. */
function Delivery({ send, sends }: { send: WakingSend; sends: WakingSends }) {
  if (send.state.kind === "waking") {
    return (
      <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="text-status-running">
          <StatusGlyph tone="running" />
        </span>
        Waking…
      </p>
    );
  }
  return (
    <div className="flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
      <p role="alert" className="flex min-w-0 items-start gap-1.5 text-xs text-destructive">
        <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">Not sent. {send.state.reason}</span>
      </p>
      <div className="flex shrink-0 gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="pointer-coarse:h-10"
          onClick={() => sends.discard(send)}
        >
          Discard
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="pointer-coarse:h-10"
          onClick={() => sends.retry(send)}
        >
          Retry
        </Button>
      </div>
    </div>
  );
}

/** The messages a sleeping session does not have yet, drawn like the user rows they become. */
export function WakingBubbles({ sends }: { sends: WakingSends }) {
  return (
    <ul aria-label="Messages on their way" className="flex flex-col gap-4">
      {sends.sends.map((send) => (
        <li key={send.input.requestId} className="flex flex-col items-end gap-1.5">
          {send.input.images.length === 0 ? null : (
            <span className="text-xs text-muted-foreground">
              {imageLabel(send.input.images.length)}
            </span>
          )}
          {send.input.text === "" ? null : (
            <div className="max-w-[85%] min-w-0 rounded-2xl bg-secondary px-4 py-2.5 text-secondary-foreground">
              <Markdown text={send.input.text} typed variant="transcript" />
            </div>
          )}
          <Delivery send={send} sends={sends} />
        </li>
      ))}
    </ul>
  );
}
