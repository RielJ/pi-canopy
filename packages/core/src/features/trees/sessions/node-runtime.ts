/**
 * Node sessions, the tools they hand out and the children they start, wired over the trees
 * feature's records.
 */
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { CheckCommands } from "@pi-canopy/shared/project-setup/project-setup";
import { DEFAULT_BUILD_CAP } from "@pi-canopy/shared/settings/project-settings";
import type { Store } from "@/features/store/store";
import { createFileTaskTool } from "@/features/tasks/file-task-tool";
import type { TaskService } from "@/features/tasks/task-service";
import { createChildTasks } from "@/features/tasks/child-tasks";
import { createTaskTools } from "@/features/tasks/task-tools";
import { createAskStore } from "../asks/ask-store";
import { createListQuestionsTool } from "../asks/list-questions";
import { createAskTools } from "../asks/ask-tools";
import { type Asks, createAsks } from "../asks/asks";
import { type CardAnswers, createCardAnswers } from "../cards/answer-card";
import { createBuildChoices } from "../build-choice/propose-build";
import { createProposeCompleteTool } from "../build-choice/propose-complete";
import { createAskUserTools } from "../cards/ask-user";
import { createCardStore } from "../cards/card-store";
import { type AllowedReads, createHarnessCards, NO_ALLOWED_READS } from "../cards/harness-cards";
import { createNodeWaits, type NodeWaits } from "../cards/node-waits";
import { type ChildNotes, createChildNotes } from "../children/child-notes";
import { createEditTools } from "../children/edit-tools";
import { createListNodesTool } from "../children/list-nodes";
import { createChildSettings, type SkillsAt } from "../children/child-settings";
import { createProposeChildrenTool } from "../children/propose-children";
import { createNodeRemoval } from "../children/remove-node";
import { createHandOverTool } from "../children/hand-over";
import { createReportTool } from "../children/report";
import { type ChildScheduler, createChildScheduler } from "../children/scheduler";
import type { ChildLimitOf } from "../children/start-ready";
import { unblock } from "../children/unblock";
import { createDecisionNotes } from "../decisions/decision-notes";
import { createDecisionTools } from "../decisions/decision-tools";
import { createEditing, type Editing } from "../editing/start-editing";
import { createCheckRecords } from "../landing/check-records";
import { type ChildLanding, createChildLanding } from "../landing/land-child";
import { createLandingChecks, type TakeSlot } from "../landing/landing-checks";
import { createMergeAnywayTool } from "../landing/merge-anyway";
import { createNeedsYou, type NeedsYou } from "../needs-you/needs-you";
import { createSentMessages, type SentMessages } from "../messages/sent-messages";
import { createOwnsCheck, type OwnsCheck } from "../owns/owns-check";
import { createReadFiles, type ReadFiles } from "../reads/read-files";
import { createSnapshots, type Snapshots } from "../snapshots/turn-snapshots";
import { lastTurnAfter } from "../records/last-turn";
import type { ThreadRecords } from "../records/thread-records";
import { createSuggestTagsTool } from "../tags/suggest-tags";
import { createToolCalls } from "../tools/tool-calls";
import { type NodeToolSet, toolNamesFor } from "../tools/tool-list";
import { createHandFiles } from "../worktrees/hand-files";
import type { Worktrees } from "../worktrees/worktrees";
import { createCutTurns } from "./cut-turns";
import { createNodeFolders, type NodeFolders } from "./node-folders";
import {
  createNodeOutbox,
  isBriefUpdate,
  isFromUser,
  isResume,
  type NodeOutbox,
} from "./node-outbox";
import { createNodeSessions, type NodeSessions } from "./node-sessions";
import { createSessionSleep, type SessionSleep } from "./session-sleep";
import { isActivityEvent } from "../sync/session-watch";
import { createWorkClock, type WorkClock } from "../work-time/work-clock";

