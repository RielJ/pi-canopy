/**
 * One valid params/result pair per protocol method. The round-trip test requires a sample for
 * every method, and server tests use them as fakes. Relative imports only (imported as source).
 */
import type { HostToServer, MethodTable, ParamsIn, ResultIn, ServerToHost } from "./messages";

type Samples<T extends MethodTable> = {
  [M in keyof T]: T[M] extends { kind: "request" }
    ? { params: ParamsIn<T, M>; result: ResultIn<T, M> }
    : { params: ParamsIn<T, M> };
};

const key = "pt_01JF0000000000000000000000";
const file = "/tmp/sessions/2026-12-15T10-00-00_abc.jsonl";
const ok = { ok: true } as const;

export const PROTOCOL_SAMPLES = {
  serverToHost: {
    "host.hello": {
      params: { protocolVersion: 1, serverPid: 100 },
      result: {
        hostId: "tree-1",
        hostClass: "tree",
        protocolVersion: 1,
        pid: 200,
        pi: { version: "1.10.0", source: "installed", extensionCachePatched: true },
        draining: false,
        sessions: [{ sessionKey: key, file, status: "idle", lastSeq: 12 }],
      },
    },
    "session.open": {
      params: {
        sessionKey: key,
        requestId: "r1",
        role: "node",
        cwd: "/repo",
        sessionDir: "/tmp/sessions",
        model: { provider: "openai-codex", modelId: "gpt-5.6" },
        thinking: "high",
        skills: { modes: { tdd: "auto", design: "off" }, otherwise: "manual" },
        canopyTools: [
          {
            name: "report",
            label: "Report",
            description: "Report to the parent node.",
            parameters: { type: "object", properties: { text: { type: "string" } } },
          },
        ],
      },
      result: {
        file,
        piSessionId: "abc",
        lastSeq: 0,
        current: { thinking: "medium" },
        warnings: [],
      },
    },
    "host.stats": { params: {}, result: { rssBytes: 180_000_000 } },
    "session.prompt": {
      params: {
        sessionKey: key,
        requestId: "r2",
        text: "hi",
        images: [{ mimeType: "image/png", data: "AA==" }],
      },
      result: ok,
    },
    "session.steer": { params: { sessionKey: key, requestId: "r3", text: "stop" }, result: ok },
    "session.followUp": { params: { sessionKey: key, requestId: "r4", text: "then" }, result: ok },
    "session.hasRequest": { params: { sessionKey: key, requestId: "r2" }, result: { found: true } },
    "session.abort": { params: { sessionKey: key }, result: ok },
    "session.endCommands": { params: { sessionKey: key }, result: ok },
    "session.close": { params: { sessionKey: key, requestId: "r5" }, result: ok },
    "session.setTools": {
      params: { sessionKey: key, activeTools: ["read", "bash", "report"] },
      result: ok,
    },
    "session.setPolicy": {
      params: {
        sessionKey: key,
        policy: {
          root: "/repo/.canopy/worktrees/pt_1",
          writes: true,
          folders: {
            scratch: { checkout: "/repo/.canopy/worktrees/pt_1" },
            shared: { checkout: "/repo", name: "3f9a1c" },
          },
        },
      },
      result: ok,
    },
    "session.setModel": {
      params: { sessionKey: key, model: { provider: "anthropic", modelId: "claude-opus-5-5" } },
      result: { thinking: "high" },
    },
    "session.setThinking": {
      params: { sessionKey: key, level: "max" },
      result: { level: "xhigh" },
    },
    "session.commands": {
      params: { sessionKey: key },
      result: {
        commands: [
          { name: "plan", description: "Plan", source: "extension" },
          { name: "skill:tdd", source: "skill" },
        ],
      },
    },
    "session.replay": {
      params: { sessionKey: key, sinceSeq: 3 },
      result: {
        events: [{ sessionKey: key, seq: 4, event: { type: "agent_end", messages: [] } }],
        gap: { fromSeq: 1, toSeq: 3 },
        compacting: true,
        children: [{ pid: 4242 }],
        commands: [{ ageMs: 1500 }],
        announcesCommands: true,
        dialogs: [{ sessionKey: key, dialogId: "d1", kind: "input", title: "Which branch?" }],
      },
    },
    "session.compact": {
      params: { sessionKey: key, requestId: "r7", instructions: "keep paths" },
      result: ok,
    },
    "sessions.list": {
      params: { cwd: "/repo" },
      result: {
        sessions: [
          {
            file,
            piSessionId: "abc",
            cwd: "/repo",
            firstMessage: "fix the bug",
            messageCount: 4,
            modifiedAt: "2026-12-15T10:00:00.000Z",
            busy: { by: "pi", pid: 321 },
          },
        ],
      },
    },
    "dialog.answer": { params: { dialogId: "d1", answer: "Yes" }, result: { delivered: true } },
    "models.list": {
      params: { sessionKey: key },
      result: {
        models: [
          {
            provider: "anthropic",
            modelId: "claude-opus-5-5",
            reasoning: true,
            contextWindow: 200_000,
            thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
          },
        ],
        current: {
          model: { provider: "anthropic", modelId: "claude-opus-5-5" },
          thinking: "high",
        },
      },
    },
    "models.forFolder": {
      params: { cwd: "/repo", deny: [{ name: "guard", reason: "off" }] },
      result: {
        models: [{ provider: "acme", modelId: "a1", reasoning: false, thinkingLevels: ["off"] }],
        warnings: [],
      },
    },
    "extensions.support": {
      params: {},
      result: {
        extensions: [
          {
            path: "/home/u/.pi/agent/extensions/todo.ts",
            loadedAt: 1_760_000_000_000,
            level: "partial",
            skipped: ["registerShortcut(ctrl+k)"],
          },
        ],
      },
    },
    "host.drain": { params: {}, result: ok },
    "host.shutdown": { params: { graceful: true }, result: ok },
  },
  hostToServer: {
    "session.event": {
      params: {
        sessionKey: key,
        seq: 5,
        event: { type: "message_update", assistantMessageEvent: { type: "text_delta" } },
      },
    },
    "session.status": { params: { sessionKey: key, status: "running" } },
    "session.children": {
      params: {
        sessionKey: key,
        children: [{ pid: 4242, sessionFile: "/data/multi-runs/r1/A.session.jsonl" }],
      },
    },
    "session.runningCommands": { params: { sessionKey: key, commands: [{ ageMs: 1500 }] } },
    "session.ui": { params: { sessionKey: key, method: "notify", args: ["done", "info"] } },
    "dialog.request": {
      params: {
        sessionKey: key,
        dialogId: "d1",
        kind: "confirm",
        title: "Run rm?",
        timeoutMs: 60_000,
      },
      result: { answer: true },
    },
    "canopy.tool": {
      params: { sessionKey: key, toolCallId: "call_1", name: "report", args: { text: "done" } },
      result: { content: [{ type: "text", text: "Reported." }] },
    },
    "canopy.hook": {
      params: { sessionKey: key, hook: "before_agent_start" },
      result: {
        systemPromptAppend: "\n\n## Canopy\nYou are node 3.",
        messages: ["From node 1: go"],
      },
    },
  },
} satisfies {
  serverToHost: Samples<typeof ServerToHost>;
  hostToServer: Samples<typeof HostToServer>;
};
