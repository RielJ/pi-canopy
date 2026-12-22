/** What a restart (SIGUSR2, as `just release` and an update send) does to an agent's tool call. */
import { ListTasksResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServerProcess, eventually, type ServerProcess } from "./server-process";
import {
  COMMAND_OUTPUT,
  COMMAND_PROMPT,
  COMMAND_REPLY,
  FILED_TITLE,
} from "./server-process-extension";

/** Each test starts two servers and a pi host as processes. */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const RESTART_EXIT_CODE = 75;

let server: ServerProcess;
beforeEach(async () => {
  server = await createServerProcess();
  await server.start();
});
afterEach(() => server.dispose());

const filedTitles = async (projectId: string): Promise<string[]> =>
  ListTasksResponseSchema.parse(await server.call("GET", `/projects/${projectId}/tasks`)).tasks.map(
    (task) => task.title,
  );

describe("a restart while an agent's command runs (F120)", () => {
  it("leaves the command running, and its result reaches the new server", async () => {
    const { headId, projectId } = await server.startTree(COMMAND_PROMPT);
    await eventually(() => expect(server.signalLines("runs")).toHaveLength(1));
    const hosts = server.hostPids();
    expect(hosts).not.toEqual([]);

    expect(await server.stop("SIGUSR2")).toBe(RESTART_EXIT_CODE);
    expect(server.hostPids()).toEqual(hosts);
    await server.start();
    server.finishCommand();

    await eventually(async () => expect(await server.rowsText(headId)).toContain(COMMAND_REPLY));
    expect(await server.rowsText(headId)).toContain(COMMAND_OUTPUT);
    expect(server.signalLines("runs")).toHaveLength(1);
    expect(await filedTitles(projectId)).toEqual([FILED_TITLE]);
  });

  it("runs a canopy tool the agent calls while no server is up, once", async () => {
    const { headId, projectId } = await server.startTree(COMMAND_PROMPT);
    await eventually(() => expect(server.signalLines("runs")).toHaveLength(1));

    expect(await server.stop("SIGUSR2")).toBe(RESTART_EXIT_CODE);
    server.finishCommand();
    // The command ended and the model has asked for `file_task`.
    await eventually(() => expect(server.signalLines("requests")).toEqual(["0", "1"]));
    await server.start();

    await eventually(async () => expect(await server.rowsText(headId)).toContain(COMMAND_REPLY));
    expect(await filedTitles(projectId)).toEqual([FILED_TITLE]);
  });
});
