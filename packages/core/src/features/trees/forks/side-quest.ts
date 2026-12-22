/**
 * `POST /threads/:id/side-quest`: a new node below the source with a fresh conversation. It is a
 * draft the user starts, like a fork its parent does not wait for it, and it takes no place in the
 * wave (`isAwaited`).
 *
 * Its brief is written after the response, by the harness's small model from the source's saved
 * transcript, so the source's session is never touched. Until then the record has no brief. When
 * the model gives none, the brief is the user's own words. A restart cuts the call off, and the
 * next boot makes it again.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import {
  type CreatedThreadResponse,
  CreatedThreadResponseSchema,
  type SideQuestRequest,
} from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import { z } from "zod";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { conflict, notFound } from "../cards/answer-card";
import type { RequestReplays } from "../create/request-replays";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import {
  BRIEF_SYSTEM_PROMPT,
  briefRequestText,
  conversationText,
  fallbackBrief,
  type QuestRequest,
} from "./side-quest-brief";

const SIDE_QUEST_ROUTE = "POST /threads/:id/side-quest";
/** Keeps a quest's instruction, by the quest's id, for a brief that a restart cut off. */
const INSTRUCTION_KEY = "side-quest instruction";
const InstructionSchema = z.object({ instruction: z.string().optional() });

const TIMEOUT_MS = 60_000;

/** A quest the user already started goes by their message; it never sees a brief written later. */
const needsBrief = ({ kind, brief, lifecycle }: ThreadRecord): boolean =>
  kind === "side_quest" && brief === null && (lifecycle === "draft" || lifecycle === "dropped");

export interface SideQuests {
  create(args: {
    readonly threadId: ThreadId;
    readonly body: SideQuestRequest;
  }): CreatedThreadResponse;
  /** Writes the briefs a stopped server left unwritten. Does not wait for them. */
  start(): void;
}

export function createSideQuests({
  records,
  replays,
  registry,
  readTranscript,
  signal,
  log,
  now = Date.now,
  timeoutMs = TIMEOUT_MS,
}: {
  records: ThreadRecords;
  replays: RequestReplays;
  registry: Pick<HarnessRegistry, "get">;
  /** Opens no session. */
  readTranscript: (thread: ThreadRecord) => Promise<readonly TranscriptEntry[]>;
  /** Aborted when the server closes: nothing is written after that. */
  signal: AbortSignal;
  log: Pick<Logger, "error" | "info">;
  now?: () => number;
  timeoutMs?: number;
}): SideQuests {
  /** The model's brief, or undefined when it gave none. */
  async function askForBrief(quest: ThreadRecord, request: QuestRequest) {
    const source = quest.parentId === null ? undefined : records.getThread(quest.parentId);
    const tree = records.getTree(quest.treeId);
    const harness = tree === undefined ? undefined : registry.get(tree.harness);
    if (source === undefined || harness === undefined || !harness.ok) return undefined;
    const conversation = conversationText(await readTranscript(source));
    if (conversation === "") return undefined;
    const reply = await harness.value.oneShot({
      system: BRIEF_SYSTEM_PROMPT,
      input: briefRequestText(request, conversation),
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (reply.ok) return reply.value.trim() || undefined;
    log.info({ threadId: quest.id, problem: reply.error }, "side quest: no brief from the model");
    return undefined;
  }

  async function writeBrief(quest: ThreadRecord, request: QuestRequest): Promise<void> {
    let written: string | undefined;
    try {
      written = await askForBrief(quest, request);
    } catch (err) {
      log.error({ err, threadId: quest.id }, "side quest: writing the brief failed");
    }
    if (signal.aborted) return;
    records.batch(() => {
      const current = records.getThread(quest.id);
      if (current === undefined || !needsBrief(current)) return;
      records.updateThread({
        id: quest.id,
        patch: { brief: written ?? fallbackBrief(request) },
      });
    });
  }

  function writeInBackground(quest: ThreadRecord, request: QuestRequest): void {
    writeBrief(quest, request).catch((err: unknown) => {
      log.error({ err, threadId: quest.id }, "side quest: saving the brief failed");
    });
  }

  function resume(quest: ThreadRecord): void {
    const saved = replays.find({
      route: INSTRUCTION_KEY,
      requestId: quest.id,
      schema: InstructionSchema,
    });
    writeInBackground(quest, { title: quest.title, instruction: saved?.instruction });
  }

  return {
    create({ threadId, body }) {
      const { requestId, title, instruction, mode = "discuss" } = body;
      const replay = replays.find({
        route: SIDE_QUEST_ROUTE,
        requestId,
        schema: CreatedThreadResponseSchema,
      });
      if (replay !== undefined) return replay;

      const source = records.getThread(threadId);
      const tree = source === undefined ? undefined : records.getTree(source.treeId);
      if (source === undefined || tree === undefined) throw notFound(`No thread ${threadId}`);
      if (tree.closed !== null) {
        throw conflict("This tree is closed. Reopen it to spin off a side quest.");
      }
      if (source.lifecycle === "dropped") throw conflict("This node was removed from its tree.");

      const response: CreatedThreadResponse = { threadId: randomUUID() };
      const quest = records.batch(() => {
        const created = records.createThread({
          id: response.threadId,
          treeId: tree.id,
          parentId: source.id,
          kind: "side_quest",
          title,
          mode,
          role: mode,
          lifecycle: "draft",
          runSettings: source.runSettings,
          createdAt: now(),
        });
        replays.save({ route: SIDE_QUEST_ROUTE, requestId, response });
        replays.save({ route: INSTRUCTION_KEY, requestId: created.id, response: { instruction } });
        return created;
      });
      writeInBackground(quest, { title, instruction });
      return response;
    },

    start() {
      for (const quest of records.listThreads({ archived: true })) {
        if (needsBrief(quest)) resume(quest);
      }
    },
  };
}
