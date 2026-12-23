import type { PlanView } from "@pi-canopy/shared/plans/plan-view";
import type { AssistantPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/canopy-tools/threads-tools";
import { launchPlan, pendingPlan, planBranch } from "./plans-mock";
import { assistantRow, finishedCall, textPart, toolCall, userRow } from "./row-builder";
import { threadView, type ThreadView } from "./thread-fixtures";

/** The dev-mock chat that shows each plan card state and thread links (W12.2–5). */
export const PLAN_THREAD_ID = "t-theme";

const USAGE = {
  model: "claude-opus-5-5",
  input: 4_200,
  output: 610,
  cacheRead: 88_000,
  cacheWrite: 0,
};

const LINKS = `The three branches are running. Two older chats matter here:

- [Cookie sessions](/r/root-canopy/t/t-auth) still needs your answer on the cookie name.
- [The router decision](thread:t-ro) is settled: TanStack Router.
- [The old token spike](thread:zz99) was deleted, so its link no longer opens.

See the [TanStack Router docs](https://tanstack.com/router) for the typed search params.`;

/** A `propose_threads` call with its result joined in. */
const call = (id: string): AssistantPart =>
  finishedCall(toolCall({ id, name: PROPOSE_THREADS_TOOL_NAME, args: { branches: [] } }), {
    text: "Plan proposed. The user reviews it before any thread starts.",
  });

const reply = (seq: number, parts: readonly AssistantPart[]) =>
  assistantRow({ seq, parts, turnEnd: true, usage: USAGE });

/**
 * `PLAN_THREAD_ID`'s transcript and plans for the dev mock: a discarded plan, a launched plan, a
 * pending plan, then a reply with a route link, a short-id link, a deleted target and a web link.
 */
export function planTranscripts(): {
  threadViews: Record<string, ThreadView>;
  threadPlans: Record<string, PlanView[]>;
} {
  const authDependency = {
    kind: "thread",
    threadId: "t-auth",
    shortId: "t-au",
    title: "Cookie sessions with better-auth one-time tokens",
  } as const;
  const discarded: PlanView = {
    ...pendingPlan({ id: "plan-dark-1", threadId: PLAN_THREAD_ID, toolCallId: "call-plan-1" }),
    state: "discarded",
  };
  const launched = launchPlan(
    pendingPlan({
      id: "plan-dark-2",
      threadId: PLAN_THREAD_ID,
      toolCallId: "call-plan-2",
      branches: [
        planBranch({
          key: "tokens",
          title: "Dark colour tokens",
          brief: "Add the dark values for every colour token in `styles.css`.",
          tags: ["ui"],
        }),
        planBranch({
          key: "contrast",
          title: "Contrast audit for muted text",
          brief: "Check muted text against WCAG AA on every dark surface and list the failures.",
          mode: "discuss",
          dependsOn: [{ kind: "branch", key: "tokens" }],
        }),
      ],
    }),
  );
  const pending = pendingPlan({
    id: "plan-dark-3",
    threadId: PLAN_THREAD_ID,
    toolCallId: "call-plan-3",
    branches: [
      planBranch({
        key: "toggle",
        title: "Theme toggle in settings",
        brief: "Add a light, dark and system toggle to `features/settings/settings-page.tsx`.",
        tags: ["web", "ui"],
        skills: ["tdd", "design"],
        runFirst: ["tdd"],
        extensions: ["web-search"],
      }),
      planBranch({
        key: "graph",
        title: "Graph edge colours in dark mode",
        brief: "Pick edge and handle colours that stay readable on the dark canvas.",
        mode: "discuss",
        parent: { kind: "branch", key: "toggle" },
        dependsOn: [{ kind: "branch", key: "toggle" }, authDependency],
        skills: ["react-flow"],
      }),
    ],
  });
  return {
    threadViews: {
      [PLAN_THREAD_ID]: threadView({
        entries: [
          userRow({ seq: 1, text: "Split the dark theme into threads." }),
          reply(2, [textPart("Here is a first split."), call("call-plan-1")]),
          userRow({ seq: 4, text: "Too broad. Tokens first, then the contrast audit." }),
          reply(5, [call("call-plan-2")]),
          userRow({ seq: 7, text: "Now the follow-ups." }),
          reply(8, [call("call-plan-3")]),
          userRow({ seq: 10, text: "Which older chats should I look at?" }),
          reply(11, [textPart(LINKS)]),
        ],
      }),
    },
    threadPlans: { [PLAN_THREAD_ID]: [discarded, launched, pending] },
  };
}
