// @ts-nocheck CP3a-2d: convert to contract rows
import {
  memberThreadId,
  type BackgroundMemberView,
  type BackgroundRunView,
} from "@pi-canopy/shared/background-runs/background-run";
import { memberFileKey, type BackgroundRunsMockOptions } from "./background-runs-mock";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "./thread-fixtures";

const THREAD = "root-docs";
const RUN_ID = "plan-m1abc";

const PLANNERS: readonly {
  key: string;
  model: string;
  status: BackgroundMemberView["status"];
  line: string;
}[] = [
  { key: "A", model: "anthropic/claude-opus-5-5", status: "done", line: "Plan ready: 6 slices." },
  {
    key: "B",
    model: "openai/gpt-5.6-sol",
    status: "running",
    line: "Reading host/src/features/sessions/session-registry.ts",
  },
  { key: "C", model: "zai/glm-5.2", status: "error", line: "" },
  {
    key: "D",
    model: "anthropic/claude-opus-5",
    status: "running",
    line: "Comparing the bg-runs store with the session scope",
  },
];

/**
 * Dev mock (`?bg-runs` on any page): `root-docs` started a `plan_multi` run with one planner done,
 * two running and one failed, to judge the run card, the status line and the peek overlay.
 */
export function backgroundRunsScenario(now: number): BackgroundRunsMockOptions & {
  threadViews: Record<string, unknown>;
} {
  const members = PLANNERS.map((planner, index): BackgroundMemberView => ({
    key: planner.key,
    label: `Plan ${planner.key}`,
    model: planner.model,
    thinking: "high",
    tools: "read, fffind, ffgrep, web_search",
    status: planner.status,
    ...(planner.status === "error" ? { failure: "The model returned 529 Overloaded twice." } : {}),
    followups: planner.key === "A" ? 1 : 0,
    tokens: 18_400 + index * 9_100,
    cost: 0.21 + index * 0.13,
    startedAt: now - 140_000,
    updatedAt: planner.status === "running" ? now - 2_000 : now - 40_000 - index * 5_000,
    ...(planner.line === "" ? {} : { lastLine: planner.line }),
    hasOutput: planner.status === "done",
    hasPrompt: true,
  }));
  const run: BackgroundRunView = {
    runId: RUN_ID,
    kind: "plan",
    task: "Rewrite canopy hosts on the pi SDK so a session with live children is never marked done",
    createdAt: now - 140_000,
    members,
  };
  const memberFiles = Object.fromEntries(
    members.flatMap((member) => [
      [
        memberFileKey(RUN_ID, member.key, "prompt"),
        `You are planner ${member.key}. Plan the task below in thin vertical slices.\n\nTask: ${run.task}`,
      ],
      ...(member.hasOutput
        ? [
            [
              memberFileKey(RUN_ID, member.key, "output"),
              "## Plan A\n\n1. **Child tracker in the host.** Count live `subagent` and `plan_multi` children per session.\n2. **Run store on the server.** Read `run.json` under the session's bg-runs folder.\n3. **Close asks first.** A tree with live runs asks before it closes.\n\n```ts\nexport function isDone(session: Session): boolean {\n  return session.idle && session.children.size === 0;\n}\n```",
            ],
          ]
        : []),
    ]),
  );
  const memberViews = Object.fromEntries(
    members.map((member) => [
      memberThreadId({ owner: THREAD, runId: RUN_ID, key: member.key }),
      threadView({
        entries: [
          userEntry(
            1,
            `You are planner ${member.key}. Plan the task below in thin vertical slices.`,
          ),
          assistantEntry(
            2,
            assistantMessage({
              model: member.model.split("/")[1] ?? member.model,
              content: [
                { type: "text", text: "I'll read the session registry first." },
                {
                  type: "toolCall",
                  id: `r-${member.key}`,
                  name: "read",
                  arguments: { path: "packages/host/src/features/sessions/session-registry.ts" },
                },
              ],
              stopReason: "toolUse",
            }),
          ),
          toolResultEntry(3, {
            toolCallId: `r-${member.key}`,
            toolName: "read",
            text: "export class SessionRegistry { … }",
          }),
        ],
      }),
    ]),
  );
  return {
    backgroundRuns: { [THREAD]: [run] },
    memberFiles,
    threadViews: {
      ...memberViews,
      [THREAD]: threadView({
        entries: [
          userEntry(1, "Get a second opinion on the host rewrite before we split it."),
          assistantEntry(
            2,
            assistantMessage({
              content: [
                { type: "text", text: "I'll ask four planners in the background." },
                {
                  type: "toolCall",
                  id: "plan-call",
                  name: "plan_multi",
                  arguments: { task: run.task },
                },
              ],
              stopReason: "toolUse",
            }),
          ),
          toolResultEntry(3, {
            toolCallId: "plan-call",
            toolName: "plan_multi",
            text: `Started ${RUN_ID} in the background. The plans arrive as one follow-up message.`,
            details: { run: RUN_ID },
          }),
          assistantEntry(
            4,
            assistantMessage({
              content: [
                {
                  type: "text",
                  text: "The planners are running. I'll compare their plans when they arrive.",
                },
              ],
            }),
          ),
        ],
      }),
    },
  };
}
