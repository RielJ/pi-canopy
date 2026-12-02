/**
 * A real server for the driver tool tests (LF.10): threads, projects, runs, Improve, plans, the
 * driver routes, and the driver extension with its tools, on `<dir>` with a scripted provider.
 * `launch_plan` calls the plans feature's service, as `run-server.ts` wires it, so a driver's
 * plan launches into its feature root and counts a wave.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Provider } from "@earendil-works/pi-ai";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { LAUNCH_PLAN_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import type { HandoffDoc } from "@pi-canopy/shared/threads/handoff";
import { pino } from "pino";
import { z } from "zod";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { createPlansFeature } from "@/features/plans/feature";
import type { PlanResult } from "@/features/plans/plan-service";
import type { ProjectsFeature } from "@/features/projects/feature";
import type { IsDriverAwake } from "@/features/projects/live-work";
import {
  createScopedThreads,
  createTestProject,
} from "@/features/projects/testing/create-test-project";
import { createRunsFeature } from "@/features/runs/feature";
import { callApi } from "@/features/runs/testing/runs-server";
import type { ThreadsFeature } from "@/features/threads/feature";
import { callTools, toolCall } from "@/lib/durable/testing/scripted-provider";
import { createImproveFeature } from "../../feature";
import type { DriverCatalog } from "../catalog";
import { createDriverExtension } from "../driver";
import type { LaunchPlan } from "../driver-tools";
import { createDriverFeature } from "../driver-feature";

const ctx = BACKGROUND_CONTEXT;
export const StartResponseSchema = CreatedThreadResponseSchema.extend({ rootId: z.string() });

export type LaunchInput = Parameters<LaunchPlan>[0];

export type DriverServer = {
  server: CanopyServer;
  threads: ThreadsFeature;
  projects: ProjectsFeature;
  token: string;
  /** Every `launch` the driver's `launch_plan` made, in order. */
  launches: LaunchInput[];
};

export async function bootDriverServer({
  dir,
  provider,
  afterLaunch,
  isDriverAwake,
  catalog = async () => ({ skills: [], extensions: [] }),
}: {
  dir: string;
  provider: Provider;
  /** Called after each `launch` the driver's tool made, before the tool returns. */
  afterLaunch?: (input: LaunchInput, result: PlanResult) => void;
  /** The driver delete check's awake source (FR-I13). Default: no driver awake. */
  isDriverAwake?: () => IsDriverAwake;
  /** The driver's catalog of a project, read per run. Default: no skills, no extensions. */
  catalog?: (projectId: string) => Promise<DriverCatalog>;
}): Promise<DriverServer> {
  await mkdir(join(dir, "data"), { recursive: true });
  await writeJson(join(dir, "config", "config.json"), {});
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.id,
    defaultModel: "faux-1",
  });
  const { threads, projects } = createScopedThreads();
  const launches: LaunchInput[] = [];
  // A run participant, as in `composeFeatures`: the runs feature ends its snapshot on every run end.
  const driver = createDriverExtension({
    projection: () => threads.projection(),
    catalog,
    tools: {
      plans: () => threads.plans(),
      launch: async (input) => {
        launches.push(input);
        const result = await plans.launch(input);
        afterLaunch?.(input, result);
        return result;
      },
    },
    split: { start: () => improve.starter() },
  });
  const runs = createRunsFeature({
    threads,
    cavemanMode: "off",
    checkLoadAverage: () => 0,
    projectContextAgentDir: false,
    participants: { skills: undefined, features: [driver] },
  });
  const plans = createPlansFeature({ threads, projects });
  const improve = createImproveFeature({ threads, runs, projects });
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 7420 }),
    features: [
      modelsFeature,
      // Before `threads`: its delete middleware runs before the threads feature's delete route.
      createDriverFeature({ threads, isDriverAwake }),
      threads,
      projects,
      runs,
      improve,
      plans,
    ],
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider],
  });
  const { token } = await pair(server);
  return { server, threads, projects, token, launches };
}

/** Register a project at `<dir>/repo-<requestId>` and start a driver on it. */
export async function startDriver(
  booted: DriverServer,
  dir: string,
  requestId = "s-1",
  text = "Add dark mode",
) {
  const { project } = await createTestProject({
    projects: booted.projects.service(),
    path: join(dir, `repo-${requestId}`),
  });
  const res = await callApi(booted, "POST", `/projects/${project.id}/improve`, {
    requestId,
    text,
  });
  if (res.status !== 201) throw new Error(`${res.status}: ${JSON.stringify(res.json)}`);
  return { ...StartResponseSchema.parse(res.json), projectId: project.id };
}

export async function conversationOf(booted: DriverServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation for ${threadId}`);
  return conversation;
}

/** The nodes `driverId`'s launches created: the non-HEAD threads of its feature root. */
export function featureNodes(booted: DriverServer, driverId: string) {
  const projection = booted.threads.projection();
  const rootId = projection.thread(driverId)?.doc.featureRootId;
  if (rootId === undefined) return [];
  return projection.threads().filter((t) => t.doc.rootId === rootId && t.doc.kind !== "head");
}

/** A handoff doc the driver tests launch with (thread-structure FR-H1). */
export const HANDOFF = {
  title: "Dark mode",
  goal: "A dark theme for every page.",
  acceptanceBar: "Contrast passes AA in both themes.",
  constraints: "No new dependencies.",
  decisions: [{ decision: "Use CSS variables.", reason: "The theme switches without a reload." }],
  escalation: "The HEAD picks colours; scope changes go to the user.",
} satisfies HandoffDoc;

/** The first plan's `launch_plan` call, with the handoff doc. */
export function launchCall(booted: DriverServer) {
  const planId = booted.threads.plans().all()[0]?.id;
  if (planId === undefined) throw new Error("no plan");
  return callTools(toolCall(LAUNCH_PLAN_TOOL_NAME, { planId, brief: HANDOFF }));
}

export const PROPOSAL = {
  threads: [{ title: "API", brief: "Build the API", mode: "discuss" }],
};
