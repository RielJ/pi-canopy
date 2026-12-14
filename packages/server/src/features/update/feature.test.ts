/**
 * `GET`/`POST /server/update` on a real server with a temp repo, a temp data dir and a stub
 * `scripts/release.sh`. The real `release.sh` never runs.
 */
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/api/endpoints";
import { type UpdateStatus, UpdateStatusSchema } from "@pi-canopy/shared/update/update";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { createUpdateFeature } from "./feature";
import { updateFiles, writeUpdateRecord } from "./update-file";
import { createUpdateService, REPO_ENV, updateAvailability } from "./update-service";

let dir: string;
let repo: TempRepo;
let first: string;
let server: CanopyServer | undefined;

/**
 * The stub's exit code comes from `<repo>/exit-code` once it exists, so a test controls when. It
 * also exits once its repo is gone: `afterEach` can remove the temp dir between two polls, and a
 * stub that missed `exit-code` would otherwise spin forever after the run.
 */
const STUB = `#!/usr/bin/env bash
echo "release: building $1"
echo "data=$PI_CANOPY_DATA_DIR" >"$PI_CANOPY_DATA_DIR/stub-env"
echo "secret=\${CANOPY_TEST_SECRET:-none}" >>"$PI_CANOPY_DATA_DIR/stub-env"
while [ ! -f exit-code ]; do
  [ -d "$PWD" ] || exit 1
  sleep 0.05
done
code="$(cat exit-code)"
if [ "$code" != 0 ]; then echo "release: typecheck failed" >&2; fi
exit "$code"
`;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-update-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "one\n");
  first = repo.commit("first");
  await repo.write("README.md", "two\n");
  repo.commit("second");
  await repo.write("README.md", "three\n");
  repo.commit("Add the update row\n\nBody text.");
  await mkdir(join(repo.path, "scripts"), { recursive: true });
  await writeFile(join(repo.path, "scripts", "release.sh"), STUB);
  await chmod(join(repo.path, "scripts", "release.sh"), 0o755);
});

