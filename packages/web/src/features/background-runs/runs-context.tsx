import type { BackgroundRunView } from "@pi-canopy/shared/background-runs/background-run";
import { createContext, use, useMemo, type ReactNode } from "react";
import { useBackgroundRuns } from "./background-runs-api";
import { RunCard } from "./run-card";
import { COMPARE_TAB, usePeekRoute } from "./peek-route";

/** The open thread's background runs, by the tool call that started each one. */
const RunsContext = createContext<ReadonlyMap<string, BackgroundRunView> | null>(null);

type RunsProviderProps = {
  threadId: string;
  callOfRun: ReadonlyMap<string, string>;
  children: ReactNode;
};

/**
 * Fetches the thread's runs once its transcript names one. `callOfRun` maps each run id to the
 * id of the call that started it (`runAnchors` in the transcript). A transcript with no run
 * call sends no request.
 */
export function RunsProvider(props: RunsProviderProps) {
  if (props.callOfRun.size === 0) return props.children;
  return <FetchedRuns {...props} />;
}

function FetchedRuns({ threadId, callOfRun, children }: RunsProviderProps) {
  const expected = useMemo(() => new Set(callOfRun.keys()), [callOfRun]);
  const { data: runs } = useBackgroundRuns(threadId, expected);
  const byCall = useMemo(() => {
    const map = new Map<string, BackgroundRunView>();
    for (const run of runs ?? []) {
      const call = callOfRun.get(run.runId);
      if (call !== undefined) map.set(call, run);
    }
    return map;
  }, [runs, callOfRun]);
  return <RunsContext value={byCall}>{children}</RunsContext>;
}

/**
 * The run card for the call `toolCallId` started, or `fallback` when it started none (or the
 * server has not listed it yet). `frame` wraps the card, such as a transcript step.
 */
export function RunAtToolCall({
  toolCallId,
  frame = (card) => card,
  fallback = null,
}: {
  toolCallId: string;
  frame?: (card: ReactNode) => ReactNode;
  fallback?: ReactNode;
}) {
  const run = use(RunsContext)?.get(toolCallId);
  return run === undefined ? fallback : frame(<PeekableRunCard run={run} />);
}

/** A run card whose rows open the peek overlay on that member, and Compare on every output. */
function PeekableRunCard({ run }: { run: BackgroundRunView }) {
  const peek = usePeekRoute();
  return (
    <RunCard
      run={run}
      onPeek={(key) => peek.open(run.runId, key)}
      onCompare={() => peek.open(run.runId, COMPARE_TAB)}
    />
  );
}
