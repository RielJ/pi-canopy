/** The real composition as a process: a tree on a real pi host with a scripted model (F68). */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServerProcess, eventually, type ServerProcess } from "./server-process";
import { PLAIN_REPLY } from "./server-process-extension";

/** The test starts a server and a pi host as processes. */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let server: ServerProcess;
beforeEach(async () => {
  server = await createServerProcess();
  await server.start();
});
afterEach(() => server.dispose());

it("starts a tree, gets a reply, and SIGTERM stops the server cleanly but not its pi host", async () => {
  const { headId } = await server.startTree("Say hello");
  await eventually(async () => expect(await server.rowsText(headId)).toContain(PLAIN_REPLY));
  const hosts = server.hostPids();
  expect(hosts).not.toEqual([]);

  expect(await server.stop("SIGTERM")).toBe(0);
  expect(server.hostPids()).toEqual(hosts);
});
