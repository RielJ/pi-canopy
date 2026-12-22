/** A host's dialog and the session's owner, over a real protocol connection. */
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectProtocol } from "@pi-canopy/host/protocol/connection";
import { HostToServer, ServerToHost } from "@pi-canopy/host/protocol/messages";
import { afterEach, expect, it, vi } from "vitest";
import { type SessionHandler, SessionRouter } from "../session-router";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A router bound to one end; the test speaks as the host on the other. */
async function connect() {
  const dir = await mkdtemp(join(tmpdir(), "canopy-router-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "s");
  const server = createServer();
  cleanups.push(() => void server.close());
  const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const host = connectProtocol(createConnection(path), {
    outgoing: HostToServer,
    incoming: ServerToHost,
  });
  const connection = connectProtocol(await accepted, {
    outgoing: ServerToHost,
    incoming: HostToServer,
  });
  cleanups.push(
    () => host.dispose(),
    () => connection.dispose(),
  );
  const router = new SessionRouter({ log: { warn: () => {} } });
  router.bind(connection);
  return { host, router };
}

const handler = (dialog: SessionHandler["dialog"]): SessionHandler => ({
  event: () => {},
  status: () => {},
  lost: () => {},
  ...(dialog === undefined ? {} : { dialog }),
});

const ask = { sessionKey: "tab", dialogId: "d1", kind: "input", title: "Name" } as const;

it("keeps a dialog that comes before its session has an owner (F149)", async () => {
  const { host, router } = await connect();
  const settled = vi.fn<() => void>();
  const answer = host.request("dialog.request", ask);
  void answer.then(settled);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(settled).not.toHaveBeenCalled();

  router.register(
    "tab",
    handler(async ({ title }) => ({ answer: `${title}: Ada` })),
  );
  expect(await answer).toEqual({ answer: "Name: Ada" });
});

it("refuses a dialog when the session's owner takes none", async () => {
  const { host, router } = await connect();
  router.register("tab", handler(undefined));
  expect(await host.request("dialog.request", ask)).toEqual({ answer: null });
});
