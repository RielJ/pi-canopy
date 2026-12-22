import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackgroundRuns } from "../background-runs";
import { type MultiRun, MultiRunSchema } from "../multi-runs-reader";
import { MAX_MEMBER_FILE_BYTES, readMemberFile } from "../run-view";

let root: string;
let dataDir: string;
let runDir: string;
let runs: BackgroundRuns;

const OWNER = "pi-00000000-0000-4000-8000-000000000001";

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
    task: "plan the thing\nwith detail",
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
  runs.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe("background run views", () => {
  it("sums each member's usage, keeps the last line of its reply, and reports no usage as null", async () => {
    const [view] = await runs.views(OWNER);

    expect(view).toEqual({
      runId: "r1",
      kind: "plan",
      task: "plan the thing\nwith detail",
      createdAt: Date.parse("2026-12-16T00:00:00.000Z"),
      members: [
        {
          key: "A",
          label: "Opus",
          model: "anthropic/claude-opus-5-5",
          tools: ["read", "bash"],
          status: "running",
          followups: 0,
          tokens: 240,
          cost: 0.75,
          startedAt: Date.parse("2026-12-16T00:00:05.000Z"),
          updatedAt: Date.parse("2026-12-16T00:00:20.000Z"),
          lastLine: "## Plan ready",
          hasOutput: true,
        },
        {
          key: "B",
          label: "GLM",
          model: "zai/glm-5.2",
          status: "error",
          failure: "no output",
          followups: 1,
          tokens: null,
          cost: null,
          startedAt: Date.parse("2026-12-16T00:00:00.000Z"),
          updatedAt: Date.parse("2026-12-16T00:00:00.000Z"),
          hasOutput: false,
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

  it("reads no file outside the run's folder", async () => {
    const secret = join(root, "secret.md");
    writeFileSync(secret, "secret");
    const read = (key: string, runId = "r1") =>
      runs.memberFile({ sessionKey: OWNER, runId, key, file: "output" });
    const none = { truncated: false };
    const point = (outputFile: string) => {
      const raw = MultiRunSchema.parse(JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")));
      const members = raw.members.map((member) => ({ ...member, outputFile }));
      writeFileSync(join(runDir, "run.json"), JSON.stringify({ ...raw, members }));
    };

    for (const key of ["..", "../A", "../../../secret.md", secret]) {
      expect(await read(key)).toBeUndefined();
      expect(await read("A", key)).toBeUndefined();
    }
    symlinkSync(secret, join(runDir, "a.md"));
    expect(await read("A")).toEqual(none);
    for (const outputFile of [secret, "../../../secret.md", "..", "."]) {
      point(outputFile);
      expect(await read("A")).toEqual(none);
    }
  });

  it("reads a member's session file as a transcript, but not through a symlink", async () => {
    const read = (key: string) => runs.memberTranscript({ sessionKey: OWNER, runId: "r1", key });
    expect(await read("A")).toMatchObject([
      { kind: "assistant", parts: [{ type: "text", markdown: "Step one.\n\n## Plan ready\n" }] },
      { kind: "usage" },
    ]);
    expect(await read("nobody")).toBeUndefined();

    // B has not written its session file yet.
    expect(await read("B")).toEqual([]);
    symlinkSync(join(runDir, "a.session.jsonl"), join(runDir, "b.session.jsonl"));
    expect(await read("B")).toEqual([]);
  });

  it("keeps the runs of a Terminal tab's session", async () => {
    await runs.children("terminal:t1", [{ pid: 8, sessionFile: join(runDir, "a.session.jsonl") }]);
    expect((await runs.views("terminal:t1")).map(({ runId }) => runId)).toEqual(["r1"]);
  });

  it("lists a live run as one line of its task, and an unknown kind as other", async () => {
    expect(await runs.liveRuns(OWNER)).toEqual([
      { runId: "r1", kind: "plan", label: "plan the thing" },
    ]);
    expect(await runs.liveRuns("pi-someone-else")).toEqual([]);

    const raw: object = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
    writeFileSync(join(runDir, "run.json"), JSON.stringify({ ...raw, kind: "mystery" }));
    expect((await runs.liveRuns(OWNER))[0]?.kind).toBe("other");
  });
});
