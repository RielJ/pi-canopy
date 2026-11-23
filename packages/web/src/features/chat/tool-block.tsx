import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, CircleDashedIcon } from "lucide-react";
import { InlineImages } from "./inline-images";
import { useToolSlotOutput, useToolSlotStatus } from "./thread-context";
import {
  toolResultImages,
  toolResultText,
  type ToolCallPart,
  type ToolResultMessage,
} from "./transcript-model";

type ToolState = "running" | "done" | "error" | "unanswered";

const STATE_LABEL: Record<ToolState, string> = {
  running: "Running",
  done: "Done",
  error: "Failed",
  unanswered: "No result",
};

function StateIcon({ state }: { state: ToolState }) {
  switch (state) {
    case "running":
      return <Spinner className="size-3.5" />;
    case "done":
      return <CheckIcon aria-hidden className="size-3.5 text-muted-foreground" />;
    case "error":
      return <CircleAlertIcon aria-hidden className="size-3.5 text-destructive" />;
    case "unanswered":
      return <CircleDashedIcon aria-hidden className="size-3.5 text-muted-foreground" />;
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

function toolState(
  result: ToolResultMessage | undefined,
  slotStatus: string | undefined,
): ToolState {
  if (result !== undefined) return result.isError ? "error" : "done";
  if (slotStatus !== undefined && slotStatus !== "done") return "running";
  return "unanswered";
}

/** The first string argument on one line (a command, a path, a query): enough to tell calls apart. */
export function summarizeArguments(args: Readonly<Record<string, unknown>>): string {
  const first = Object.values(args).find((value) => typeof value === "string");
  if (typeof first !== "string") return "";
  const line = first.replaceAll(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

const OUTPUT_CLASS =
  "max-h-80 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap";

/** Output streamed by the tool while it runs (its `pi.live` slot). */
function LiveToolOutput({ callId }: { callId: string }) {
  const output = useToolSlotOutput(callId);
  if (output === undefined || output === "") {
    return <p className="text-xs text-muted-foreground">No output yet.</p>;
  }
  return (
    <pre className={OUTPUT_CLASS} aria-label="Output so far">
      {output}
    </pre>
  );
}

/**
 * One tool call (FR-30): collapsed by default; expanded, it shows the arguments and the result, or
 * the output streamed so far while the tool runs.
 */
export function ToolBlock({
  call,
  result,
}: {
  call: ToolCallPart;
  result: ToolResultMessage | undefined;
}) {
  const slotStatus = useToolSlotStatus(call.id);
  const state = toolState(result, slotStatus);
  const summary = summarizeArguments(call.arguments);

  return (
    <Collapsible className="rounded-lg border bg-card/40" data-tool-state={state}>
      <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90"
        />
        <span className="shrink-0 font-mono font-medium">{call.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {summary}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <StateIcon state={state} />
          <span className={cn(state === "error" && "text-destructive")}>{STATE_LABEL[state]}</span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 border-t px-3 py-2">
        <pre className={OUTPUT_CLASS} aria-label="Arguments">
          {JSON.stringify(call.arguments, null, 2)}
        </pre>
        {result === undefined ? (
          <LiveToolOutput callId={call.id} />
        ) : (
          <>
            <pre
              className={cn(OUTPUT_CLASS, result.isError && "text-destructive")}
              aria-label="Result"
            >
              {toolResultText(result) || "(no text output)"}
            </pre>
            <InlineImages images={toolResultImages(result)} label={`from ${call.name}`} />
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
