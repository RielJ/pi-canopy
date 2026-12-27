import { ServerToHost } from "@pi-canopy/host/protocol/messages";
import { expect, it } from "vitest";
import { z } from "zod";
import { nodePolicy } from "../node-policy";

const policy = nodePolicy({
  guard: { folder: "/repo", writes: true },
  cwd: "/repo",
  agentDir: "/home/me/.pi/agent",
  homeDir: "/home/me",
  protectedPaths: [],
  runtimeDir: "/data/pi-runtime",
});

it("lifts the turn limit of a host that fills in 30", () => {
  const oldHost = z.object({ maxTurns: z.int().positive().default(30) });
  expect(oldHost.parse(policy).maxTurns).toBeGreaterThan(1_000_000);
});

it("is a policy the host accepts", () => {
  const params = { sessionKey: "pt_1", policy };
  expect(ServerToHost["session.setPolicy"].params.safeParse(params).success).toBe(true);
});
