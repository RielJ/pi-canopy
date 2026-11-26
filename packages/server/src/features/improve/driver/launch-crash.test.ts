/**
 * AC-I2 replay safety: kill the server after the driver's `launch_plan` launched its plan and
 * before the call returned, reopen; Durable reruns the interrupted call (the tool is
 * `replay: "safe"`), whose `launch` repeats the same requestId and creates nothing new.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  LAUNCH_PLAN_TOOL_NAME,
  LaunchPlanResultSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import { PlanLaunchSchema } from "@pi-canopy/shared/threads/plan";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { answer, createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import {
  bootDriverServer,
  conversationOf,
  type DriverServer,
  featureNodes,
} from "./testing/driver-server";

const ctx = BACKGROUND_CONTEXT;
const CHILD = fileURLToPath(new URL("./testing/launch-crash-child.ts", import.meta.url));
const SERVER_DIR = fileURLToPath(new URL("../../../../", import.meta.url));

let dir: string;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-launch-crash-");
});

afterAll(async () => {
  await removeDir(dir);
});

/** Run the child until it kills itself; returns the driver and the launch it saw committed. */
async function crashMidLaunch() {
  const child = spawn(process.execPath, ["--import", "tsx", CHILD, dir], {
    cwd: SERVER_DIR,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<NodeJS.Signals | number | null>((resolve) => {
    child.on("exit", (code, signal) => resolve(signal ?? code));
  });
  const timeout = setTimeout(() => child.kill("SIGKILL"), 30_000);
  const how = await exited;
  clearTimeout(timeout);
  const driverId = /^DRIVER (\S+)$/m.exec(stdout)?.[1];
  const launched = /^LAUNCHED (\S+) (.+)$/m.exec(stdout);
  if (how !== "SIGKILL" || driverId === undefined || launched === null) {
    throw new Error(`child ended with ${how} before the crash point: ${stdout}\n${stderr}`);
  }
  return {
    driverId,
    planId: launched[1]!,
    launch: PlanLaunchSchema.parse(JSON.parse(launched[2]!)),
  };
}

describe("launch_plan crash rerun (AC-I2)", () => {
  it("creates nothing new after a crash mid-call", async () => {
    const { driverId, planId, launch } = await crashMidLaunch();

    // The rerun's answer, and one for the launched discuss branch if its run resumes.
    const provider = createScriptedProvider();
    provider.enqueue(answer("launched"), answer("branch"));
    const booted: DriverServer = await bootDriverServer({ dir, provider: provider.provider });
    try {
      const projection = booted.threads.projection();
      await projection.ready();
      const conversation = await conversationOf(booted, driverId);
      await vi.waitFor(
        async () => {
          await conversation.waitForIdle(ctx);
          expect(booted.launches).toHaveLength(1);
        },
        { timeout: 20_000 },
      );
      await conversation.waitForIdle(ctx);

      // The rerun repeated the launch's requestId and got the same threads.
      expect(booted.launches).toHaveLength(1);
      expect(booted.launches[0]).toMatchObject({ planId, requestId: launch.requestId });
      const plans = booted.threads.plans();
      await plans.ready();
      expect(plans.get(planId)).toMatchObject({ state: "launched", launched: launch });
      const children = featureNodes(booted, driverId);
      expect(children.map((t) => t.id).sort()).toEqual(Object.values(launch.threadIds).sort());

      const list = (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
      const results = list.flatMap((entry) => {
        const message = entry.model?.[0];
        return message?.role === "toolResult" && message.toolName === LAUNCH_PLAN_TOOL_NAME
          ? [message]
          : [];
      });
      expect(results).toHaveLength(1);
      expect(results[0]?.isError).toBe(false);
      expect(LaunchPlanResultSchema.parse(results[0]?.details).threadIds).toEqual(launch.threadIds);
    } finally {
      await booted.server.close();
    }
  }, 60_000);
});
