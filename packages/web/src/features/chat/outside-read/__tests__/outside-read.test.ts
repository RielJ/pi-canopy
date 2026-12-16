import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/contract/threads/outside-read";
import type { JsonObject } from "@pi-canopy/shared/contract/json";
import { assistantRow, toolCall, userRow as userRowOf } from "@/mocks/row-builder";
import { describe, expect, it } from "vitest";
import { outsideReadDecisions, outsideReadRequest } from "../outside-read";

function request(callId: string, args: JsonObject) {
  return toolCall({ id: callId, name: "read", args, status: "waiting" });
}

let seq = 0;

function requestRow(_key: string, requests: readonly { callId: string; dir: string }[]) {
  seq += 1;
  return assistantRow({
    seq,
    parts: requests.map(({ callId, dir }) =>
      request(callId, { kind: OUTSIDE_READ_REQUEST_KIND, path: `${dir}/a.ts`, dir }),
    ),
  });
}

function userRow(_key: string, text: string) {
  seq += 1;
  return userRowOf({ seq, text });
}

describe("outsideReadRequest", () => {
  it("reads the request from a tool result's details and ignores other results", () => {
    expect(
      outsideReadRequest(
        request("c1", { kind: OUTSIDE_READ_REQUEST_KIND, path: "/x/a", dir: "/x" }),
      ),
    ).toEqual({ kind: OUTSIDE_READ_REQUEST_KIND, path: "/x/a", dir: "/x" });
    expect(outsideReadRequest(request("c1", { path: "a.ts" }))).toBeUndefined();
  });
});

describe("outsideReadDecisions", () => {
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
