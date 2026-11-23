import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskId, ToolExecutionResult, ToolHookCall } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { filterToolResult, rawMarker } from "./after-tool";
import { type BlobStore, createBlobStore, isBlobSha } from "./blob-store";
import { DEFAULT_COMMAND_TOOLS } from "./command";
import { readFilterRecord } from "./details";
import { RESTORED_FAILURES_HEADING } from "./filter-output";
import {
  ENV_SECRET,
  envOutput,
  GIT_LOG_FAILURE_LINE,
  gitLogOutput,
  vitestFailingOutput,
  vitestPassingOutput,
} from "./fixtures";

let dataDir: string;
let blobs: BlobStore;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-canopy-ce-"));
  blobs = createBlobStore({ dataDir });
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

/** Durable task ids are positive integers (dist/types.d.ts:16-24). */
function isTaskId(value: number): value is TaskId {
  return Number.isInteger(value) && value > 0;
}

function runCall(argv: string[], extra: Partial<ToolHookCall> = {}): ToolHookCall {
  return { type: "toolCall", id: "call-1", name: "run", arguments: { argv }, ...extra };
}

function textResult(text: string, isError = false): ToolExecutionResult {
  return { output: [{ type: "text", text }], isError, details: { exitCode: isError ? 1 : 0 } };
}

function outputText(result: ToolExecutionResult | undefined): string {
  const items = result?.output ?? [];
  return items.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");
}

async function blobCount(): Promise<number> {
  try {
    return (await readdir(join(dataDir, "blobs"))).length;
  } catch {
    return 0;
  }
}

function filter(call: ToolHookCall, result: ToolExecutionResult) {
  return filterToolResult({ call, result, blobs, commandTools: DEFAULT_COMMAND_TOOLS });
}

describe("afterTool filter", () => {
  it("stores a long git log filtered, keeps the failure line, and the raw text is recallable by sha", async () => {
    const raw = gitLogOutput();
    const result = await filter(runCall(["git", "log"]), textResult(raw));

    const record = readFilterRecord(result?.details);
    expect(record?.filter).toBe("git log");
    expect(record?.rawBytes).toBe(Buffer.byteLength(raw));
    const sha = record?.rawSha;
    if (sha === undefined) throw new Error("no rawSha recorded");
    expect(isBlobSha(sha)).toBe(true);
    // The tool's own details stay beside the record.
    expect(result?.details).toMatchObject({ exitCode: 0 });

    const shown = outputText(result);
    expect(shown.length).toBeLessThan(raw.length / 3);
    expect(shown).toContain("Change 0: tidy module 0");
    expect(shown).not.toContain("Author:");
    // The commit body is dropped by the filter; the guard puts the failure line back.
    expect(shown).toContain(`${RESTORED_FAILURES_HEADING}\n${GIT_LOG_FAILURE_LINE}`);
    expect(shown.endsWith(rawMarker(sha))).toBe(true);

    expect(await blobs.get(sha)).toBe(raw);
  });

  it("summarizes a passing test run and leaves a failing one whole", async () => {
    const passing = await filter(
      runCall(["npx", "vitest", "run"]),
      textResult(vitestPassingOutput()),
    );
    expect(outputText(passing)).toMatch(/^Test Results: 120 passed\n\[raw: [0-9a-f]{64}\]$/);

    const failing = vitestFailingOutput();
    const failed = await filter(runCall(["npx", "vitest", "run"]), textResult(failing, true));
    expect(failed).toBeUndefined();
  });

  it("filters env output and never stores its raw text", async () => {
    const result = await filter(runCall(["env"]), textResult(envOutput()));
    const record = readFilterRecord(result?.details);
    expect(record).toMatchObject({ filter: "env", sensitive: true });
    expect(record?.rawSha).toBeUndefined();
    expect(outputText(result)).not.toContain(ENV_SECRET);
    expect(outputText(result)).not.toContain("[raw:");
    expect(await blobCount()).toBe(0);
  });

  it("passes image results through untouched and stores nothing (FR-34)", async () => {
    const image: ToolExecutionResult = {
      output: [
        { type: "text", text: gitLogOutput() },
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      ],
    };
    expect(await filter(runCall(["git", "log"]), image)).toBeUndefined();
    expect(await blobCount()).toBe(0);
  });

  it("leaves other tools, nested calls, and short output untouched", async () => {
    const raw = gitLogOutput();
    const read: ToolHookCall = {
      type: "toolCall",
      id: "c",
      name: "read",
      arguments: { path: "x" },
    };
    expect(await filter(read, textResult(raw))).toBeUndefined();
    const taskId = 7;
    if (!isTaskId(taskId)) throw new Error("not a task id");
    const nested = runCall(["git", "log"], { parent: { taskId, callId: "p" } });
    expect(await filter(nested, textResult(raw))).toBeUndefined();
    expect(await filter(runCall(["git", "log"]), textResult("commit abc"))).toBeUndefined();
    expect(await blobCount()).toBe(0);
  });

  it("reads the command from bash's command string and from sh -c in argv", async () => {
    const raw = gitLogOutput();
    const bash: ToolHookCall = {
      type: "toolCall",
      id: "b",
      name: "bash",
      arguments: { command: "git log" },
    };
    expect(readFilterRecord((await filter(bash, textResult(raw)))?.details)?.filter).toBe(
      "git log",
    );
    const shell = await filter(runCall(["/bin/sh", "-c", "git log -n 60"]), textResult(raw));
    expect(readFilterRecord(shell?.details)?.filter).toBe("git log");
  });
});