export interface NodeRuntime {
  readonly sessions: NodeSessions;
  /** Puts idle sessions to sleep. */
  readonly sleep: SessionSleep;
  readonly folders: NodeFolders;
  /** Canopy's own messages to nodes. */
  readonly outbox: NodeOutbox;
  /** Which transcript entries are canopy's messages. */
  readonly sent: SentMessages;
  readonly scheduler: ChildScheduler;
  /** What canopy told each child; cleared when its work changes. */
  readonly notes: ChildNotes;
  readonly editing: Editing;
  readonly limitOf: ChildLimitOf;
  readonly landing: ChildLanding;
  readonly owns: OwnsCheck;
  /** The files each node read, and which changed since. */
  readonly reads: ReadFiles;
  /** Each editing node's folder before and after its turns. */
  readonly snapshots: Snapshots;
  /** The user's answers to what nodes wait on. */
  readonly answers: CardAnswers;
  readonly asks: Asks;
  readonly waits: NodeWaits;
  /** Ends what removed nodes wait on, and passes on what they had to answer. Use inside a batch. */
  readonly endWaits: (ids: readonly ThreadId[]) => void;
  readonly needsYou: NeedsYou;
  /** How long each node has worked. */
  readonly workClock: WorkClock;
  /** Picks up what a stopped server left behind. Does not wait for it. */
  start(): void;
  stop(): Promise<void>;
}

