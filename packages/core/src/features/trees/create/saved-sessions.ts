/**
 * History: the sessions the harness saved itself, and resuming one as a tree. The tree's head goes
 * on in the saved session's own file, asleep until its first message.
 */
import { randomUUID } from "node:crypto";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ProjectId, ThreadId } from "@pi-canopy/shared/keys";
import type { ResumeSessionRequest, SavedSessionView } from "@pi-canopy/shared/tree/saved-sessions";
import {
  type CreateTreeResponse,
  CreateTreeResponseSchema,
} from "@pi-canopy/shared/tree/tree-routes";
import { ApiRouteError, unsupported } from "@/app/errors";
import type { SavedSession } from "@/features/harness/port/harness";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { notFound } from "../cards/answer-card";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeSessions } from "../sessions/node-sessions";
import { firstLineTitle } from "../titles/thread-title";
import type { ResolveTreeProject } from "./create-tree";
import type { RequestReplays } from "./request-replays";
import type { ResolveRepo } from "./resolve-repo";

const RESUME_ROUTE = "POST /projects/:id/saved-sessions/resume";

const titleOf = ({ name, firstMessage }: SavedSession): string =>
  firstLineTitle(name ?? "") || firstLineTitle(firstMessage) || "Untitled";

export interface SavedSessions {
  list(projectId: ProjectId): Promise<SavedSessionView[]>;
  resume(args: {
    readonly projectId: ProjectId;
    readonly body: ResumeSessionRequest;
  }): Promise<CreateTreeResponse>;
}

export function createSavedSessions({
  records,
  readModel,
  replays,
  registry,
  resolveProject,
  resolveRepo,
  harness: defaultHarness,
  sessions,
  unarchive,
  now = Date.now,
}: {
  records: ThreadRecords;
  readModel: Pick<ReadModel, "treeSummary">;
  replays: RequestReplays;
  registry: HarnessRegistry;
  /** Absent: the server has no projects, so there is nothing to list. */
  resolveProject?: ResolveTreeProject | undefined;
  resolveRepo: ResolveRepo;
  harness: HarnessId;
  sessions: Pick<NodeSessions, "resumeHead" | "discardHead">;
  unarchive: (threadId: ThreadId) => Promise<void>;
  now?: () => number;
}): SavedSessions {
  async function savedIn(projectId: ProjectId) {
    const project = await resolveProject?.({ projectId });
    if (project === undefined) throw notFound(`No project ${projectId}`);
    const harnessId = project.harness ?? defaultHarness;
    const harness = registry.get(harnessId);
    if (!harness.ok) {
      const message = `The ${harnessId} harness is not registered on this server.`;
      throw new ApiRouteError({ status: 503, code: "harness_unavailable", message });
    }
    const { terminal } = harness.value.capabilities;
    if (!terminal.on) throw unsupported({ capability: "terminal", message: terminal.reason });
    const saved = await terminal.savedSessions({ cwd: project.repoPath });
    return { project, harnessId, saved };
  }

  async function answer(treeId: ThreadId, requestId: string): Promise<CreateTreeResponse> {
    const tree = await readModel.treeSummary(treeId);
    if (tree === undefined) throw new Error(`tree ${treeId} vanished after resume`);
    const response: CreateTreeResponse = { tree };
    replays.save({ route: RESUME_ROUTE, requestId, response });
    return response;
  }

  async function resume({
    projectId,
    body: { requestId, savedId },
  }: Parameters<SavedSessions["resume"]>[0]): Promise<CreateTreeResponse> {
    const replay = replays.find({
      route: RESUME_ROUTE,
      requestId,
      schema: CreateTreeResponseSchema,
    });
    if (replay !== undefined) return replay;

    const { project, harnessId, saved } = await savedIn(projectId);
    const session = saved.find((each) => each.savedId === savedId);
    if (session === undefined) throw notFound(`No saved session ${savedId}`);
    const known = records.threadOfSession(session.sessionId);
    if (known !== undefined) {
      // A closed tree keeps its archived head: Reopen brings that back.
      const isClosed = (records.getTree(known.treeId)?.closed ?? null) !== null;
      if (known.archived && !isClosed) await unarchive(known.id);
      return answer(known.treeId, requestId);
    }

    const resolved = await resolveRepo({ path: project.repoPath });
    if (resolved.kind === "invalid") {
      throw new ApiRouteError({ status: 400, code: "repo_invalid", message: resolved.message });
    }
    const { repo } = resolved;
    const id = randomUUID();
    const head = await sessions.resumeHead({ id, harness: harnessId, repo, savedId });
    if (!head.ok) {
      const { kind, message } = head.error;
      throw kind === "unknown_saved"
        ? notFound(message)
        : new ApiRouteError({ status: 500, code: "internal", message });
    }
    const { settings, ...started } = head.value;
    const title = titleOf(session);
    try {
      records.batch(() => {
        records.createTree({
          tree: { harness: harnessId, projectId: project.projectId, repo, title, createdAt: now() },
          head: {
            id,
            title,
            mode: "discuss",
            sessionId: started.sessionId,
            runSettings: settings,
            createdAt: now(),
          },
        });
        records.updateThread({ id, patch: { messageCount: session.messageCount } });
      });
    } catch (error) {
      await sessions.discardHead({ ...started, repo });
      throw error;
    }
    return answer(id, requestId);
  }

  /** One resume at a time, so two of one saved session never make two trees. */
  let last: Promise<unknown> = Promise.resolve();

  return {
    async list(projectId) {
      const { saved } = await savedIn(projectId);
      return saved.map(({ sessionId, ...session }) => {
        const threadId = records.threadOfSession(sessionId)?.id;
        return { ...session, ...(threadId === undefined ? {} : { threadId }) };
      });
    },
    resume(args) {
      const next = last.then(() => resume(args));
      last = next.catch(() => undefined);
      return next;
    },
  };
}
