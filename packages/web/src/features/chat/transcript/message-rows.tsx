import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  ArchiveIcon,
  ArrowDownToLineIcon,
  CircleAlertIcon,
  ChevronRightIcon,
  ClockIcon,
  FileWarningIcon,
  GitMergeIcon,
  PuzzleIcon,
  RepeatIcon,
  RotateCcwIcon,
  UnplugIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Fragment, memo, type ReactNode } from "react";
import { InlineImages } from "../content/inline-images";
import { Markdown } from "../content/markdown";
import type { SynthesisBranch, SynthesisOutcome } from "./synthesis";
import { formatDuration, thinkingParts } from "./thinking";
import { ToolBlock } from "../content/tool-block";
import { PlanAtToolCall } from "@/features/plans/plans-context";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { FILE_TASK_TOOL_NAME } from "@pi-canopy/shared/tasks/task-tools";
import { FiledTaskCard, filedTaskResult } from "@/features/tasks/filed-task-card";
import { isAskUserToolName } from "@pi-canopy/shared/threads/ask-user";
import { AskUserQuestion } from "../ask-user/ask-user";
import { askedArgs } from "../ask-user/ask-user-answers";
import { OutsideReadCard } from "../outside-read/outside-read-card";
import { outsideReadRequest } from "../outside-read/outside-read";
import {
  formatCount,
  formatTokens,
  usageOf,
  userImages,
  userText,
  type AssistantMessage,
  type AssistantPart,
  type Notice,
  type NoticeKind,
  type PulledVia,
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
          <Markdown text={text} typed />
        </div>
      )}
    </div>
  );
});

/**
 * FR-30a: a thinking block, collapsed to its title (its first bold line or heading) and how long
 * the response took. Durable keeps no timing per block, so the time is the whole response's.
 * Expanded, the rest of the text renders as muted markdown; the title line is not repeated.
 * `live` thinking (the reply still streaming) starts open, so the reader sees what is being
 * drafted; the finished reply replaces the live row and its thinking starts collapsed.
 */
function Thinking({
  text,
  durationMs,
  live = false,
}: {
  text: string;
  durationMs?: number;
  live?: boolean;
}) {
  const { title, body } = thinkingParts(text);
  return (
    <Collapsible defaultOpen={live}>
      <CollapsibleTrigger className="group flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-md text-left text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90"
        />
        <span className="min-w-0 truncate">{title}</span>
        {durationMs === undefined ? null : (
          <span
            className="shrink-0 tabular-nums"
            title={`The response took ${formatDuration(durationMs)}`}
          >
            <span aria-hidden>· </span>
            {formatDuration(durationMs)}
          </span>
        )}
      </CollapsibleTrigger>
      {body === "" ? null : (
        <CollapsibleContent className="mt-1 border-l-2 pl-3" data-testid="thinking-body">
          <Markdown text={body} muted />
        </CollapsibleContent>
      )}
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
  durationMs,
}: {
  content: readonly AssistantPart[];
  results: ReadonlyMap<string, ToolResultMessage>;
  streaming?: boolean;
  /** How long the response took, shown on its thinking blocks. */
  durationMs?: number;
}) {
  const lastText = content.findLastIndex((part) => part.type === "text");
  return content.map((part, index) => {
    switch (part.type) {
      case "text":
        return part.text === "" ? null : (
          <Markdown key={index} text={part.text} streaming={streaming && index === lastText} />
        );
      case "thinking":
        return part.thinking === "" ? null : (
          <Thinking key={index} text={part.thinking} durationMs={durationMs} live={streaming} />
        );
      case "toolCall": {
        const asked = isAskUserToolName(part.name)
          ? askedArgs(part, results.get(part.id))
          : undefined;
        if (asked !== undefined) {
          return <AskUserQuestion key={part.id} callId={part.id} asked={asked} />;
        }
        // A read tool asked for a folder outside the repo: the approval card stands for the call.
        const outsideRead = outsideReadRequest(results.get(part.id));
        if (outsideRead !== undefined) {
          return <OutsideReadCard key={part.id} callId={part.id} request={outsideRead} />;
        }
        // FR-A5: a parsed `file_task` result is one Filed line; anything else stays a tool block.
        const filed =
          part.name === FILE_TASK_TOOL_NAME
            ? filedTaskResult(results.get(part.id)?.details)
            : undefined;
        if (filed !== undefined) return <FiledTaskCard key={part.id} result={filed} />;
        return part.name === PROPOSE_THREADS_TOOL_NAME ? (
          <Fragment key={part.id}>
            <ToolBlock call={part} result={results.get(part.id)} />
            <PlanAtToolCall toolCallId={part.id} />
          </Fragment>
        ) : (
          <ToolBlock key={part.id} call={part} result={results.get(part.id)} />
        );
      }
      default: {
        const exhaustive: never = part;
        return exhaustive;
      }
    }
  });
}