afterEach(async () => {
  // A stub still waiting exits once it finds its exit code.
  await writeFile(join(repo.path, "exit-code"), "0").catch(() => {});
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

const dataDir = (): string => join(dir, "data");
const head = (): string => repo.git("rev-parse", "HEAD").trim();

async function call(
  method: "GET" | "POST",
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  if (server === undefined) throw new Error("no server");
  const { token } = await pair(server);
  const res = await server.app.request(`${TEST_ORIGIN}/api/server/update`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json() };
}

async function getStatus(): Promise<UpdateStatus> {
  const res = await call("GET");
  expect(res.status).toBe(200);
  return UpdateStatusSchema.parse(res.json);
}

async function waitForState(state: string): Promise<UpdateStatus> {
  let last: UpdateStatus | undefined;
  await vi.waitFor(
    async () => {
      last = await getStatus();
      expect("state" in last ? last.state : "unavailable").toBe(state);
    },
    { timeout: 5_000, interval: 25 },
  );
  if (last === undefined) throw new Error("no status");
  return last;
}

async function boot(options: { running?: string; onBuilt?: () => void } = {}): Promise<void> {
  const update = createUpdateFeature({
    availability: { available: true, repo: repo.path, running: options.running ?? first },
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CANOPY_TEST_SECRET: "hunter2" },
    ...(options.onBuilt === undefined ? {} : { onBuilt: options.onBuilt }),
  });
  server = await bootTestServer({ dir, features: [modelsFeature, update] });
}

const requestId = "req-update-1";

describe("updateAvailability", () => {
  const prod = { NODE_ENV: "production", [REPO_ENV]: "/code/pi-canopy" };

  it("is available in a supervised production release that knows its repo", () => {
    expect(updateAvailability({ env: prod, supervised: true, running: "abc" })).toEqual({
      available: true,
      repo: "/code/pi-canopy",
      running: "abc",
    });
  });

  it.each([
    ["outside production", { ...prod, NODE_ENV: "development" }, true, "abc"],
    ["without the repo env", { NODE_ENV: "production" }, true, "abc"],
    ["unsupervised", prod, false, "abc"],
    ["without a RELEASE file", prod, true, null],
  ])("is not available %s", (_name, env, supervised, running) => {
    const result = updateAvailability({ env, supervised, running });
    expect(result.available).toBe(false);
    expect(UpdateStatusSchema.safeParse(result).success).toBe(true);
  });
});

describe("update routes", () => {
  it("GET says why an update is not available", async () => {
    const update = createUpdateFeature({
      availability: updateAvailability({ env: {}, supervised: false, running: null }),
    });
    server = await bootTestServer({ dir, features: [modelsFeature, update] });
    expect(await getStatus()).toMatchObject({ available: false });
    const post = await call("POST", { requestId });
    expect(post.status).toBe(409);
    expect(ApiErrorSchema.parse(post.json).error.code).toBe("update_unavailable");
  });

  it("GET shows the local main and how far the running release is behind it", async () => {
    await boot();
    const status = await getStatus();
    expect(status).toMatchObject({
      available: true,
      state: "idle",
      running: first,
      behind: 2,
      latest: { sha: head(), subject: "Add the update row" },
    });
    if (!status.available) throw new Error("unavailable");
    expect(Number.isNaN(Date.parse(status.latest.committedAt))).toBe(false);
  });

  it("behind is 0 on main, and null when the running sha is not in the repo", async () => {
    await boot({ running: head() });
    expect(await getStatus()).toMatchObject({ behind: 0 });
    await server?.close();
    await boot({ running: "f".repeat(40) });
    expect(await getStatus()).toMatchObject({ behind: null });
  });

  it("POST starts release.sh main once; a second POST is a 409", async () => {
    await boot();
    const res = await call("POST", { requestId });
    expect(res.status).toBe(200);
    expect(UpdateStatusSchema.parse(res.json)).toMatchObject({
      state: "building",
      target: head(),
    });
    const again = await call("POST", { requestId: "req-update-2" });
    expect(again.status).toBe(409);
    expect(ApiErrorSchema.parse(again.json).error.code).toBe("update_running");
    // The child got the data dir and none of the server's secrets.
    await vi.waitFor(async () => {
      expect(await readFile(join(dataDir(), "stub-env"), "utf8")).toBe(
        `data=${dataDir()}\nsecret=none\n`,
      );
    });
    expect(await readFile(updateFiles(dataDir()).log, "utf8")).toContain("release: building main");
  });

  it("a failed release.sh gives failed with the log tail, and Try again starts a new one", async () => {
    await boot();
    await writeFile(join(repo.path, "exit-code"), "1");
    expect((await call("POST", { requestId })).status).toBe(200);
    const failed = await waitForState("failed");
    expect(failed).toMatchObject({ target: head() });
    if (!("error" in failed)) throw new Error("no error");
    expect(failed.error).toBe("release: building main\nrelease: typecheck failed");
    expect((await call("POST", { requestId: "req-update-2" })).status).toBe(200);
  });

  it("success gives restarting, and the restarted server on the new sha gives idle", async () => {
    const onBuilt = vi.fn<() => void>();
    await boot({ onBuilt });
    expect((await call("POST", { requestId })).status).toBe(200);
    await writeFile(join(repo.path, "exit-code"), "0");
    expect(await waitForState("restarting")).toMatchObject({ target: head() });
    // The service saves `restarting`, then calls `onBuilt`: a poll can land between the two.
    await vi.waitFor(() => expect(onBuilt).toHaveBeenCalledOnce());
    // Still restarting: another POST is refused.
    expect((await call("POST", { requestId: "req-update-2" })).status).toBe(409);

    await server?.close();
    await boot({ running: head() });
    expect(await getStatus()).toMatchObject({ state: "idle", running: head(), behind: 0 });
  });

  it("a restart back on the old release turns restarting into failed", async () => {
    await mkdir(dataDir(), { recursive: true });
    await writeUpdateRecord(updateFiles(dataDir()).json, {
      job: { state: "restarting", target: head(), startedAt: new Date().toISOString() },
      from: first,
    });
    await boot();
    expect(await getStatus()).toMatchObject({ state: "failed", target: head() });
  });
});

describe("createUpdateService.init", () => {
  const startedAt = new Date().toISOString();
  const availability = { available: true, repo: "", running: "old" } as const;

  async function settle(isAlive: boolean, running = "old"): Promise<UpdateStatus["available"]> {
    const data = dataDir();
    await mkdir(data, { recursive: true });
    await writeUpdateRecord(updateFiles(data).json, {
      job: { state: "building", target: "new", startedAt },
      pid: 4242,
      from: "old",
    });
    await writeFile(updateFiles(data).log, "release: pnpm install failed\n");
    const service = createUpdateService({
      dataDir: data,
      availability: { ...availability, repo: repo.path, running },
      isAlive: () => isAlive,
    });
    await service.init();
    return (await service.status()).available;
  }

  it("keeps building while the child lives, fails it once the child is gone", async () => {
    await settle(true);
    expect(JSON.parse(await readFile(updateFiles(dataDir()).json, "utf8")).job.state).toBe(
      "building",
    );
    await settle(false);
    expect(JSON.parse(await readFile(updateFiles(dataDir()).json, "utf8")).job).toMatchObject({
      state: "failed",
      error: "release: pnpm install failed",
    });
  });

  /** A server that booted while an earlier server's `release.sh` (pid 4242) was still building. */
  async function adopted(onBuilt = () => {}) {
    const data = dataDir();
    await mkdir(data, { recursive: true });
    await writeUpdateRecord(updateFiles(data).json, {
      job: { state: "building", target: "new", startedAt },
      pid: 4242,
      from: "old",
    });
    await writeFile(updateFiles(data).log, "release: pnpm install failed\n");
    const child = { alive: true };
    const service = createUpdateService({
      dataDir: data,
      availability: { ...availability, repo: repo.path },
      isAlive: () => child.alive,
      onBuilt,
    });
    await service.init();
    return { data, child, service };
  }

  it("fails a build it did not start once that build's child is gone", async () => {
    const { child, service } = await adopted();
    expect(await service.status()).toMatchObject({ state: "building" });

    child.alive = false;
    expect(await service.status()).toMatchObject({
      state: "failed",
      error: "release: pnpm install failed",
    });
  });

  it("restarts when a build it did not start swapped the release", async () => {
    const onBuilt = vi.fn<() => void>();
    const { data, child, service } = await adopted(onBuilt);
    await mkdir(join(data, "current"), { recursive: true });
    await writeFile(join(data, "current", "RELEASE"), `sha=new\nref=main\nbuilt=${startedAt}\n`);

    child.alive = false;
    const [one, two] = await Promise.all([service.status(), service.status()]);
    expect(one).toMatchObject({ state: "restarting", target: "new" });
    expect(two).toMatchObject({ state: "restarting" });
    expect(onBuilt).toHaveBeenCalledTimes(1);
  });

  it("marks building idle when its sha now runs", async () => {
    await settle(false, "new");
    expect(JSON.parse(await readFile(updateFiles(dataDir()).json, "utf8")).job.state).toBe("idle");
  });
});
