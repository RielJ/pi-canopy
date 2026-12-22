/**
 * A background run member on the `thread` topic, under its `bgrun:` id, so the peek shows it like a
 * node's transcript. The member is no session of the harness's: nothing reports its events, so the
 * topic reads its saved transcript again whenever its run shows progress. It keeps looking after
 * the member finished, because a follow-up starts it again.
 */
import {
  type BackgroundMember,
  type BackgroundMemberRef,
  memberThreadId,
} from "@pi-canopy/shared/background-runs/background-runs";
import type { Capabilities } from "@pi-canopy/shared/harness";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Unsubscribe } from "@/features/sync/topics";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import type { BackgroundSources } from "../sessions/background-sources";

const POLL_MS = 1_000;
const READ_ONLY = "Not available for a background run.";

export type MemberTopicDeps = {
  readonly sources: BackgroundSources;
  readonly registry: Pick<HarnessRegistry, "capabilities">;
  readonly log: Logger;
  /** How often the run is read; tests pass a short one. */
  readonly pollMs?: number;
};

type MemberState = {
  readonly header: ThreadHeader;
  readonly composer: ComposerState;
  readonly rows: readonly TranscriptRow[];
};

function statusOf(member: BackgroundMember): ThreadStatus {
  switch (member.status) {
    case "running":
      return { kind: "building" };
    case "done":
      return { kind: "idle" };
    case "error":
      return { kind: "failed", reason: member.failure ?? "The run stopped on an error." };
    default: {
      const _exhaustive: never = member.status;
      return _exhaustive;
    }
  }
}

export async function subscribeMember(args: {
  readonly deps: MemberTopicDeps;
  readonly member: BackgroundMemberRef;
  readonly send: (message: ServerMessage) => void;
}): Promise<Unsubscribe> {
  const { deps, member: ref, send } = args;
  const { sources, registry, log } = deps;
  const id = memberThreadId(ref);
  const harness = sources.harness(ref.owner);
  const known = harness === undefined ? undefined : registry.capabilities(harness);
  if (harness === undefined || known?.ok !== true) throw new Error(`No thread ${ref.owner}`);
  const off = { on: false, reason: READ_ONLY } as const;
  const capabilities: Capabilities = { ...known.value, fork: off, retry: off };

  /** The member as its run shows it; undefined when either is gone. */
  const findMember = async (): Promise<BackgroundMember | undefined> => {
    const runs = await sources.runs(ref.owner);
    const run = runs?.find(({ runId }) => runId === ref.runId);
    return run?.members.find(({ key }) => key === ref.key);
  };

  const read = async (member: BackgroundMember): Promise<MemberState> => {
    const entries = (await sources.memberTranscript(ref)) ?? [];
    return {
      header: {
        id,
        shortId: ref.key,
        rootId: id,
        parentId: null,
        kind: "head",
        title: member.label,
        mode: "discuss",
        lifecycle: "active",
        status: statusOf(member),
        archived: false,
        lastActivityAt: member.updatedAt,
        tags: [],
        tree: { archived: false, harness, capabilities },
        suggestedTags: [],
        pulledFrom: [],
        dependsOn: [],
      },
      composer: {
        running: member.status === "running",
        busyOptions: [],
        banner: null,
        settings: defaultRunSettingsView(),
      },
      rows: rowsFromEntries({ entries, capabilities }),
    };
  };

  const first = await findMember();
  if (first === undefined) throw new Error(`No member ${ref.key} in run ${ref.runId}`);
  /** The member as last read: its numbers move whenever its transcript grows. */
  let seen = JSON.stringify(first);
  const start = await read(first);
  let header = JSON.stringify(start.header);
  let composer = JSON.stringify(start.composer);
  const jsonByKey = (rows: readonly TranscriptRow[]) =>
    new Map(rows.map((row) => [row.key, JSON.stringify(row)]));
  let rows = jsonByKey(start.rows);
  send({
    type: "thread.snapshot",
    id,
    header: start.header,
    composer: start.composer,
    rows: [...start.rows],
    more: false,
    cards: [],
    forks: [],
    plans: [],
  });

  let closed = false;
  let timer: NodeJS.Timeout | undefined;

  const refresh = async (): Promise<void> => {
    const member = await findMember();
    if (member === undefined) return;
    const json = JSON.stringify(member);
    if (json === seen) return;
    const now = await read(member);
    if (closed) return;
    seen = json;
    const nextRows = jsonByKey(now.rows);
    const upsert = now.rows.filter((row) => rows.get(row.key) !== nextRows.get(row.key));
    const remove = [...rows.keys()].filter((key) => !nextRows.has(key));
    rows = nextRows;
    if (upsert.length + remove.length > 0) send({ type: "thread.rows", id, upsert, remove });
    const nextHeader = JSON.stringify(now.header);
    if (nextHeader !== header) send({ type: "thread.header", id, header: now.header });
    header = nextHeader;
    const nextComposer = JSON.stringify(now.composer);
    if (nextComposer !== composer) send({ type: "thread.composer", id, composer: now.composer });
    composer = nextComposer;
  };

  const schedule = (): void => {
    if (closed) return;
    timer = setTimeout(() => {
      void refresh()
        .catch((err: unknown) => log.warn({ err, threadId: id }, "a member was not read again"))
        .then(schedule);
    }, deps.pollMs ?? POLL_MS);
    timer.unref();
  };
  schedule();

  return () => {
    closed = true;
    clearTimeout(timer);
  };
}
