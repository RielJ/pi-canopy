import { statusTone, ThreadStatusChip } from "@/features/threads/status-chip";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import type { SessionSleepState } from "@pi-canopy/shared/threads/thread-summary";
import { ArrowDownIcon } from "lucide-react";
import { useStore } from "zustand";
import { waitingLine, type JumpTargets } from "../transcript/jump-targets";
import { useTranscriptNav, type TranscriptNav } from "../transcript/scroll/transcript-nav";

/** What the status chip scrolls to, or undefined where it only reports. */
type Jump = { readonly label: string; readonly row: number | undefined };

function jumpFor(status: ThreadStatus, jumps: JumpTargets): Jump | undefined {
  switch (statusTone(status)) {
    case "attention": {
      const row = jumps.question?.row;
      return { label: row === undefined ? "Go to the latest" : "Go to the open question", row };
    }
    case "failed": {
      const row = jumps.failure;
      return { label: row === undefined ? "Go to the latest" : "Go to the error", row };
    }
    case "running":
      return { label: "Go to the live step", row: undefined };
    case "done":
    case "neutral":
      return undefined;
  }
}

type Shown = {
  readonly status: ThreadStatus;
  readonly sleep?: SessionSleepState | undefined;
};

/**
 * The header's status chip. Needs you, Failed and the running statuses are buttons that scroll to
 * what the status is about: the open question, the error, the live step (the transcript's end). On
 * phones those show only the dot and the arrow, so the title keeps the room; the button's name
 * still says the status.
 */
export function StatusJump({ status, sleep }: Shown) {
  const nav = useTranscriptNav();
  if (nav === null) return <ThreadStatusChip status={status} sleep={sleep} />;
  return <StatusJumpIn status={status} sleep={sleep} nav={nav} />;
}

function StatusJumpIn({ status, sleep, nav }: Shown & { readonly nav: TranscriptNav }) {
  const jumps = useStore(nav.store, (state) => state.jumps);
  // A waking session has nothing to jump to yet.
  const jump = sleep === "waking" ? undefined : jumpFor(status, jumps);
  if (jump === undefined) return <ThreadStatusChip status={status} sleep={sleep} />;
  const { row } = jump;
  return (
    <button
      type="button"
      className="shrink-0 rounded-4xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:-my-1.5 pointer-coarse:py-1.5"
      title={jump.label}
      onClick={() => (row === undefined ? nav.scrollToLatest() : nav.scrollToRow(row))}
    >
      <ThreadStatusChip
        status={status}
        sleep={sleep}
        className="hover:brightness-125"
        labelClassName="max-sm:sr-only"
      >
        <ArrowDownIcon aria-hidden className="size-3" />
      </ThreadStatusChip>
      <span className="sr-only">: {jump.label}</span>
    </button>
  );
}

/**
 * Under the header while the thread needs an answer and the question is out of view: what it
 * asks, and a jump to it (mockup C).
 */
export function WaitingBar({ status }: { status: ThreadStatus | undefined }) {
  const nav = useTranscriptNav();
  if (nav === null || status?.kind !== "needs_you") return null;
  return <WaitingBarFor nav={nav} />;
}

function WaitingBarFor({ nav }: { nav: TranscriptNav }) {
  const question = useStore(nav.store, (state) => state.jumps.question);
  const hidden = useStore(nav.store, (state) =>
    question === undefined ? false : question.row > state.bottomRow || question.row < state.topRow,
  );
  if (question === undefined || !hidden) return null;
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-2">
      <div
        role="status"
        className="flex items-center gap-3 rounded-lg bg-status-attention/10 py-1.5 pr-1.5 pl-3 text-sm"
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-attention" />
        <p className="min-w-0 flex-1 truncate">{waitingLine(question)}</p>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium text-status-attention outline-none hover:bg-status-attention/15 focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:py-2.5"
          onClick={() => nav.scrollToRow(question.row)}
        >
          Answer
          <ArrowDownIcon aria-hidden className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
