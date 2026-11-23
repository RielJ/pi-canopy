import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CircleAlertIcon, ChevronRightIcon, ClockIcon } from "lucide-react";
import { memo } from "react";
import { InlineImages } from "./inline-images";
import { Markdown } from "./markdown";
import { ToolBlock } from "./tool-block";
import {
  formatCount,
  formatTokens,
  usageOf,
  userImages,
  userText,
  type AssistantMessage,
  type AssistantPart,
  type ToolResultMessage,
  type TranscriptRow,
  type UserMessage,
} from "./transcript-model";

export const UserRow = memo(function UserRow({ message }: { message: UserMessage }) {
  const text = userText(message.content);
  return (
    <div className="flex flex-col items-end gap-2" data-role="user">
      <InlineImages images={userImages(message.content)} label="from you" />
      {text === "" ? null : (
        <div className="max-w-[85%] min-w-0 rounded-2xl bg-secondary px-4 py-2.5 text-secondary-foreground">
          <Markdown text={text} />
        </div>
      )}
    </div>
  );
});

function Thinking({ text }: { text: string }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex min-h-8 items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 transition-transform group-data-[state=open]:rotate-90"
        />
        Thinking
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 border-l-2 pl-3 text-xs whitespace-pre-wrap text-muted-foreground">
        {text}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * An assistant message's parts in order: text as markdown, thinking and tool calls as collapsed
 * blocks. `streaming` marks the last text part as still arriving.
 */
export function AssistantParts({
  content,
  results,
  streaming = false,
}: {
  content: readonly AssistantPart[];
  results: ReadonlyMap<string, ToolResultMessage>;
  streaming?: boolean;
}) {
  const lastText = content.findLastIndex((part) => part.type === "text");
  return content.map((part, index) => {
    switch (part.type) {
      case "text":
        return part.text === "" ? null : (
          <Markdown key={index} text={part.text} streaming={streaming && index === lastText} />
        );
      case "thinking":
        return part.thinking === "" ? null : <Thinking key={index} text={part.thinking} />;
      case "toolCall":
        return <ToolBlock key={part.id} call={part} result={results.get(part.id)} />;
      default: {
        const exhaustive: never = part;
        return exhaustive;
      }
    }
  });
}

/** The assistant reply's card (shared by finished rows and the run in flight). */
export const ASSISTANT_CARD =
  "rounded-xl border bg-card px-4 py-4 text-card-foreground sm:px-6 sm:py-5";

/**
 * FR-32: model, input, cache write, cache read and output tokens on one muted line,
 * `gemini-4-neon · 128k in · 0 cache write · 471k cache read · 9.6k out`. Each figure carries its
 * exact count in a tooltip.
 */
export function UsageFooter({ message }: { message: AssistantMessage }) {
  const usage = usageOf(message);
  const figures = [
    ["in", "Input", usage.input],
    ["cache write", "Cache write", usage.cacheWrite],
    ["cache read", "Cache read", usage.cacheRead],
    ["out", "Output", usage.output],
  ] as const;
  return (
    <footer className="flex flex-col gap-1 text-xs text-muted-foreground">
      {message.stopReason === "error" || message.stopReason === "aborted" ? (
        <p className="flex items-center gap-1.5 text-destructive" role="status">
          <CircleAlertIcon aria-hidden className="size-3.5" />
          {message.stopReason === "aborted"
            ? "Stopped."
            : `The model request failed. ${message.errorMessage ?? ""}`.trim()}
        </p>
      ) : null}
      <p aria-label="Usage" className="tabular-nums">
        <span>{usage.model}</span>
        {figures.map(([suffix, label, value]) => (
          <span
            key={suffix}
            className="whitespace-nowrap"
            title={`${label}: ${formatCount(value)} tokens`}
          >
            <span aria-hidden> · </span>
            {formatTokens(value)} {suffix}
          </span>
        ))}
      </p>
    </footer>
  );
}

export const AssistantRow = memo(function AssistantRow({
  message,
  results,
}: {
  message: AssistantMessage;
  results: ReadonlyMap<string, ToolResultMessage>;
}) {
  return (
    <article className="flex min-w-0 flex-col gap-3" data-role="assistant">
      <AssistantParts content={message.content} results={results} />
      <UsageFooter message={message} />
    </article>
  );
});

function LineRow({ children, tone = "muted" }: { children: string; tone?: "muted" | "error" }) {
  return (
    <p
      role={tone === "error" ? "alert" : undefined}
      className={
        tone === "error"
          ? "flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          : "text-center text-xs text-muted-foreground"
      }
    >
      {tone === "error" ? <CircleAlertIcon aria-hidden className="size-4 shrink-0" /> : null}
      {children}
    </p>
  );
}

function QueuedRow({ mode, text }: { mode: "followUp" | "steer"; text: string }) {
  return (
    <div className="flex flex-col items-end gap-1" data-role="queued">
      <div className="max-w-[85%] min-w-0 rounded-2xl border border-dashed px-4 py-2.5 text-sm whitespace-pre-wrap text-muted-foreground">
        {text}
      </div>
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <ClockIcon aria-hidden className="size-3" />
        {mode === "steer" ? "Queued for the next turn" : "Queued follow-up"}
      </span>
    </div>
  );
}

/** Every row kind except `live` (the run in flight reads its own store slice). */
export const StaticRow = memo(function StaticRow({
  row,
}: {
  row: Exclude<TranscriptRow, { kind: "live" }>;
}) {
  switch (row.kind) {
    case "user":
      return <UserRow message={row.message} />;
    case "assistant":
      return <AssistantRow message={row.message} results={row.results} />;
    case "notice":
      return <LineRow>{row.text}</LineRow>;
    case "gap":
      return <LineRow>Some messages were missed while offline.</LineRow>;
    case "earlier":
      return <LineRow>Earlier messages aren't loaded.</LineRow>;
    case "queued":
      return <QueuedRow mode={row.mode} text={row.text} />;
    case "failure":
      return <LineRow tone="error">{row.text}</LineRow>;
    default: {
      const exhaustive: never = row;
      return exhaustive;
    }
  }
});