export function createNodeRuntime({
  store,
  records,
  registry,
  worktrees,
  checksOf = () => undefined,
  takeSlot,
  checkLimitMs,
  limitOf = () => DEFAULT_BUILD_CAP,
  allowedReads = NO_ALLOWED_READS,
  dataDir,
  protectedPaths = [dataDir],
  log,
  now = Date.now,
  tasks,
  onTurnStarted,
  skillsAt = async () => [],
}: {
  store: Store;
  /** The server's one `ThreadRecords`. */
  records: ThreadRecords;
  registry: HarnessRegistry;
  worktrees: Worktrees;
  /** The check commands of the project at `repoPath`. */
  checksOf?: ((repoPath: string) => CheckCommands | undefined) | undefined;
  /** Waits for room on the machine before checks run. Absent: they run at once. */
  takeSlot?: TakeSlot | undefined;
  /** Tests: a check that runs longer is stopped, and failed. */
  checkLimitMs?: number | undefined;
  /** The build limit of the project at `repoPath`. Asked at every start. */
  limitOf?: ChildLimitOf | undefined;
  /** Absent: every read outside a worktree asks, and nothing can be allowed for good. */
  allowedReads?: AllowedReads | undefined;
  /** Snapshots go under `<dataDir>/snapshots`. */
  dataDir: string;
  /** No node may touch these. Absent: only `dataDir`. */
  protectedPaths?: readonly string[] | undefined;
  log: Logger;
  now?: () => number;
  /** Called only when a task tool runs. Absent: the tools answer with an error. */
  tasks?: (() => TaskService) | undefined;
  /** Runs before the records tell anyone of the turn. */
  onTurnStarted?: ((treeId: TreeId) => void) | undefined;
  /** Absent: there are no skills to give a child. */
  skillsAt?: SkillsAt | undefined;
}): NodeRuntime {
  const sent = createSentMessages({ store });
  const calls = createToolCalls({ store, records, log, now });
  const cards = createCardStore({ store, records, now });
  const askStore = createAskStore({ store, records, now });
  const waits = createNodeWaits({ records, cards, asks: askStore });
  /** The node waits for one thing less. */
  const advance = ({ threadId, treeId }: { threadId: ThreadId; treeId: TreeId }): void => {
    scheduler.kick(treeId);
    // A kick settles children only, and this node can be the head.
    scheduler.wentQuiet(threadId);
  };
  const folders = createNodeFolders({ records, worktrees });
  const sessions = createNodeSessions({
    records,
    registry,
    worktrees,
    checksOf,
    folders,
    log,
    toolsFor: ({ threadId, ...node }, { capabilities }) =>
      toolNamesFor(node).map((name) => {
        const isPlain = name === "propose_children" && !capabilities.agentProfiles.on;
        return calls.bind({ tool: isPlain ? proposeWithoutProfiles : tools[name], threadId });
      }),
    aroundStop: (threadId, abort) => cutTurns.stop(threadId, abort),
    onEvent(threadId, heard) {
      // The last events of a deleted node: there is nothing left to write them to.
      const thread = records.getThread(threadId);
      if (thread === undefined) return;
      sleep.touch(threadId);
      // The process can stop while the user's Stop is on its way to it: the turn ended by the Stop.
      const event: typeof heard =
        heard.type === "turnEnded" &&
        heard.outcome.kind === "failed" &&
        heard.outcome.cut !== undefined &&
        notes.count(threadId, "aborted") > 0
          ? { ...heard, outcome: { kind: "aborted" } }
          : heard;
      // The turn of a resume the user stopped: it stays on record as stopped until it is aborted.
      const isCancelled = outbox.isCancelling(threadId);
      if (event.type === "turnStarted") onTurnStarted?.(thread.treeId);
      if (event.type === "userMessage" && event.requestId !== undefined) {
        sent.claim({ threadId, requestId: event.requestId, entry: event.entry });
      }
      // A resume only lets the turn that reported go on.
      if (event.type === "userMessage" && !isResume(event.requestId)) {
        unblock({ records, notes }, { threadId, isNewBrief: isBriefUpdate(event.requestId) });
      }
      // Before the rest: a card its harness stopped waiting for must not keep the node parked below.
      harnessCards.onEvent(threadId, event);
      // Before `wentQuiet` below, which can land the node's work.
      snapshots.onEvent(threadId, event);
      if (event.type === "toolCallEnded") reads.called(threadId, event.call);
      const lastTurn = lastTurnAfter(thread.lastTurn, event, { isFromUser, isResume, now });
      const isCut =
        event.type === "turnEnded" &&
        event.outcome.kind === "failed" &&
        event.outcome.cut === "process";
      // Not for an archived node: Your turn does not show it, and a record change makes the cleanup
      // remove its folder right when archiving stops its turn, before the user can unarchive it.
      if (lastTurn !== thread.lastTurn && !thread.archived && !isCancelled) {
        // Together: nobody is told of a failed turn that goes on.
        records.batch(() => {
          // An ended turn is activity: open views load the node's stats and changes again.
          const ended = event.type === "turnEnded" ? { lastActivityAt: now() } : {};
          records.updateThread({ id: threadId, patch: { lastTurn, ...ended } });
          if (isCut) cutTurns.cutOff(threadId);
        });
      }
      if (event.type === "turnStarted" && !isCancelled) notes.setAborted(threadId, false);
      if (event.type === "turnEnded" && !isCancelled) {
        // Close stops the turns of a tree it already marked closed. That is not the user's Stop, so
        // after Reopen the node is reminded like any other (F93).
        const isClosed = records.getTree(thread.treeId)?.closed !== null;
        notes.setAborted(threadId, event.outcome.kind === "aborted" && !isClosed);
        // What came while the Stop was on its way. An `interrupt` also aborts, but is no Stop.
        if (cutTurns.isStopping(threadId) && !isClosed) outbox.holdBack(threadId);
      }
      if (event.type === "turnEnded" || event.type === "backgroundIdle") {
        // What the folder holds now is the node's own work, not a person's (CL-4).
        worktrees.touch(threadId);
        scheduler.wentQuiet(threadId);
        // Sends what `cutOff` posted.
        if (isCut) scheduler.kick(thread.treeId);
      }
      // No `touch`: a compaction writes nothing to the folder, so what changed there is a person's.
      if (event.type === "compactionEnded") scheduler.wentQuiet(threadId);
      if (isActivityEvent(event)) workClock.check(threadId);
    },
  });
  const reads = createReadFiles({ store, records, worktrees, log });
  const snapshots = createSnapshots({ store, records, dataDir, log, now });
  const owns = createOwnsCheck({ store, records, worktrees, sessions, log, now });
  const decisionNotes = createDecisionNotes({ store, records });
  const outbox = createNodeOutbox({
    store,
    records,
    sessions,
    sent,
    waits,
    ridersOf: (threadId) => [decisionNotes.riderFor(threadId), owns.riderFor(threadId)],
    readsRiderFor: (threadId) => reads.riderFor(threadId),
    beforeDelivery: (threadId, requestId) => snapshots.hold(threadId, requestId),
    log,
    now,
  });
  const workClock = createWorkClock({ store, records, registry, waits, log, now });
  const sleep = createSessionSleep({ records, sessions, outbox, waits, log, now });
  const notes = createChildNotes({ store, outbox, now });
  const editing = createEditing({
    store,
    records,
    registry,
    worktrees,
    folders,
    sessions,
    outbox,
    notes,
    cards,
    waits,
    log,
    now,
  });
  const cutTurns = createCutTurns({
    records,
    outbox,
    sessions,
    notes,
    waits,
    editing,
    wentQuiet: (threadId) => scheduler.wentQuiet(threadId),
    log,
    now,
  });
  const asks = createAsks({
    records,
    store: askStore,
    waits,
    outbox,
    sessions,
    notes,
    advance,
  });
  const checkRecords = createCheckRecords({ store, now });
  const landing = createChildLanding({
    records,
    worktrees,
    folders,
    reads,
    snapshots,
    checksOf,
    checks: createLandingChecks({ records: checkRecords, takeSlot, limitMs: checkLimitMs }),
    checkRecords,
    notes,
  });
  const scheduler = createChildScheduler({
    cutTurns,
    editing,
    limitOf,
    owns,
    asks,
    records,
    outbox,
    sessions,
    landing,
    notes,
    waits,
    worktrees,
    log,
  });
  const endWaits = (ids: readonly ThreadId[]): void => {
    for (const id of ids) cards.withdraw(id);
    asks.dropped(ids);
  };
  const removal = createNodeRemoval({
    records,
    cards,
    outbox,
    scheduler,
    sessions,
    onDropped: endWaits,
  });
  const kick = (treeId: TreeId): void => scheduler.kick(treeId);
  const childSettings = createChildSettings({ records, registry, skillsAt });
  const childTasks = createChildTasks({ records, tasks });
  const buildChoices = createBuildChoices({
    tasks: childTasks,
    records,
    cards,
    outbox,
    editing,
    scheduler,
    settings: childSettings,
    now,
  });
  const answers = createCardAnswers({
    records,
    cards,
    outbox,
    sessions,
    removal,
    buildChoices,
    allowedReads,
    advance,
    log,
  });
  const harnessCards = createHarnessCards({
    cards,
    answers,
    opened(threadId) {
      const treeId = records.getThread(threadId)?.treeId;
      if (treeId !== undefined) kick(treeId);
    },
    records,
    sessions,
    allowedReads,
    log,
  });
  const proposing = {
    records,
    scheduler,
    settings: childSettings,
    tasks: childTasks,
    buildChoices,
  };
  const proposeWithoutProfiles = createProposeChildrenTool({ ...proposing, hasProfiles: false });
  const handFiles = createHandFiles({ records, folders, protectedPaths });
  const tools: NodeToolSet = {
    list_nodes: createListNodesTool({ records }),
    propose_children: createProposeChildrenTool({ ...proposing, hasProfiles: true }),
    remove_node: removal.tool,
    ...createEditTools({ records, outbox, scheduler, notes }),
    merge_anyway: createMergeAnywayTool({ records, notes, checks: checkRecords, scheduler }),
    start_editing: editing.tool,
    propose_build: buildChoices.tool,
    start_sessions: buildChoices.sessionsTool,
    propose_complete: createProposeCompleteTool({ records }),
    report: createReportTool({ records, outbox, scheduler, now }),
    hand_over: createHandOverTool({ records, outbox, scheduler, handFiles }),
    ...createAskUserTools({ records, cards, kick }),
    ...createAskTools({ records, asks, answers, kick, handFiles }),
    list_questions: createListQuestionsTool({ records, cards, asks: askStore }),
    ...createDecisionTools({ store, records, now }),
    suggest_tags: createSuggestTagsTool({ records }),
    file_task: createFileTaskTool({ records, tasks }),
    ...createTaskTools({ records, tasks }),
  };
  return {
    sessions,
    sleep,
    folders,
    outbox,
    sent,
    scheduler,
    notes,
    editing,
    limitOf,
    landing,
    owns,
    reads,
    snapshots,
    answers,
    asks,
    waits,
    endWaits,
    needsYou: createNeedsYou({ records, cards, asks: askStore }),
    workClock,
    start() {
      scheduler.start();
      snapshots.start();
      sleep.start();
      workClock.start();
    },
    async stop() {
      workClock.stop();
      // First: the scheduler waits for the landings on their way.
      landing.stop();
      await Promise.all([scheduler.stop(), sleep.stop(), outbox.stop()]);
      sessions.stop();
      await snapshots.stop();
    },
  };
}
