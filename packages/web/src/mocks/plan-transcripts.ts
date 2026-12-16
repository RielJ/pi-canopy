// @ts-nocheck CP3a-2d: convert to contract rows
import type { PlanView } from "@pi-canopy/shared/api/views";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { launchPlan, pendingPlan, planBranch } from "./plans-mock";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
  type WireAssistantPart,
} from "./thread-fixtures";

/** The dev-mock chat that shows each plan card state and thread links (W12.2–5). */
export const PLAN_THREAD_ID = "t-theme";

const USAGE = { input: 4_200, output: 610, cacheRead: 88_000, totalTokens: 92_810 };

const LINKS = `The three branches are running. Two older chats matter here:

- [Cookie sessions](/r/root-canopy/t/t-auth) still needs your answer on the cookie name.
- [The router decision](thread:t-ro) is settled: TanStack Router.
- [The old token spike](thread:zz99) was deleted, so its link no longer opens.

See the [TanStack Router docs](https://tanstack.com/router) for the typed search params.`;

const call = (id: string): WireAssistantPart => ({
  type: "toolCall",
  id,
  name: PROPOSE_THREADS_TOOL_NAME,
  arguments: { branches: [] },
});

const result = (id: number, toolCallId: string) =>
  toolResultEntry(id, {
    toolCallId,
    toolName: PROPOSE_THREADS_TOOL_NAME,
    text: "Plan proposed. The user reviews it before any thread starts.",
  });

const reply = (id: number, content: readonly WireAssistantPart[]) =>
  assistantEntry(id, assistantMessage({ content, usage: USAGE }));

/**
 * A pending plan in an Improve chat (`/improve/t/<threadId>`, no root in the route) (F48). Its
 * second branch forks from a thread of another root with no stored title (a plan from before the
 * server stored it), so its parent reads by title from the thread list. Its third forks from a
 * thread of another project, which no list here holds, so it reads by the title stored in the plan.
 */
export function improvePlanTranscript(threadId: string): {
  threadViews: Record<string, unknown>;
  threadPlans: Record<string, PlanView[]>;
} {
  const plan = pendingPlan({
    id: "plan-improve-1",
    threadId,
    toolCallId: "call-improve-plan-1",
    branches: [
      planBranch({
        key: "handler",
        title: "Shortcut handler",
        brief: "Bind `n` to the next row in `features/next/next-list.tsx`.",
        tags: ["web"],
      }),
      planBranch({
        key: "hint",
        title: "Shortcut hint in the chat list",
        brief:
          "Decide where the `n` hint sits in the chat list header, and how it reads on a phone.",
        mode: "discuss",
        parent: { kind: "thread", threadId: "t-build-list" },
        dependsOn: [{ kind: "branch", key: "handler" }],
      }),
      planBranch({
        key: "docs",
        title: "Document the shortcut",
        brief: "Add `n` to the keyboard shortcuts page of the docs site.",
        parent: { kind: "thread", threadId: "t-other-project-docs", title: "Docs site refresh" },
      }),
    ],
  });
  return {
    threadViews: {
      [threadId]: threadView({
        entries: [
          userEntry(1, "Keyboard shortcut for Next"),
          reply(2, [{ type: "text", text: "Three branches." }, call(plan.toolCallId)]),
          result(3, plan.toolCallId),
        ],
      }),
    },
    threadPlans: { [threadId]: [plan] },
  };
}

/**
 * `PLAN_THREAD_ID`'s transcript and plans for the dev mock: a discarded plan, a launched plan, a
 * pending plan, then a reply with a route link, a short-id link, a deleted target and a web link.
 */
export function planTranscripts(): {
  threadViews: Record<string, unknown>;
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
          userEntry(1, "Split the dark theme into threads."),
          reply(2, [{ type: "text", text: "Here is a first split." }, call("call-plan-1")]),
          result(3, "call-plan-1"),
          userEntry(4, "Too broad. Tokens first, then the contrast audit."),
          reply(5, [call("call-plan-2")]),
          result(6, "call-plan-2"),
          userEntry(7, "Now the follow-ups."),
          reply(8, [call("call-plan-3")]),
          result(9, "call-plan-3"),
          userEntry(10, "Which older chats should I look at?"),
          reply(11, [{ type: "text", text: LINKS }]),
        ],
      }),
    },
    threadPlans: { [PLAN_THREAD_ID]: [discarded, launched, pending] },
  };
}
