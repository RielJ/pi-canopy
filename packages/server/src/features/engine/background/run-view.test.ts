import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  ListBackgroundRunsResponseSchema,
  MAX_MEMBER_FILE_BYTES,
} from "@pi-canopy/shared/background-runs/background-run";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiEnv } from "@/app/feature";
import { registerBackgroundRoutes } from "./background-routes";
import { BackgroundRuns } from "./background-runs";
import { openMemberRelay } from "./member-relay";
import type { MultiRun } from "./multi-runs-reader";
import { readMemberFile } from "./run-view";

let root: string;
let dataDir: string;
let runDir: string;
let runs: BackgroundRuns;

const OWNER = "pt_00000000-0000-4000-8000-000000000001";

function line(value: object): string {
  return `${JSON.stringify(value)}\n`;
}

function assistant(id: string, at: string, content: object[], cost: number): string {
  return line({
    type: "message",
    id,
    parentId: null,
    timestamp: at,
    message: {
      role: "assistant",
      content,
      usage: { input: 100, output: 20, cost: { total: cost } },
    },
  });
}

function writeSession(file: string): void {
  writeFileSync(
    file,
    line({
      type: "session",
      version: 3,
      id: "s1",
      cwd: "/x",
      timestamp: "2026-12-16T00:00:05.000Z",
    }) +
      line({
        type: "message",
        id: "u1",
        parentId: null,
        timestamp: "2026-12-16T00:00:05.000Z",
        message: { role: "user", content: [{ type: "text", text: "plan it" }] },
      }) +
      assistant(
        "a1",
        "2026-12-16T00:00:10.000Z",
        [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "/repo/src/app.ts" } }],
        0.5,
      ) +
      assistant(
        "a2",
        "2026-12-16T00:00:20.000Z",
        [{ type: "text", text: "Step one.\n\n## Plan ready\n" }],
        0.25,
      ),
  );
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "bg-view-"));
  dataDir = join(root, "data");
  runDir = join(dataDir, "multi-runs", "r1");
  mkdirSync(runDir, { recursive: true });
  const run: MultiRun = {
    id: "r1",
    kind: "plan",
    task: "plan the thing",
    createdAt: "2026-12-16T00:00:00.000Z",
    members: [
      {
        key: "A",
        label: "Opus",
        model: "anthropic/claude-opus-5-5",
        tools: "read,bash",
        sessionFile: join(runDir, "a.session.jsonl"),
        promptFile: join(runDir, "a.prompt.md"),
        outputFile: join(runDir, "a.md"),
        status: "running",
      },
      {
        key: "B",
        label: "GLM",
        model: "zai/glm-5.2",
        sessionFile: join(runDir, "b.session.jsonl"),
        status: "error",
        failure: "no output",
        followups: 1,
      },
    ],
  };
  writeFileSync(join(runDir, "run.json"), JSON.stringify(run));
  writeFileSync(join(runDir, "a.prompt.md"), "You are a planner.");
  writeSession(join(runDir, "a.session.jsonl"));
  runs = new BackgroundRuns({ dataDir, log: { warn: () => {} } });
  await runs.children(OWNER, [{ pid: 7, sessionFile: join(runDir, "a.session.jsonl") }]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("background run views", () => {
  it("sums each member's usage and keeps the last line of its reply", async () => {
    const [view] = await runs.views(OWNER);

    expect(view).toEqual({
      runId: "r1",
      kind: "plan",
      task: "plan the thing",
      createdAt: Date.parse("2026-12-16T00:00:00.000Z"),
      members: [
        {
          key: "A",
          label: "Opus",
          model: "anthropic/claude-opus-5-5",
          tools: "read,bash",
          status: "running",
          followups: 0,
          tokens: 240,
          cost: 0.75,
          startedAt: Date.parse("2026-12-16T00:00:05.000Z"),
          updatedAt: Date.parse("2026-12-16T00:00:20.000Z"),
          lastLine: "## Plan ready",
          hasOutput: true,
          hasPrompt: true,
        },
        {
          key: "B",
          label: "GLM",
          model: "zai/glm-5.2",
          status: "error",
          failure: "no output",
          followups: 1,
          tokens: 0,
          cost: 0,
          startedAt: Date.parse("2026-12-16T00:00:00.000Z"),
          updatedAt: Date.parse("2026-12-16T00:00:00.000Z"),
          hasOutput: false,
          hasPrompt: false,
        },
      ],
    });
  });

  it("names the last tool call when the reply has no text yet", async () => {
    appendFileSync(
      join(runDir, "a.session.jsonl"),
      assistant(
        "a3",
        "2026-12-16T00:00:30.000Z",
        [{ type: "toolCall", id: "c2", name: "write", arguments: { path: "/runs/r1/a.md" } }],
        0,
      ),
    );
    const [view] = await runs.views(OWNER);
    expect(view?.members[0]?.lastLine).toBe("write a.md");
  });

  it("reads a member's prompt, says when its output is missing, and cuts big files", async () => {
    const found = await runs.member(OWNER, "r1", "A");
    if (found === undefined) throw new Error("member not found");
    expect(await readMemberFile(found.entry, found.member, "prompt")).toEqual({
      text: "You are a planner.",
      truncated: false,
    });
    expect(await readMemberFile(found.entry, found.member, "output")).toEqual({ truncated: false });

    writeFileSync(join(runDir, "a.md"), "x".repeat(MAX_MEMBER_FILE_BYTES + 10));
    const big = await readMemberFile(found.entry, found.member, "output");
    expect(big.truncated).toBe(true);
    expect(big.text).toHaveLength(MAX_MEMBER_FILE_BYTES);
  });
});

describe("background run routes", () => {
  const api = () => {
    const app = new Hono<ApiEnv>();
    registerBackgroundRoutes({ api: app, background: () => runs });
    return app;
  };

  it("lists a node's runs and serves a member file", async () => {
    const list = await api().request(`/threads/${OWNER}/background-runs`);
    expect(list.status).toBe(200);
    expect(ListBackgroundRunsResponseSchema.parse(await list.json()).runs).toHaveLength(1);

    const prompt = await api().request(`/threads/${OWNER}/background-runs/r1/members/A/prompt`);
    expect(await prompt.json()).toEqual({ text: "You are a planner.", truncated: false });
  });

  it("finds a Terminal tab's runs by its session key, and 404s an unknown member", async () => {
    const tab = "tt_00000000-0000-4000-8000-000000000002";
    await runs.children(tab, [{ pid: 9, sessionFile: join(runDir, "a.session.jsonl") }]);
    const list = await api().request(`/threads/terminal:${tab}/background-runs`);
    expect(ListBackgroundRunsResponseSchema.parse(await list.json()).runs).toHaveLength(1);

    const missing = await api().request(`/threads/${OWNER}/background-runs/r1/members/Z/output`);
    expect(missing.status).toBe(404);
  });
});

describe("member relay", () => {
  it("sends the transcript, then ops when the session file grows", async () => {
    const values: JsonValue[] = [];
    const ops: unknown[] = [];
    const relay = await openMemberRelay({
      background: runs,
      ref: { owner: OWNER, runId: "r1", key: "A" },
      sink: { value: (v) => values.push(v), ops: (o) => ops.push(o) },
      pollMs: 10,
    });
    if (relay === undefined) throw new Error("relay not opened");
    expect(JSON.stringify(values[0])).toContain("Plan ready");

    appendFileSync(
      join(runDir, "a.session.jsonl"),
      assistant("a3", "2026-12-16T00:00:30.000Z", [{ type: "text", text: "Done." }], 0),
    );
    await expect.poll(() => ops.length).toBeGreaterThan(0);
    relay.stop();
    expect(JSON.stringify(ops)).toContain("Done.");
  });

  it("is undefined for an unknown member", async () => {
    const relay = await openMemberRelay({
      background: runs,
      ref: { owner: OWNER, runId: "r1", key: "Z" },
      sink: { value: () => {}, ops: () => {} },
    });
    expect(relay).toBeUndefined();
  });
});