/** The reply's ⋯ menu, on the right end of its usage line (the footer clears it with `pr-8`). */
export const MENU_AT_FOOTER = "absolute right-0 -bottom-1.5";

/**
 * FR-32: model, input, cache write, cache read and output tokens on one muted line,
 * `gemini-4-neon · 128k in · 471k cache read · 9.6k out`. A zero figure is noise and is left out,
 * so a reply with no counts shows the model alone. Each figure carries its exact count in a
 * tooltip.
 */
export function UsageFooter({
  message,
  action,
  usage: showUsage = true,
}: {
  message: AssistantMessage;
  /** Retry on a failed turn; shown beside the error. */
  action?: ReactNode;
  /** Show the usage line; only a turn's last reply does. An error or a stop shows either way. */
  usage?: boolean;
}) {
  const failed = message.stopReason === "error" || message.stopReason === "aborted";
  if (!showUsage && !failed) return null;
  const usage = usageOf(message);
  const figures = (
    [
      ["in", "Input", usage.input],
      ["cache write", "Cache write", usage.cacheWrite],
      ["cache read", "Cache read", usage.cacheRead],
      ["out", "Output", usage.output],
    ] as const
  ).filter(([, , value]) => value > 0);
  return (
    // Right padding clears the reply's ⋯ menu, which sits at the line's right end.
    <footer className="flex flex-col gap-1 pr-8 text-xs text-muted-foreground">
      {message.stopReason === "error" ? (
        <FailureBox action={action}>
          {`The model request failed. ${message.errorMessage ?? ""}`.trim()}
        </FailureBox>
      ) : message.stopReason === "aborted" ? (
        <p className="flex items-center gap-1.5 text-destructive" role="status">
          <CircleAlertIcon aria-hidden className="size-3.5" />
          Stopped.
        </p>
      ) : null}
      {/* A `<p>` cannot carry `aria-label` (axe aria-prohibited-attr), so the label is hidden text. */}
      {showUsage ? (
        <p className="tabular-nums">
          <span className="sr-only">Usage: </span>
          <span className="[overflow-wrap:anywhere]">{usage.model}</span>
          {/* The space before each figure is outside it, so the line wraps between figures only. */}
          {figures.map(([suffix, label, value]) => (
            <Fragment key={suffix}>
              {" "}
              <span className="whitespace-nowrap" title={`${label}: ${formatCount(value)} tokens`}>
                <span aria-hidden>· </span>
                {formatTokens(value)} {suffix}
              </span>
            </Fragment>
          ))}
        </p>
      ) : null}
    </footer>
  );
}

