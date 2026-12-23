/**
 * The setup agent on the sync `thread` topic, under `setup:<projectId>` (OQ-7): the same messages a
 * tree thread sends, so the chat's transcript and composer read both alike. The snapshot holds
 * every row. A new session or a compaction sends a new snapshot.
 */
import type { Capabilities, HarnessId } from "@pi-canopy/shared/harness";
import { ProjectIdSchema, type ProjectId } from "@pi-canopy/shared/keys";
import { setupThreadId } from "@pi-canopy/shared/project-setup/project-setup";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { withPrefixedThreads } from "@/features/sync/prefixed-threads";
import type { TopicRegistry, Unsubscribe } from "@/features/sync/topics";
import { LiveStream } from "@/features/transcript/live-stream";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import type { SetupAgents, TimedEvent } from "./setup-agents";

export type SetupTopicDeps = {
  /** Asked per subscription: the store opens after the topics are wired. */
  readonly agents: () => SetupAgents;
  readonly harnessOf: (projectId: ProjectId) => HarnessId;
  readonly registry: Pick<HarnessRegistry, "capabilities">;
};

export function withSetupThreads({
  topics,
  ...deps
}: SetupTopicDeps & { readonly topics: TopicRegistry }): TopicRegistry {
  return withPrefixedThreads({
    topics,
    prefix: "setup:",
    subscribe: ({ key, send }) =>
      subscribeAgent({ deps, projectId: ProjectIdSchema.parse(key), send }),
  });
}

function headerOf(args: {
  readonly id: string;
  readonly harness: HarnessId;
  readonly capabilities: Capabilities;
  readonly running: boolean;
}): ThreadHeader {
  const { id, harness, capabilities, running } = args;
  return {
    id,
    shortId: "setup",
    rootId: id,
    parentId: null,
    kind: "head",
    title: "Setup agent",
    mode: "discuss",
    lifecycle: "active",
    status: { kind: running ? "building" : "idle" },
    archived: false,
    lastActivityAt: 0,
    tags: [],
    tree: { archived: false, harness, capabilities },
    suggestedTags: [],
    pulledFrom: [],
    dependsOn: [],
  };
}

const composerOf = (running: boolean): ComposerState => ({
  running,
  busyOptions: ["steer", "followUp", "interrupt"],
  banner: null,
  settings: defaultRunSettingsView(),
});

async function subscribeAgent({
  deps,
  projectId,
  send,
}: {
  readonly deps: SetupTopicDeps;
  readonly projectId: ProjectId;
  readonly send: (message: ServerMessage) => void;
}): Promise<Unsubscribe> {
  const agents = deps.agents();
  const id = setupThreadId(projectId);
  let stream: LiveStream | undefined;
  /** Counts snapshots, so a read that a newer one replaced sends nothing. */
  let reads = 0;
  /** The time of the event being handled, so a replayed turn keeps its real length. */
  let at = 0;

  const play = (timed: TimedEvent): void => {
    at = timed.at;
    stream?.handle(timed.event);
  };
  const state = () => {
    const harness = deps.harnessOf(projectId);
    const found = deps.registry.capabilities(harness);
    if (!found.ok) throw new Error(`${harness} is not registered`);
    const off = { on: false, reason: "Not available for the setup agent." } as const;
    const capabilities: Capabilities = { ...found.value, fork: off, retry: off };
    const running = agents.isRunning(projectId);
    const header = headerOf({ id, harness, capabilities, running });
    return { capabilities, header, composer: composerOf(running) };
  };

  const snapshot = async (): Promise<void> => {
    const read = ++reads;
    stream?.dispose();
    stream = undefined;
    const { entries, turn } = await agents.transcript(projectId);
    if (read !== reads) return;
    const { capabilities, header, composer } = state();
    send({
      type: "thread.snapshot",
      id,
      header,
      composer,
      rows: rowsFromEntries({ entries, capabilities }),
      more: false,
      cards: [],
      forks: [],
      plans: [],
    });
    stream = new LiveStream({
      threadId: id,
      capabilities,
      nextSeq: entries.length,
      saved: entries,
      emit: send,
      clock: () => at,
    });
    for (const timed of turn) play(timed);
  };

  await agents.open(projectId);
  const stop = agents.watch(projectId, (change) => {
    if (change.kind === "reset") return snapshot();
    play(change);
    if (change.event.type !== "turnStarted" && change.event.type !== "turnEnded") return undefined;
    const { header, composer } = state();
    send({ type: "thread.header", id, header });
    send({ type: "thread.composer", id, composer });
    return undefined;
  });
  await snapshot();
  return () => {
    stop();
    reads += 1;
    stream?.dispose();
  };
}
