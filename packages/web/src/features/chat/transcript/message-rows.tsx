import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { AssistantPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type {
  AssistantRow as AssistantRowView,
  PulledRow as PulledRowView,
  UserRow as UserRowView,
} from "@pi-canopy/shared/transcript/transcript-rows";
import {
  ArchiveIcon,
  ArrowDownToLineIcon,
  CircleAlertIcon,
  ChevronRightIcon,
  ClockIcon,
  DotIcon,
  FileWarningIcon,
  GitMergeIcon,
  LightbulbIcon,
  MessageSquareTextIcon,
  PuzzleIcon,
  RepeatIcon,
  RotateCcwIcon,
  ScissorsIcon,
  SignatureIcon,
  TerminalIcon,
  WalletIcon,
  UnplugIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Fragment, memo, useState, type ReactNode } from "react";
import { InlineImages } from "../content/inline-images";
import { Markdown } from "../content/markdown";
import type { SynthesisBranch, SynthesisOutcome } from "./synthesis";
import { formatDuration, thinkingParts } from "./work/thinking";
import { ToolBlock, type StreamedCall } from "../content/tool-block";
import { PlanAtToolCall } from "@/features/plans/plans-context";
import { RunAtToolCall } from "@/features/background-runs/runs-context";
import { useSessionRootId } from "@/features/panes/pane";
import { ThreadLink } from "@/features/thread-links/thread-link";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/canopy-tools/threads-tools";
import { FILE_TASK_TOOL_NAME } from "@pi-canopy/shared/canopy-tools/file-task";
import { FiledTaskCard, filedTaskResult } from "@/features/tasks/filed-task-card";
import { isAskUserToolName } from "@pi-canopy/shared/canopy-tools/ask-user";
import { AskUserQuestion } from "../ask-user/ask-user";
import { nodeMessageOf, userAskOf } from "../node-messages/node-message";
import { NodeMessageRow } from "../node-messages/node-message-row";
import { askedArgs } from "../ask-user/ask-user-answers";
import { OutsideReadCard } from "../outside-read/outside-read-card";
import { outsideReadRequest } from "../outside-read/outside-read";
import { Step, STEP_GRID, StepIcon, type RailEnds } from "./work/step";
import { modelFailureText } from "./model-failure";
import type { TurnWork } from "./work/turn-work";
import { WorkedDivider } from "./work/worked-divider";
import { TreeMilestoneRow } from "./tree-milestone-row";
import { ChangedFilesRow } from "./changed-files-row";
import { ReviewCard } from "./review-card";
import { NoticeLine } from "./notice-line";
import {
  formatCount,
  formatTokens,
  userImages,
  userText,
  type Notice,
  type NoticeKind,
  type QuestionAnswer,
  type TranscriptRow,
  OUTPUT_LIMIT_REPLY_TEXT,
} from "./transcript-model";

type PulledVia = PulledRowView["via"];

/** A `file_task` result, parsed from the call's result text (JSON); undefined otherwise. */
function filedTaskOf(text: string | undefined): ReturnType<typeof filedTaskResult> {
  if (text === undefined) return undefined;
  try {
    return filedTaskResult(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export const UserRow = memo(function UserRow({ message }: { message: UserRowView }) {
  const text = userText(message.parts);
  return (
    <div className="flex flex-col items-end gap-2" data-role="user">
      <InlineImages images={userImages(message.parts)} label="from you" />
      {text === "" ? null : (
        <div className="max-w-[85%] min-w-0 rounded-2xl bg-secondary px-4 py-2.5 text-secondary-foreground">
          <Markdown text={text} typed variant="transcript" />
        </div>
      )}
    </div>
  );
});

/**
 * FR-30a: a thinking block as a step on the rail: "Thought for 8s" (or its title, the first bold
 * line or heading, and the time), opening to the rest of the text as muted markdown. Durable keeps
 * no timing per block, so the time is the whole response's. It stays open while its turn runs, so
 * the reader can follow the reasoning, and folds once the turn is done; a click wins either way.
 */
function Thinking({
  text,
  durationMs,
  running,
}: {
  text: string;
  durationMs?: number;
  running: boolean;
}) {
  const { title, body } = thinkingParts(text);
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? running;
  const time = durationMs === undefined ? undefined : formatDuration(durationMs);
  const label =
    title !== "Thinking"
      ? title
      : time !== undefined
        ? `Thought for ${time}`
        : running
          ? "Thinking"
          : "Thought";
  return (
    <Collapsible open={open} onOpenChange={setChosen} className={STEP_GRID}>
      <StepIcon>
        <LightbulbIcon />
      </StepIcon>
      <div className="min-w-0">
        <CollapsibleTrigger className="group -mx-1.5 flex min-h-7 max-w-[calc(100%+0.75rem)] min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-sm text-muted-foreground outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50">
          <span className="min-w-0 truncate">{label}</span>
          {time === undefined || title === "Thinking" ? null : (
            <span className="shrink-0 tabular-nums" title={`The response took ${time}`}>
              <span aria-hidden>· </span>
              {time}
            </span>
          )}
          {body === "" ? null : (
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
            />
          )}
        </CollapsibleTrigger>
        {body === "" ? null : (
          <CollapsibleContent className="pt-0.5 pb-2" data-testid="thinking-body">
            <Markdown text={body} variant="muted" />
          </CollapsibleContent>
        )}
      </div>
    </Collapsible>
  );
}

/** A card (a question, an approval, a filed task, a plan) as a step: a dot in the gutter. */
function CardStep({ children }: { children: ReactNode }) {
  return (
    <Step icon={<DotIcon />} className="py-1">
      {children}
    </Step>
  );
}

/** A call in a streaming reply: the one still being written, or one waiting for the reply to end. */
function streamedCall(callId: string, writingCallId: string | undefined): StreamedCall {
  return callId === writingCallId ? "writing" : "waiting";
}

/**
 * An assistant message's parts in order, each thinking block and tool call a step with its icon in
 * the gutter. `steps`: text is a step too (the model narrating between calls). `answer`: text is
 * the turn's answer, at full width. `streaming` marks the last text part as still arriving and
 * every call as not run yet: `writingCallId` is the one still being written, the rest wait.
 * `running` keeps thinking open while the turn runs.
 */
export function AssistantParts({
  content,
  layout,
  streaming = false,
  writingCallId,
  running = false,
  durationMs,
}: {
  content: readonly AssistantPart[];
  layout: "steps" | "answer";
  streaming?: boolean;
  writingCallId?: string;
  running?: boolean;
  /** How long the response took, shown on its thinking blocks. */
  durationMs?: number;
}) {
  const lastText = content.findLastIndex((part) => part.type === "text");
  const asCard = (node: ReactNode, key: string) =>
    layout === "steps" ? <CardStep key={key}>{node}</CardStep> : node;
  return content.map((part, index) => {
    switch (part.type) {
      case "text": {
        if (part.markdown === "") return null;
        const text = (
          <Markdown
            key={index}
            text={part.markdown}
            streaming={streaming && index === lastText}
            variant="transcript"
          />
        );
        return layout === "steps" ? (
          <Step key={index} icon={<MessageSquareTextIcon />} className="py-1">
            {text}
          </Step>
        ) : (
          text
        );
      }
      case "thinking":
        return part.text === "" ? null : (
          <Thinking
            key={index}
            text={part.text}
            durationMs={durationMs}
            running={running || streaming}
          />
        );
      case "toolCall": {
        const asked = isAskUserToolName(part.name) ? askedArgs(part) : userAskOf(part);
        if (asked !== undefined) {
          return asCard(<AskUserQuestion key={part.id} callId={part.id} asked={asked} />, part.id);
        }
        // C5b: this node's own ask, send or reply between nodes.
        const message = nodeMessageOf(part);
        if (message !== undefined) {
          return asCard(<NodeMessageRow key={part.id} message={message} />, part.id);
        }
        // A read tool asked for a folder outside the repo: the approval card stands for the call.
        const outsideRead = outsideReadRequest(part);
        if (outsideRead !== undefined) {
          return asCard(
            <OutsideReadCard key={part.id} callId={part.id} request={outsideRead} />,
            part.id,
          );
        }
        // FR-A5: a parsed `file_task` result is one Filed line; anything else stays a tool block.
        // CP3a-2: the contract has no typed field for it yet, so the result text is parsed.
        const filed =
          part.name === FILE_TASK_TOOL_NAME ? filedTaskOf(part.result?.text) : undefined;
        if (filed !== undefined) {
          return asCard(<FiledTaskCard key={part.id} result={filed} />, part.id);
        }
        const streamed = streaming ? streamedCall(part.id, writingCallId) : undefined;
        return part.name === PROPOSE_THREADS_TOOL_NAME ? (
          <Fragment key={part.id}>
            <ToolBlock call={part} streamed={streamed} />
            <PlanAtToolCall
              toolCallId={part.id}
              frame={(card) => asCard(card, `${part.id}-plan`)}
            />
          </Fragment>
        ) : (
          // A background run's card names the tool and its task, so it stands in for the call.
          <RunAtToolCall
            key={part.id}
            toolCallId={part.id}
            frame={(card) => asCard(card, `${part.id}-run`)}
            fallback={<ToolBlock call={part} streamed={streamed} />}
          />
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
  message: AssistantRowView;
  /** Retry on a failed turn; shown beside the error. */
  action?: ReactNode;
  /** Show the usage line; only a turn's last reply does. An error or a stop shows either way. */
  usage?: boolean;
}) {
  const endedEarly = message.end !== "done";
  // US-2: `null` usage (not reported) shows no line, like a reply that is not a turn end.
  const usage = showUsage ? message.usage : undefined;
  if (usage == null && !endedEarly) return null;
  const figures =
    usage == null
      ? []
      : (
          [
            ["in", "Input", usage.input],
            ["cache write", "Cache write", usage.cacheWrite ?? 0],
            ["cache read", "Cache read", usage.cacheRead ?? 0],
            ["out", "Output", usage.output],
          ] as const
        ).filter(([, , value]) => value > 0);
  return (
    // Right padding clears the reply's ⋯ menu, which sits at the line's right end.
    <footer className="flex flex-col gap-1 pr-8 text-xs text-muted-foreground">
      {message.end === "error" ? (
        <FailureBox action={action}>{modelFailureText(message.error)}</FailureBox>
      ) : message.end === "stopped" ? (
        <p className="flex items-center gap-1.5 text-destructive" role="status">
          <CircleAlertIcon aria-hidden className="size-3.5" />
          Stopped.
        </p>
      ) : message.end === "outputLimit" ? (
        <p className="flex items-center gap-1.5" role="status">
          <ScissorsIcon aria-hidden className="size-3.5" />
          {OUTPUT_LIMIT_REPLY_TEXT}.
        </p>
      ) : null}
      {/* A `<p>` cannot carry `aria-label` (axe aria-prohibited-attr), so the label is hidden text. */}
      {usage == null ? null : (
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
      )}
    </footer>
  );
}

/** Where a reply's text starts: its first non-empty text part, else the end. */
export function answerStart(content: readonly AssistantPart[]): number {
  const index = content.findIndex((part) => part.type === "text" && part.markdown.trim() !== "");
  return index === -1 ? content.length : index;
}

/**
 * A reply. On the rail as `steps`, every part is a step (the transcript draws the rail). As the
 * turn's `answer`, the parts before its text are the rail's last steps, drawn here; then the
 * "Worked for" line; then the answer at full width. Off the rail it is the answer alone.
 */
export const AssistantRow = memo(function AssistantRow({
  message,
  action,
  usage = true,
  rail,
  work,
  running = false,
}: {
  message: AssistantRowView;
  action?: ReactNode;
  /** Show the usage line: the turn's last reply only. */
  usage?: boolean;
  rail?: RailEnds & { readonly mode: "steps" | "answer" };
  work?: TurnWork;
  running?: boolean;
}) {
  const { parts: content, durationMs } = message;
  const steps = rail?.mode === "steps";
  const split = rail?.mode === "answer" ? answerStart(content) : 0;
  return (
    <article
      className={cn("flex min-w-0 flex-col", steps ? "gap-0" : "gap-3")}
      data-role="assistant"
    >
      {rail?.mode === "answer" ? (
        <div>
          <AssistantParts
            content={content.slice(0, split)}
            layout="steps"
            running={running}
            durationMs={durationMs}
          />
        </div>
      ) : null}
      {work === undefined ? null : <WorkedDivider work={work} />}
      <AssistantParts
        content={split === 0 ? content : content.slice(split)}
        layout={steps ? "steps" : "answer"}
        running={running}
        durationMs={durationMs}
      />
      <UsageFooter message={message} action={action} usage={usage} />
    </article>
  );
});

/**
 * A system line between messages (a compaction, a reset, missed entries, a fork's origin): muted
 * text with a rule on each side, so it reads as part of the thread and not as a message.
 */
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
  sign_off: SignatureIcon,
  budget_reached: WalletIcon,
  edit_landing: GitMergeIcon,
  output_limit: ScissorsIcon,
  custom: PuzzleIcon,
  command: TerminalIcon,
};

/**
 * A notice row; a merge conflict lists its files under the line, each path free to wrap. A stopped
 * reopen lists every verdict (thread-structure §7).
 */
function NoticeRow({ notice }: { notice: Notice }) {
  // A `!command` notice keeps its output's line breaks.
  const text =
    notice.notice === "command" ? (
      <span className="font-mono whitespace-pre-wrap">{notice.text}</span>
    ) : (
      notice.text
    );
  const line = <NoticeLine icon={NOTICE_ICON[notice.notice]}>{text}</NoticeLine>;
  if (notice.notice === "reopen_stopped") {
    return (
      <div className="flex flex-col gap-1.5">
        {line}
        <ol
          aria-label="Verdicts"
          className="mx-auto flex max-w-[85%] min-w-0 flex-col gap-1 text-sm text-foreground"
        >
          {(notice.verdicts ?? []).map((verdict, index) => (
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
        {(notice.files ?? []).map((file) => (
          <li key={file} className="min-w-0 text-center wrap-anywhere">
            {file}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A message waiting for its turn. It is drawn like the UserRow it becomes, so the bubble keeps its
 * size when it is sent; the dashed border and muted colour mark it as queued.
 */
function QueuedRow({ mode, text }: { mode: "followUp" | "steer"; text: string }) {
  return (
    <div className="flex flex-col items-end gap-1" data-role="queued">
      <div className="max-w-[85%] min-w-0 rounded-2xl border border-dashed px-4 py-2.5 text-muted-foreground">
        <Markdown text={text} typed variant="transcript" />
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
      <CollapsibleContent className="mt-2 border-t pt-2 text-foreground/90">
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
  message: "Message from",
  tree_done: "All nodes done, last:",
};

function pulledToggle(via: PulledVia, answered: boolean): string {
  if (answered) return "Question";
  return via === "question" || via === "answer" || via === "message" ? "Text" : "Summary";
}

const ANSWERED_FROM: Record<QuestionAnswer["from"], string> = {
  copy: "Answered from a read-only copy of this chat",
  records: "Answered from this thread's records, without waking it",
};

/**
 * A Done thread's summary pulled into this chat (W10.2): one quiet line, "Pulled summary from X",
 * expandable to the summary the next run reads. A question this thread answered without a turn
 * here (C5b) shows the answer under the line and opens to the question.
 */
function PulledSummaryRow({
  fromThreadId,
  title,
  summary,
  via,
  answer,
}: {
  fromThreadId: string;
  title: string;
  summary: string;
  via: PulledVia;
  answer: QuestionAnswer | undefined;
}) {
  const rootId = useSessionRootId();
  return (
    <Collapsible
      data-role="pulled-summary"
      className="group/pulled rounded-xl border border-dashed px-3 py-2 text-xs text-muted-foreground sm:px-4"
    >
      <div className="flex items-center gap-2">
        <ArrowDownToLineIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 font-medium text-foreground/90 [overflow-wrap:anywhere]">
          {PULLED_LABEL[via]}{" "}
          {rootId === undefined ? (
            title
          ) : (
            <ThreadLink target={{ kind: "route", rootId, threadId: fromThreadId }}>
              {title}
            </ThreadLink>
          )}
        </span>
        <CollapsibleTrigger className="ml-auto flex min-h-8 shrink-0 items-center gap-1 rounded-md px-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [@media(hover:hover)]:hover:text-foreground">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 transition-transform group-data-[state=open]/pulled:rotate-90 motion-reduce:transition-none"
          />
          {pulledToggle(via, answer !== undefined)}
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="mt-2 border-t pt-2 text-foreground/90">
        <Markdown text={summary} />
      </CollapsibleContent>
      {answer === undefined ? null : (
        <div data-role="pulled-answer" className="mt-2 flex flex-col gap-2 border-t pt-2">
          <span>{ANSWERED_FROM[answer.from]}</span>
          <div className="text-foreground/90">
            <Markdown text={answer.text} />
          </div>
        </div>
      )}
    </Collapsible>
  );
}

type StaticRowProps = Parameters<typeof StaticRowBody>[0];

type RowRailProp = StaticRowProps["rail"];

/** The list rebuilds `rail` and `work` on each pass, so they compare by value. */
function sameRail(a: RowRailProp, b: RowRailProp): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.start === b.start && a.end === b.end && a.mode === b.mode;
}

function sameWork(a: TurnWork | undefined, b: TurnWork | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.ms === b.ms &&
    a.calls === b.calls &&
    a.files === b.files &&
    a.added === b.added &&
    a.removed === b.removed
  );
}

function sameRowProps(a: StaticRowProps, b: StaticRowProps): boolean {
  return (
    a.row === b.row &&
    a.action === b.action &&
    a.usage === b.usage &&
    a.running === b.running &&
    sameRail(a.rail, b.rail) &&
    sameWork(a.work, b.work)
  );
}

/** Every row kind except `live` (the run in flight reads its own store slice). */
export const StaticRow = memo(StaticRowBody, sameRowProps);

function StaticRowBody({
  row,
  action,
  usage = true,
  rail,
  work,
  running,
}: {
  row: Exclude<TranscriptRow, { kind: "live" }>;
  /** Retry, on the failed turn of a failed thread (an error reply or a run failure). */
  action?: ReactNode;
  /** A reply's usage line; false on a reply that does not end its turn. */
  usage?: boolean;
  /** A reply's place on its turn's rail. */
  rail?: RailEnds & { readonly mode: "steps" | "answer" };
  /** On a turn's answer: the "Worked for" line. */
  work?: TurnWork;
  /** The reply is part of the run in flight. */
  running?: boolean;
}) {
  switch (row.kind) {
    case "user":
      return <UserRow message={row} />;
    case "assistant":
      return (
        <AssistantRow
          message={row}
          action={action}
          usage={usage}
          rail={rail}
          work={work}
          running={running}
        />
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
    case "milestone":
      return <TreeMilestoneRow rootId={row.rootId} title={row.title} text={row.text} />;
    case "synthesis":
      return (
        <SynthesisRow
          branches={row.branches.map(({ title, outcome, summary }) => ({
            title,
            outcome,
            detail: summary.split("\n", 1)[0] ?? "",
          }))}
          text={row.text}
        />
      );
    case "pulled":
      return (
        <PulledSummaryRow
          fromThreadId={row.fromThreadId}
          title={row.title}
          summary={row.summary}
          via={row.via}
          answer={row.answer}
        />
      );
    case "changedFiles":
      return <ChangedFilesRow files={row.files} />;
    case "reviewBatch":
      return <ReviewCard comments={row.comments} />;
    default: {
      const exhaustive: never = row;
      return exhaustive;
    }
  }
}