export const AssistantRow = memo(function AssistantRow({
  message,
  results,
  action,
  usage = true,
}: {
  message: AssistantMessage;
  results: ReadonlyMap<string, ToolResultMessage>;
  action?: ReactNode;
  /** Show the usage line: the turn's last reply only. */
  usage?: boolean;
}) {
  return (
    <article className="flex min-w-0 flex-col gap-3" data-role="assistant">
      <AssistantParts content={message.content} results={results} durationMs={message.durationMs} />
      <UsageFooter message={message} action={action} usage={usage} />
    </article>
  );
});

/**
 * A system line between messages (a compaction, a reset, missed entries, a fork's origin): muted
 * text with a rule on each side, so it reads as part of the thread and not as a message.
 */
export function NoticeLine({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="flex items-center gap-3 text-xs text-muted-foreground" data-role="notice">
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
      <span className="max-w-[85%] min-w-0 text-center text-pretty">
        <Icon aria-hidden className="mr-1.5 inline size-3.5 align-[-0.2em]" />
        {children}
      </span>
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
    </p>
  );
}

/**
 * A failed turn: the error on the destructive tint, with Retry at the end when the thread can
 * retry it. The text is the alert; the button sits outside it.
 */
function FailureBox({ children, action }: { children: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      <p role="alert" className="flex min-w-0 flex-1 basis-48 items-start gap-2">
        <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      </p>
      {action}
    </div>
  );
}

const NOTICE_ICON: Record<NoticeKind, LucideIcon> = {
  compaction: ArchiveIcon,
  reset: RotateCcwIcon,
  merge_conflict: GitMergeIcon,
  skill_missing: FileWarningIcon,
  extension_failed: PuzzleIcon,
  reopen_stopped: RepeatIcon,
};

/**
 * A notice row; a merge conflict lists its files under the line, each path free to wrap. A stopped
 * reopen lists every verdict (thread-structure §7).
 */
