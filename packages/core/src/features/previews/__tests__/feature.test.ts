/** The five routes on a real server, with real commands and a fake `tailscale`. */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PreviewView, ThreadPreviewsResponse } from "@pi-canopy/shared/previews/preview";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import type { ServerFeature } from "@/app/feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadRecords, type ThreadRecords } from "@/features/trees/records/thread-records";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createPreviewsFeature } from "../feature";
import { groupAlive } from "../preview-process";

/** Not the default range, which a running server uses, and below the ephemeral ports. */
const PORTS = { from: 27_431, to: 27_432 };
const THREAD = "t-head";

/** Prints its pid in green, starts a child in its group, and serves the README it runs beside. */
const APP = `
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
require("node:child_process").spawn("sleep", ["60"], { stdio: "ignore" });
createServer((req, res) => res.end(readFileSync("README.md"))).listen(process.env.PORT, "127.0.0.1");
console.log("\\u001b[32mgroup " + process.ppid + "\\u001b[0m");
`;

let dir: string;
let repo: TempRepo;
let server: CanopyServer;
let cookie: string;
let records: ThreadRecords;
/** Ports the fake `tailscale` serves, and every command it was given. */
let served: Set<string>;
let calls: string[];

async function boot(): Promise<void> {
  const trees: ServerFeature = {
    name: "trees",
    routes: ({ store }) => {
      records = createThreadRecords({ store });
    },
  };
  server = await bootTestServer({
    dir,
    publicUrl: "https://box.tail.ts.net",
    trustedOrigins: [TEST_ORIGIN],
    features: [
      trees,
      createPreviewsFeature({
        records: () => records,
        commands: () => [
          // `; true` keeps the shell as the group's leader.
          { name: "dev", command: "node app.cjs {port}; true" },
          { name: "broken", command: "echo nope; exit 3" },
        ],
        ports: PORTS,
        times: { graceMs: 500 },
        tailscale: async (args) => {
          calls.push(args.join(" "));
          const port = /^--https=(\d+)$/.exec(args.find((arg) => arg.startsWith("--https")) ?? "");
          if (args[1] === "status") {
            return JSON.stringify({ TCP: Object.fromEntries([...served].map((on) => [on, {}])) });
          }
          if (args.at(-1) === "off") served.delete(port?.[1] ?? "");
          else served.add(port?.[1] ?? "");
          return "";
        },
      }),
    ],
  });
  ({ cookie } = await pair(server));
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-previews-");
  served = new Set();
  calls = [];
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "one\n");
  await repo.write("app.cjs", APP);
  const baseSha = repo.commit("first");
  await boot();
  records.createTree({
    tree: {
      harness: "pi",
      projectId: "p-1",
      repo: { path: repo.path, baseBranch: "main", baseSha },
      title: "Tree",
    },
    head: { id: THREAD, title: "Tree", mode: "discuss" },
  });
});
afterEach(async () => {
  await server.close();
  await removeDir(dir);
});

async function call<T>(path: string, body?: object): Promise<{ status: number; json: T }> {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    headers: { cookie, origin: TEST_ORIGIN, "content-type": "application/json" },
    ...(body === undefined
      ? {}
      : { method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID(), ...body }) }),
  });
  return { status: res.status, json: (await res.json()) as T };
}

const start = (name: string) => call<PreviewView>(`/threads/${THREAD}/previews`, { name });

/** The thread's newest preview once it is in `state`. */
async function reaches(state: PreviewView["state"]): Promise<PreviewView> {
  return vi.waitFor(
    async () => {
      const { json } = await call<ThreadPreviewsResponse>(`/threads/${THREAD}/previews`);
      const view = json.previews[0];
      expect(view).toMatchObject({ state });
      if (view === undefined) throw new Error("no preview");
      return view;
    },
    { timeout: 10_000, interval: 50 },
  );
}

