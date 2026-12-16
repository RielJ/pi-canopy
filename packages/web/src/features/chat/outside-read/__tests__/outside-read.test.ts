// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/api/endpoints";
import { describe, expect, it } from "vitest";
import type { ToolResultMessage, TranscriptRow } from "../../transcript/transcript-model";
import { outsideReadDecisions, outsideReadRequest } from "../outside-read";

type AssistantRow = Extract<TranscriptRow, { kind: "assistant" }>;
type UserRow = Extract<TranscriptRow, { kind: "user" }>;

function result(callId: string, details: ToolResultMessage["details"]): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: callId,
    toolName: "read",
    content: [],
    details,
    isError: false,
    timestamp: 0,
  };
}

function requestRow(key: string, requests: readonly { callId: string; dir: string }[]) {
  const row = {
    kind: "assistant",
    key,
    message: {
      role: "assistant",
      content: requests.map(({ callId, dir }) => ({
        type: "toolCall",
        id: callId,
        name: "read",
        arguments: { path: `${dir}/a.ts` },
      })),
      api: "anthropic-messages",
      provider: "anthropic",
      model: "m",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: 0,
    },
    results: new Map(
      requests.map(({ callId, dir }) => [
        callId,
        result(callId, { kind: OUTSIDE_READ_REQUEST_KIND, path: `${dir}/a.ts`, dir }),
      ]),
    ),
  } satisfies Partial<AssistantRow>;
  // Only the fields `outsideReadDecisions` reads; the rest of the row does not matter here.
  return row as unknown as AssistantRow;
}

function userRow(key: string, text: string) {
  const row = {
    kind: "user",
    key,
    message: { role: "user", content: [{ type: "text", text }], timestamp: 0 },
  } satisfies Partial<UserRow>;
  return row as unknown as UserRow;
}

// CP3a-2: retype to contract rows
describe.skip("outsideReadRequest", () => {
  it("reads the request from a tool result's details and ignores other results", () => {
    expect(
      outsideReadRequest(
        result("c1", { kind: OUTSIDE_READ_REQUEST_KIND, path: "/x/a", dir: "/x" }),
      ),
    ).toEqual({ kind: OUTSIDE_READ_REQUEST_KIND, path: "/x/a", dir: "/x" });
    expect(outsideReadRequest(result("c1", { question: "?" }))).toBeUndefined();
    expect(outsideReadRequest(undefined)).toBeUndefined();
  });
});

// CP3a-2: retype to contract rows
describe.skip("outsideReadDecisions", () => {
  it("decides a request from the decision message after it", () => {
    const rows = [
      requestRow("a", [{ callId: "c1", dir: "/x" }]),
      userRow("u", "Denied reading /x."),
    ];
    expect([...outsideReadDecisions(rows)]).toEqual([["c1", "deny"]]);
  });

  it("leaves a request open when no message decides it", () => {
    const rows = [requestRow("a", [{ callId: "c1", dir: "/x" }]), userRow("u", "Look elsewhere.")];
    expect(outsideReadDecisions(rows).size).toBe(0);
  });

  it("decides two requests from one reply by their own messages, in either order", () => {
    const rows = [
      requestRow("a", [
        { callId: "c1", dir: "/x" },
        { callId: "c2", dir: "/y" },
      ]),
      userRow("u1", "Allowed reading /y."),
      userRow("u2", "Denied reading /x."),
    ];
    expect(Object.fromEntries(outsideReadDecisions(rows))).toEqual({ c1: "deny", c2: "allow" });
  });

  it("ignores a decision message that comes before the request", () => {
    const rows = [
      userRow("u", "Allowed reading /x."),
      requestRow("a", [{ callId: "c1", dir: "/x" }]),
    ];
    expect(outsideReadDecisions(rows).size).toBe(0);
  });
});