function NoticeRow({ notice }: { notice: Notice }) {
  const line = <NoticeLine icon={NOTICE_ICON[notice.notice]}>{notice.text}</NoticeLine>;
  if (notice.notice === "reopen_stopped") {
    return (
      <div className="flex flex-col gap-1.5">
        {line}
        <ol
          aria-label="Verdicts"
          className="mx-auto flex max-w-[85%] min-w-0 flex-col gap-1 text-sm text-foreground"
        >
          {notice.verdicts.map((verdict, index) => (
            // Verdicts never reorder, and two can share a tag and feedback.
            <li key={index} className="min-w-0 wrap-anywhere">
              <span className="font-medium">{verdict.tag}:</span> {verdict.feedback}
            </li>
          ))}
        </ol>
      </div>
    );
  }
  if (notice.notice !== "merge_conflict") return line;
  return (
    <div className="flex flex-col gap-1.5">
      {line}
      <ul
        aria-label="Conflicted files"
        className="mx-auto flex max-w-[85%] min-w-0 flex-wrap justify-center gap-x-3 gap-y-1 font-mono text-xs text-foreground"
      >
        {notice.files.map((file) => (
          <li key={file} className="min-w-0 text-center wrap-anywhere">
            {file}
          </li>
        ))}
      </ul>
    </div>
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

const OUTCOME: Record<SynthesisOutcome, { label: string; className: string }> = {
  done: { label: "Done", className: "text-status-done" },
  dropped: { label: "Dropped", className: "text-status-neutral" },
  deleted: { label: "Deleted", className: "text-status-neutral" },
};

/**
 * The parent's synthesis input after a fork settled: a quiet system row with one line per branch
 * (title, outcome, first summary line), expandable to the full text the model received.
 */
function SynthesisRow({ branches, text }: { branches: readonly SynthesisBranch[]; text: string }) {
  return (
    <Collapsible
      data-role="synthesis"
      className="group/synth rounded-xl border border-dashed px-3 py-2.5 text-xs text-muted-foreground sm:px-4"
    >
      <div className="flex items-center gap-2">
        <GitMergeIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground/90">Fork settled</span>
        <CollapsibleTrigger className="ml-auto flex min-h-8 items-center gap-1 rounded-md px-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [@media(hover:hover)]:hover:text-foreground">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 transition-transform group-data-[state=open]/synth:rotate-90 motion-reduce:transition-none"
          />
          Full text
        </CollapsibleTrigger>
      </div>
      {branches.length === 0 ? null : (
        <ul aria-label="Settled branches" className="mt-1.5 flex flex-col gap-1 pl-5.5">
          {branches.map((branch, index) => {
            const outcome = OUTCOME[branch.outcome];
            return (
              <li key={`${index}-${branch.title}`} className="min-w-0 leading-relaxed">
                <span className="font-medium text-foreground/90 [overflow-wrap:anywhere]">
                  {branch.title}
                </span>
                <span className={cn("ml-1.5 whitespace-nowrap", outcome.className)}>
                  · {outcome.label}
                </span>
                {branch.detail === "" ? null : (
                  <span className="block truncate sm:ml-1.5 sm:inline">{branch.detail}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <CollapsibleContent className="mt-2 border-t pt-2 text-sm text-foreground/90">
        <Markdown text={text} />
      </CollapsibleContent>
    </Collapsible>
  );
}

const PULLED_LABEL: Record<PulledVia, string> = {
  pull: "Pulled summary from",
  roll_up: "Roll-up from",
  question: "Question from",
  answer: "Answer from",
};

/**
 * A Done thread's summary pulled into this chat (W10.2): one quiet line, "Pulled summary from X",
 * expandable to the summary the next run reads.
 */
function PulledSummaryRow({
  title,
  summary,
  via,
}: {
  title: string;
  summary: string;
  via: PulledVia;
}) {
  return (
    <Collapsible
      data-role="pulled-summary"
      className="group/pulled rounded-xl border border-dashed px-3 py-2 text-xs text-muted-foreground sm:px-4"
    >
      <div className="flex items-center gap-2">
        <ArrowDownToLineIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 font-medium text-foreground/90 [overflow-wrap:anywhere]">
          {PULLED_LABEL[via]} {title}
        </span>
        <CollapsibleTrigger className="ml-auto flex min-h-8 shrink-0 items-center gap-1 rounded-md px-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [@media(hover:hover)]:hover:text-foreground">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 transition-transform group-data-[state=open]/pulled:rotate-90 motion-reduce:transition-none"
          />
          {via === "pull" || via === "roll_up" ? "Summary" : "Text"}
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="mt-2 border-t pt-2 text-sm text-foreground/90">
        <Markdown text={summary} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Every row kind except `live` (the run in flight reads its own store slice). */
export const StaticRow = memo(function StaticRow({
  row,
  action,
  usage = true,
}: {
  row: Exclude<TranscriptRow, { kind: "live" }>;
  /** Retry, on the failed turn of a failed thread (an error reply or a run failure). */
  action?: ReactNode;
  /** A reply's usage line; false on a reply that does not end its turn. */
  usage?: boolean;
}) {
  switch (row.kind) {
    case "user":
      return <UserRow message={row.message} />;
    case "assistant":
      return (
        <AssistantRow message={row.message} results={row.results} action={action} usage={usage} />
      );
    case "notice":
      return <NoticeRow notice={row} />;
    case "gap":
      return <NoticeLine icon={UnplugIcon}>Some messages were missed while offline.</NoticeLine>;
    case "earlier":
      return <NoticeLine icon={ClockIcon}>Earlier messages aren't loaded.</NoticeLine>;
    case "queued":
      return <QueuedRow mode={row.mode} text={row.text} />;
    case "failure":
      return <FailureBox action={action}>{row.text}</FailureBox>;
    case "synthesis":
      return <SynthesisRow branches={row.branches} text={row.text} />;
    case "pulled":
      return <PulledSummaryRow title={row.title} summary={row.summary} via={row.via} />;
    default: {
      const exhaustive: never = row;
      return exhaustive;
    }
  }
});
