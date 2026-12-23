/** The setup routes over the mock's project settings, as `core/src/features/project-setup` serves them. */
import {
  setupThreadId,
  type DetectedSetupValue,
  type ProjectSetupView,
  type SendSetupMessageRequest,
  type SetupPhase,
  type SetupProposal,
  type SetupStep,
  type SetupStepStatus,
} from "@pi-canopy/shared/project-setup/project-setup";
import type { ProjectSettingsView } from "@pi-canopy/shared/settings/project-settings";
import type { AnyHandler } from "msw";
import type { FakeReplyTool } from "./fake-reply";
import { mockContractRoute, mockError } from "./mock-route";
import type { SettingsMockState } from "./settings-mock";

export interface MockSetup {
  phase: SetupPhase;
  steps: Record<string, SetupStepStatus>;
  /** What the setup agent has proposed. */
  proposals?: readonly SetupProposal[];
}

/** What the mock's setup agent proposes on its first message, one kind of field each. */
export const MOCK_PROPOSALS: readonly SetupProposal[] = [
  {
    id: "sp-1",
    step: "checks",
    field: "lint",
    title: "Lint",
    from: "bun run lint",
    to: "just lint",
    why: "CI runs `just lint`, which also checks formatting.",
    status: "pending",
  },
  {
    id: "sp-2",
    step: "worktree",
    field: "copyFile",
    title: "File to copy",
    from: "",
    to: "packages/server/.env",
    why: "The server reads it at start, and git ignores it.",
    status: "pending",
  },
  {
    id: "sp-3",
    step: "pi:skills",
    field: "add",
    title: "Add a skill",
    from: "",
    to: "acme/agent-skills",
    why: "The web package is React, and nothing here covers its performance rules.",
    status: "pending",
  },
];

const DETECTED: DetectedSetupValue[] = [
  { field: "test", value: "just test", source: "justfile:3" },
  { field: "lint", value: "bun run lint", source: "package.json:9" },
  { field: "install", value: "bun install --frozen-lockfile", source: "bun.lock" },
  { field: "copyFile", value: "packages/web/.env.local", source: "ignored by git" },
];

/** An accepted proposal on a core step; the page carries out a harness step's own. */
function applyProposal(settings: ProjectSettingsView, one: SetupProposal): ProjectSettingsView {
  if (one.step === "checks") {
    return { ...settings, checkCommands: { ...settings.checkCommands, [one.field]: one.to } };
  }
  if (one.step !== "worktree") return settings;
  const { worktreeSetup } = settings;
  return {
    ...settings,
    worktreeSetup:
      one.field === "install"
        ? { ...worktreeSetup, install: one.to }
        : { ...worktreeSetup, copyFiles: [...new Set([...worktreeSetup.copyFiles, one.to])] },
  };
}

/** A project without a setup of its own is from before setup existed: every step is done. */
function setupView(setup: MockSetup | undefined, settings: ProjectSettingsView): ProjectSetupView {
  const statusOf = (step: string): SetupStepStatus =>
    setup === undefined ? "done" : (setup.steps[step] ?? "todo");
  const harnessDone = statusOf("harness") === "done";
  const steps: SetupStep[] = [
    { owner: "core", step: "harness", status: harnessDone ? "done" : "todo" },
    { owner: "harness", step: "pi:skills", title: "Skills", status: statusOf("pi:skills") },
    {
      owner: "harness",
      step: "pi:extensions",
      title: "Extensions",
      status: statusOf("pi:extensions"),
    },
    { owner: "core", step: "checks", status: statusOf("checks") },
    { owner: "core", step: "worktree", status: statusOf("worktree") },
  ];
  return {
    phase: setup?.phase ?? "done",
    defaultHarness: harnessDone ? settings.harness : null,
    steps,
    detected: DETECTED,
    checks: settings.checkCommands,
    worktree: settings.worktreeSetup,
    proposals: [...(setup?.proposals ?? [])],
  };
}

export function projectSetupHandlers({
  state,
  reply,
  stop,
}: {
  state: SettingsMockState;
  /** Streams the agent's reply to the thread id's subscribers. */
  reply: (
    threadId: string,
    message: SendSetupMessageRequest,
    answer: { replyText: string; tool: FakeReplyTool },
  ) => void;
  /** Ends the reply in flight on the thread id. */
  stop: (threadId: string) => void;
}): AnyHandler[] {
  const settingsOf = (id: string): ProjectSettingsView | undefined =>
    state.projects.some((project) => project.id === id && project.removedAt === undefined)
      ? state.projectSettings.get(id)
      : undefined;
  const noProject = () =>
    mockError({ status: 404, code: "not_found", message: "No such project." });
  return [
    mockContractRoute("getProjectSetup", ({ params }) => {
      const settings = settingsOf(params.id);
      return settings === undefined
        ? noProject()
        : setupView(state.projectSetups.get(params.id), settings);
    }),
    mockContractRoute("putProjectSetup", ({ body, params }) => {
      const current = settingsOf(params.id);
      if (current === undefined) return noProject();
      const before = state.projectSetups.get(params.id);
      const decisions = new Map((body.proposals ?? []).map((one) => [one.id, one.decision]));
      const accepted = (before?.proposals ?? []).filter(
        (one) => decisions.get(one.id) === "accept",
      );
      const settings = accepted.reduce(applyProposal, {
        ...current,
        harness: body.defaultHarness ?? current.harness,
        checkCommands: body.checks ?? current.checkCommands,
        worktreeSetup: body.worktree ?? current.worktreeSetup,
      });
      state.projectSettings.set(params.id, settings);
      const skipped = new Set(
        (body.steps ?? []).filter((one) => one.status === "skipped").map((one) => one.step),
      );
      const setup: MockSetup | undefined =
        before === undefined
          ? undefined
          : {
              phase: body.phase ?? before.phase,
              steps: {
                ...before.steps,
                ...Object.fromEntries((body.steps ?? []).map((one) => [one.step, one.status])),
              },
              proposals: (before.proposals ?? []).map((one) => {
                const decision =
                  decisions.get(one.id) ?? (skipped.has(one.step) ? "reject" : undefined);
                if (one.status !== "pending" || decision === undefined) return one;
                return { ...one, status: decision === "accept" ? "accepted" : "rejected" };
              }),
            };
      if (setup !== undefined) state.projectSetups.set(params.id, setup);
      return setupView(setup, settings);
    }),
    mockContractRoute("sendSetupMessage", ({ body, params }) => {
      const setup = state.projectSetups.get(params.id);
      if (settingsOf(params.id) === undefined || setup === undefined) return noProject();
      if ((setup.proposals ?? []).length === 0) {
        state.projectSetups.set(params.id, { ...setup, proposals: MOCK_PROPOSALS });
      }
      reply(setupThreadId(params.id), body, {
        tool: {
          name: "propose_setup",
          args: { step: "checks", field: "lint", to: "just lint" },
          output: "Proposed. The user sees it on the step.",
        },
        replyText:
          "I proposed three changes: the lint command CI uses, an env file to copy, and a React skill. Each one is on its step.",
      });
      return { ok: true as const };
    }),
    mockContractRoute("abortSetupAgent", ({ params }) => {
      stop(setupThreadId(params.id));
      return { ok: true as const };
    }),
  ];
}
