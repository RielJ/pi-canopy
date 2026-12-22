/** What a killed server leaves, cleared by the next one. `tailscale` is a fake. */
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pino } from "pino";
import { afterEach, beforeEach, expect, it } from "vitest";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { clearLeftovers, createPreviewLedger } from "../leftovers";
import { groupAlive, type PreviewProcess, previewEnv, spawnPreview } from "../preview-process";
import { createTailscaleServe, tailnetHostOf } from "../tailscale-serve";

const PORTS = { from: 7431, to: 7432 };
const OFF_7431 = ["serve", "--https=7431", "off"];

let dir: string;
const started: PreviewProcess[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-previews-");
});
afterEach(async () => {
  await Promise.all(started.splice(0).map((each) => each.stop(0)));
  await removeDir(dir);
});

/** A `tailscale` that serves these ports, and the commands other than `status` it was given. */
function fakeTailscale(served: readonly number[]) {
  const calls: (readonly string[])[] = [];
  const serve = createTailscaleServe({
    ports: PORTS,
    cli: async (args) => {
      if (args[1] === "status") {
        return JSON.stringify({ TCP: Object.fromEntries(served.map((port) => [port, {}])) });
      }
      calls.push(args);
      return "";
    },
  });
  return { calls, serve };
}

function sleeper(): number {
  const process = spawnPreview({
    command: "sleep 60",
    cwd: tmpdir(),
    env: previewEnv(),
    onLine: () => undefined,
  });
  started.push(process);
  if (process.pid === undefined) throw new Error("not started");
  return process.pid;
}

/** Boots a second server on the file the first one left. */
async function nextBoot(serve: ReturnType<typeof fakeTailscale>["serve"]) {
  const ledger = createPreviewLedger(join(dir, "previews.json"));
  const leftovers = await ledger.load();
  await clearLeftovers({ leftovers, ledger, ports: PORTS, serve, log: pino({ level: "silent" }) });
  return createPreviewLedger(join(dir, "previews.json")).load();
}

it("stops the group and turns the port off, but no port outside the range", async () => {
  const pid = sleeper();
  const killed = createPreviewLedger(join(dir, "previews.json"));
  killed.set(7431, { published: true, group: { pid, spawnedAt: Date.now() } });
  killed.set(9000, { published: true });

  const { calls, serve } = fakeTailscale([7431, 9000]);
  expect(await nextBoot(serve)).toEqual([]);
  expect(calls).toEqual([OFF_7431]);
  expect(groupAlive(pid)).toBe(false);
  await expect(serve.publish(9000)).rejects.toThrow("outside previewPorts");
});

it("leaves a process alone that took the pid of a preview", async () => {
  const pid = sleeper();
  createPreviewLedger(join(dir, "previews.json")).set(7431, {
    group: { pid, spawnedAt: Date.now() - 60_000 },
  });
  await nextBoot(fakeTailscale([]).serve);
  expect(groupAlive(pid)).toBe(true);
});

it("keeps a port on the list when tailscale could not turn it off", async () => {
  createPreviewLedger(join(dir, "previews.json")).set(7431, { published: true });
  const down = createTailscaleServe({
    ports: PORTS,
    cli: () => Promise.reject(new Error("tailscaled is not running")),
  });
  expect(await nextBoot(down)).toEqual([{ port: 7431, published: true, group: null }]);
});

it("publishes only on a *.ts.net origin", () => {
  expect(tailnetHostOf("https://box.tail.ts.net")).toBe("box.tail.ts.net");
  expect(tailnetHostOf("https://canopy.example.com")).toBeNull();
  expect(tailnetHostOf(null)).toBeNull();
});