/** The process group of a ready preview, from the pid the app printed. */
async function groupOf(view: PreviewView): Promise<number> {
  const { json } = await call<{ lines: string[] }>(`/previews/${view.id}/log`);
  const line = json.lines.find((each) => each.startsWith("group "));
  if (line === undefined) throw new Error(json.lines.join("\n"));
  return Number(line.slice("group ".length));
}

it("runs a thread's app behind the session, and Stop leaves nothing of it", async () => {
  const [first, second] = await Promise.all([start("dev"), start("Dev")]);
  expect(first.status).toBe(200);
  expect(second.json.id).toBe(first.json.id);

  const view = await reaches("ready");
  expect(view).toMatchObject({
    source: { kind: "commit", behind: 0 },
  });
  const { port } = new URL(view.localUrl);
  expect(view.url).toBe(`https://box.tail.ts.net:${port}/`);
  expect([...served]).toEqual([port]);
  expect((await fetch(view.localUrl)).status).toBe(401);
  const page = await fetch(view.localUrl, { headers: { cookie } });
  expect([page.status, await page.text()]).toEqual([200, "one\n"]);

  // The log has no ANSI codes: `groupOf` matches the start of a line printed in green.
  const group = await groupOf(view);
  expect(groupAlive(group)).toBe(true);
  expect((await call(`/previews/${view.id}/stop`, {})).json).toMatchObject({ state: "stopped" });
  expect(groupAlive(group)).toBe(false);
  expect(served.size).toBe(0);
  expect((await call(`/previews/${view.id}/refresh`, {})).status).toBe(409);
  await expect(fetch(view.localUrl)).rejects.toBeInstanceOf(Error);
}, 20_000);

it("moves to the newest commit on Refresh, on the same port and without the old process", async () => {
  await start("dev");
  const before = await reaches("ready");
  const group = await groupOf(before);
  await repo.write("README.md", "two\n");
  repo.commit("second");
  expect((await reaches("ready")).source).toMatchObject({ behind: 1 });

  const refreshed = await call<PreviewView>(`/previews/${before.id}/refresh`, {});
  expect(refreshed.json).toMatchObject({ id: before.id, state: "preparing" });
  const after = await reaches("ready");
  expect(after).toMatchObject({ url: before.url, source: { behind: 0 } });
  expect(groupAlive(group)).toBe(false);
  const page = await fetch(after.localUrl, { headers: { cookie } });
  expect(await page.text()).toBe("two\n");
}, 20_000);

it("closes with every group gone and its port off", async () => {
  await start("dev");
  const group = await groupOf(await reaches("ready"));
  await server.close();
  expect(groupAlive(group)).toBe(false);
  expect(served.size).toBe(0);
  expect(JSON.parse(await readFile(join(dir, "data", "previews.json"), "utf8"))).toEqual({
    previews: [],
  });
}, 20_000);

it("reports a command that failed, and removes a deleted thread's checkout", async () => {
  await start("broken");
  const view = await reaches("failed");
  expect(view).toMatchObject({ error: "Exited with code 3", exit: { code: 3, signal: null } });
  const { json } = await call<{ lines: string[] }>(`/previews/${view.id}/log`);
  expect(json.lines).toContain("nope");

  const scratch = join(dir, "data", "scratch", THREAD, `preview-${THREAD}`);
  expect(existsSync(scratch)).toBe(true);
  records.deleteThreads({ treeId: THREAD, ids: [THREAD] });
  await vi.waitFor(() => expect(existsSync(scratch)).toBe(false), { timeout: 5000 });
  expect((await call(`/threads/${THREAD}/previews`)).status).toBe(404);
}, 20_000);

it("turns off the port of a killed server at the next boot", async () => {
  await server.close();
  const port = PORTS.to;
  served = new Set([String(port), "9000"]);
  calls = [];
  await writeFile(
    join(dir, "data", "previews.json"),
    JSON.stringify({ previews: [{ port, published: true, group: null }] }),
  );
  await boot();
  await vi.waitFor(() => expect([...served]).toEqual(["9000"]));
  expect(calls).toEqual(["serve status --json", `serve --https=${port} off`]);
});
