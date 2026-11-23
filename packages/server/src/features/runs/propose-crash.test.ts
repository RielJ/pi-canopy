/**
 * FR-15 replay safety: kill the server after `propose_threads` created two of its three branches,
 * reopen; Durable reruns the interrupted call (the tool is `replay: "safe"`), which finds the two
 * branches by `propose:<taskId>:<i>` and creates only the third. No duplicates.
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answer, createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
const CHILD = fileURLToPath(new URL("./testing/propose-crash-child.ts", import.meta.url));
const SERVER_DIR = fileURLToPath(new URL("../../../", import.meta.url));

let dir: string;
let repo: TempRepo;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-propose-crash-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
});

afterAll(async () => {
  await removeDir(dir);
});

/** Run the child until it kills itself; returns the two branch ids it saw created. */
async function crashMidPropose(): Promise<string[]> {
  const child = spawn(process.execPath, ["--import", "tsx", CHILD, dir, repo.path], {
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
  const created = /^CREATED (\S+)$/m.exec(stdout)?.[1];
  if (how !== "SIGKILL" || created === undefined) {
    throw new Error(`child ended with ${how} before the crash point: ${stdout}\n${stderr}`);
  }
  return created.split(",");
}

describe("propose_threads crash rerun (FR-15)", () => {
  it("creates no duplicates after a crash mid-call", async () => {
    const before = await crashMidPropose();
    expect(before).toHaveLength(2);

    const provider = createScriptedProvider();
    provider.enqueue(answer("proposed"));
    const booted: RunsServer = await bootRunsServer({ dir, provider: provider.provider });
    try {
      const projection = booted.threads.projection();
      await projection.ready();
      const root = projection.threads().find((thread) => thread.doc.parentId === null);
      expect(root).toBeDefined();
      const conversation = await booted.server.harness.conversation(root!.conversationId, ctx);
      await vi.waitFor(
        async () => {
          await conversation!.waitForIdle(ctx);
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 20_000 },
      );
      await conversation!.waitForIdle(ctx);

      const branches = projection.threads().filter((thread) => thread.doc.parentId === root!.id);
      expect(branches.map((b) => b.doc.title).sort()).toEqual(["Core", "Left", "Right"]);
      const groups = projection.forkGroups(root!.id);
      expect(groups).toHaveLength(1);
      expect(groups[0]?.branchIds).toHaveLength(3);
      // The two branches from before the crash are kept, not recreated.
      for (const id of before) expect(groups[0]?.branchIds).toContain(id);
      const core = branches.find((b) => b.doc.title === "Core");
      for (const side of branches.filter((b) => b.doc.title !== "Core")) {
        expect(side.doc.dependsOn).toEqual([core?.id]);
      }
      // The rerun's result reached the model: the final answer came after it.
      const list = (await conversation!.entries({ order: "ascending" }, 500, undefined, ctx)).items;
      const results = list.flatMap((entry) => {
        const message = entry.model?.[0];
        return message?.role === "toolResult" ? [message] : [];
      });
      expect(results).toHaveLength(1);
      expect(results[0]?.isError).toBe(false);
    } finally {
      await booted.server.close();
    }
  }, 60_000);
});
