import {
  memberThreadId,
  type BackgroundMemberView,
  type BackgroundRunView,
} from "@pi-canopy/shared/background-runs/background-run";
import { money } from "@pi-canopy/shared/tree-metrics/tree-budget";
import { LayersIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/features/chat/content/markdown";
import { formatDuration } from "@/features/chat/transcript/thinking";
import { Transcript } from "@/features/chat/transcript/transcript";
import { formatTokens } from "@/features/chat/transcript/transcript-model";
import { ScrollerContext } from "@/features/chat/transcript/scroll/scroller";
import { TranscriptNavContext } from "@/features/chat/transcript/scroll/transcript-nav";
import { useNow } from "@/features/chat-list/use-now";
import { useThreadSync } from "@/features/sync/sync-provider";
import { ThreadActionsContext } from "@/features/thread-actions/actions-context";
import { cn } from "@/lib/utils";
import { useBackgroundRuns, useMemberFile } from "./background-runs-api";
import { COMPARE_TAB } from "./peek-route";
import { MemberStatus, STATUS_COLOR } from "./run-card";
import { STATUS_WORD, memberElapsed, runToolName, shortModel } from "./run-model";

type MemberView = "transcript" | "output" | "prompt";

const MEMBER_VIEWS: readonly { id: MemberView; label: string }[] = [
  { id: "transcript", label: "Transcript" },
  { id: "output", label: "Output" },
  { id: "prompt", label: "Prompt" },
];

/**
 * A background run over the chat column (decision mode's peek): one tab per member, plus Compare
 * for a run with two or more. A member shows its live transcript, its final output, or the prompt
 * and tools it got. Esc or Close goes back to the chat.
 */
export function RunPeek({
  threadId,
  runId,
  tab,
  onSelect,
  onClose,
}: {
  /** The thread that started the run. */
  threadId: string;
  runId: string;
  /** A member key or {@link COMPARE_TAB}; the first member when undefined or unknown. */
  tab: string | undefined;
  onSelect: (tab: string) => void;
  onClose: () => void;
}) {
  const expected = useMemo(() => new Set([runId]), [runId]);
  const runs = useBackgroundRuns(threadId, expected);
  const run = runs.data?.find((each) => each.runId === runId);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    root.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const compare = run !== undefined && run.members.length > 1 && tab === COMPARE_TAB;
  const member = run?.members.find((each) => each.key === tab) ?? run?.members[0];
  const tool = run === undefined ? "Background run" : runToolName(run);
  return (
    <div
      ref={root}
      tabIndex={-1}
      role="dialog"
      aria-label={`${tool} run`}
      className="flex min-h-0 flex-1 flex-col outline-none"
    >
      <header className="flex min-w-0 items-center gap-2 border-b py-1 pr-1.5 pl-3">
        <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-mono text-xs">{tool}</span>
        {run === undefined ? (
          <span className="flex-1" />
        ) : (
          <div
            role="tablist"
            aria-label="Members"
            className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto [scrollbar-width:none]"
          >
            {run.members.map((each) => (
              <TabButton
                key={each.key}
                selected={!compare && each.key === member?.key}
                onClick={() => onSelect(each.key)}
              >
                <span
                  aria-hidden
                  className={cn("size-1.5 rounded-full bg-current", STATUS_COLOR[each.status])}
                />
                {each.label}
                <span className="sr-only">, {STATUS_WORD[each.status]}</span>
              </TabButton>
            ))}
            {run.members.length > 1 ? (
              <TabButton selected={compare} onClick={() => onSelect(COMPARE_TAB)}>
                Compare
              </TabButton>
            ) : null}
          </div>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close run"
          title="Close (Esc)"
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </header>
      {run === undefined ? (
        <Notice
          text={
            runs.isError
              ? "Couldn't load this run."
              : runs.data === undefined
                ? "Loading…"
                : "This run is gone."
          }
        />
      ) : compare ? (
        <CompareView threadId={threadId} run={run} onPeek={onSelect} />
      ) : member === undefined ? (
        <Notice text="This run has no members yet." />
      ) : (
        <MemberPeek key={member.key} threadId={threadId} run={run} member={member} />
      )}
    </div>
  );
}

function TabButton({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
        selected && "bg-accent font-medium text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Notice({ text }: { text: string }) {
  return <p className="px-4 py-6 text-center text-sm text-muted-foreground">{text}</p>;
}

/** Model, status, time, tokens and cost for one member; times tick while it runs. */
function MemberFacts({ member, className }: { member: BackgroundMemberView; className?: string }) {
  const now = useNow(member.status === "running" ? 1000 : 60_000);
  return (
    <span
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px]",
        className,
      )}
    >
      <span title={member.model} className="min-w-0 truncate text-muted-foreground">
        {shortModel(member.model)}
        {member.thinking === undefined ? null : ` · ${member.thinking}`}
      </span>
      <MemberStatus status={member.status} />
      <span className="text-xs text-muted-foreground tabular-nums">
        {formatDuration(memberElapsed(member, now))} · {formatTokens(member.tokens)} ·{" "}
        {money(member.cost)}
      </span>
    </span>
  );
}

function MemberPeek({
  threadId,
  run,
  member,
}: {
  threadId: string;
  run: BackgroundRunView;
  member: BackgroundMemberView;
}) {
  // A finished member opens on what it wrote; a running one on what it is doing.
  const [view, setView] = useState<MemberView>(
    member.status !== "running" && member.hasOutput ? "output" : "transcript",
  );
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pt-3">
        <MemberFacts member={member} />
        {member.status === "error" && member.failure !== undefined ? (
          <p role="alert" className="text-xs text-destructive">
            {member.failure}
          </p>
        ) : null}
        <div role="tablist" aria-label="View" className="flex gap-4 border-b text-[13px]">
          {MEMBER_VIEWS.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              aria-selected={view === each.id}
              onClick={() => setView(each.id)}
              className={cn(
                "-mb-px border-b-2 border-transparent pb-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                view === each.id && "border-foreground text-foreground",
              )}
            >
              {each.label}
            </button>
          ))}
        </div>
      </div>
      <div ref={setScroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {view === "transcript" ? (
          scroller === null ? null : (
            <MemberTranscript threadId={threadId} run={run} member={member} scroller={scroller} />
          )
        ) : (
          <div className="mx-auto w-full max-w-3xl px-4 py-3">
            {view === "output" ? (
              <MemberOutput threadId={threadId} run={run} member={member} />
            ) : (
              <MemberPrompt threadId={threadId} run={run} member={member} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The member's session as a transcript, streamed on its `bgrun:` thread topic. It scrolls in the
 * overlay and stays out of the chat's outline, jump bar and thread actions.
 */
function MemberTranscript({
  threadId,
  run,
  member,
  scroller,
}: {
  threadId: string;
  run: BackgroundRunView;
  member: BackgroundMemberView;
  scroller: HTMLElement;
}) {
  const sync = useThreadSync(
    memberThreadId({ owner: threadId, runId: run.runId, key: member.key }),
  );
  return (
    <ScrollerContext value={scroller}>
      <TranscriptNavContext value={null}>
        <ThreadActionsContext value={null}>
          <Transcript sync={sync} />
        </ThreadActionsContext>
      </TranscriptNavContext>
    </ScrollerContext>
  );
}

function MemberOutput({
  threadId,
  run,
  member,
}: {
  threadId: string;
  run: BackgroundRunView;
  member: BackgroundMemberView;
}) {
  const live = member.status === "running";
  const output = useMemberFile({
    threadId,
    runId: run.runId,
    memberKey: member.key,
    file: "output",
    live,
  });
  if (output.data === undefined) {
    return <Notice text={output.isError ? "Couldn't load the output." : "Loading…"} />;
  }
  if (output.data.text === undefined || output.data.text.trim() === "") {
    if (output.isPlaceholderData) return <Notice text="Loading…" />;
    return <Notice text={live ? "No output yet." : "This member wrote no output."} />;
  }
  return (
    <>
      <Markdown text={output.data.text} streaming={live} variant="transcript" />
      {output.data.truncated ? (
        <p className="mt-3 text-xs text-muted-foreground">The output is cut at 512 KB.</p>
      ) : null}
    </>
  );
}

function MemberPrompt({
  threadId,
  run,
  member,
}: {
  threadId: string;
  run: BackgroundRunView;
  member: BackgroundMemberView;
}) {
  const prompt = useMemberFile({
    threadId,
    runId: run.runId,
    memberKey: member.key,
    file: "prompt",
    live: false,
  });
  const tools = (member.tools ?? "")
    .split(",")
    .map((tool) => tool.trim())
    .filter((tool) => tool !== "");
  return (
    <div className="flex flex-col gap-4">
      {prompt.data === undefined ? (
        <Notice text={prompt.isError ? "Couldn't load the prompt." : "Loading…"} />
      ) : prompt.data.text === undefined ? (
        <Notice text="The extension kept no prompt for this member." />
      ) : (
        <pre className="rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
          {prompt.data.text}
        </pre>
      )}
      <section aria-label="Tools allowed" className="flex flex-col gap-1.5">
        <h3 className="text-xs text-muted-foreground">Tools allowed</h3>
        {tools.length === 0 ? (
          <p className="text-xs text-muted-foreground">Every tool the agent has.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {tools.map((tool) => (
              <li key={tool} className="rounded-md border px-1.5 py-0.5 font-mono text-xs">
                {tool}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * Every member's output side by side, each column scrolling on its own. On a narrow screen the
 * columns snap one per screen width, so a swipe moves to the next member.
 */
function CompareView({
  threadId,
  run,
  onPeek,
}: {
  threadId: string;
  run: BackgroundRunView;
  onPeek: (key: string) => void;
}) {
  return (
    <div className="grid min-h-0 flex-1 snap-x snap-mandatory auto-cols-[minmax(min(22rem,calc(100%-2rem)),1fr)] grid-flow-col overflow-x-auto overscroll-x-contain">
      {run.members.map((member) => (
        <section
          key={member.key}
          aria-label={`${member.label} output`}
          className="flex min-h-0 snap-start flex-col border-r last:border-r-0"
        >
          <header className="flex min-w-0 items-center gap-2 border-b px-3 py-2">
            <span className="shrink-0 text-[13px] font-medium">{member.label}</span>
            <MemberFacts member={member} className="flex-1" />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={`Peek ${member.label}`}
              onClick={() => onPeek(member.key)}
            >
              Peek
            </Button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
            <MemberOutput threadId={threadId} run={run} member={member} />
          </div>
        </section>
      ))}
    </div>
  );
}
