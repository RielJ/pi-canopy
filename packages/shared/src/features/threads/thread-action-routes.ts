import {
  AckResponseSchema,
  type ContractRoute,
  RequestOnlySchema,
  ThreadParamsSchema,
} from "../route";
import { GateViewSchema } from "./gate";
import {
  AgentResolveIntegrationResponseSchema,
  AnswerAskRequestSchema,
  DecideApprovalRequestSchema,
  DecideOutsideReadRequestSchema,
  ResolveIntegrationResponseSchema,
  SendMessageRequestSchema,
} from "./message-requests";
import {
  AddBranchRequestSchema,
  CompactRequestSchema,
  CompleteRequestSchema,
  CreatedThreadResponseSchema,
  DropRequestSchema,
  ForkGroupParamsSchema,
  ForkRequestSchema,
  PullSummaryRequestSchema,
  SideQuestRequestSchema,
  SplitRequestSchema,
} from "./thread-requests";

/** What a user does to a thread: send, fork, finish, answer, resolve. */
export const threadActionRoutes = {
  sendMessage: {
    method: "POST",
    path: "/threads/:id/messages",
    params: ThreadParamsSchema,
    body: SendMessageRequestSchema,
    response: AckResponseSchema,
  },
  fork: {
    method: "POST",
    path: "/threads/:id/fork",
    params: ThreadParamsSchema,
    body: ForkRequestSchema,
    response: CreatedThreadResponseSchema,
  },
  complete: {
    method: "POST",
    path: "/threads/:id/complete",
    params: ThreadParamsSchema,
    body: CompleteRequestSchema,
    response: AckResponseSchema,
  },
  drop: {
    method: "POST",
    path: "/threads/:id/drop",
    params: ThreadParamsSchema,
    body: DropRequestSchema,
    response: AckResponseSchema,
  },
  cancelFork: {
    method: "POST",
    path: "/forks/:groupId/cancel",
    params: ForkGroupParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  pull: {
    method: "POST",
    path: "/threads/:id/pull",
    params: ThreadParamsSchema,
    body: PullSummaryRequestSchema,
    response: AckResponseSchema,
  },
  reopen: {
    method: "POST",
    path: "/threads/:id/reopen",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  pullForkGroup: {
    method: "POST",
    path: "/forks/:groupId/pull",
    params: ForkGroupParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  /** Needs the `compact` capability. */
  compact: {
    method: "POST",
    path: "/threads/:id/compact",
    params: ThreadParamsSchema,
    body: CompactRequestSchema,
    response: AckResponseSchema,
  },
  abort: {
    method: "POST",
    path: "/threads/:id/abort",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  retry: {
    method: "POST",
    path: "/threads/:id/retry",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  decideOutsideRead: {
    method: "POST",
    path: "/threads/:id/outside-reads",
    params: ThreadParamsSchema,
    body: DecideOutsideReadRequestSchema,
    response: AckResponseSchema,
  },
  decideApproval: {
    method: "POST",
    path: "/threads/:id/approvals",
    params: ThreadParamsSchema,
    body: DecideApprovalRequestSchema,
    response: AckResponseSchema,
  },
  answerAsk: {
    method: "POST",
    path: "/threads/:id/ask-answer",
    params: ThreadParamsSchema,
    body: AnswerAskRequestSchema,
    response: AckResponseSchema,
  },
  rerunGate: {
    method: "POST",
    path: "/threads/:id/gate-rerun",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: GateViewSchema,
  },
  resolveIntegration: {
    method: "POST",
    path: "/threads/:id/resolve-integration",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: ResolveIntegrationResponseSchema,
  },
  agentResolveIntegration: {
    method: "POST",
    path: "/threads/:id/agent-resolve-integration",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AgentResolveIntegrationResponseSchema,
  },
  /** A fresh conversation below the thread, with a brief written from it. */
  sideQuest: {
    method: "POST",
    path: "/threads/:id/side-quest",
    params: ThreadParamsSchema,
    body: SideQuestRequestSchema,
    response: CreatedThreadResponseSchema,
  },
  /** P3, deferred: designed and schematized, not built yet. */
  split: {
    method: "POST",
    path: "/threads/:id/split",
    params: ThreadParamsSchema,
    body: SplitRequestSchema,
    response: AckResponseSchema,
    deferred: true,
  },
  /** A child of the thread with the user's own brief. */
  addBranch: {
    method: "POST",
    path: "/threads/:id/branches",
    params: ThreadParamsSchema,
    body: AddBranchRequestSchema,
    response: CreatedThreadResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
