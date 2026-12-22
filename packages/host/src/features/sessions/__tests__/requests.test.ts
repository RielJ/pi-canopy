import { afterEach, describe, expect, it } from "vitest";
import type { SessionEvent } from "@/features/protocol/messages";
import { readSessionFile } from "@/features/protocol/read-session";
import { SCRIPTED_MODEL_REF } from "@/features/testing/scripted-provider";
import { createTestHost, type TestHost } from "@/features/testing/test-host";
import { REQUEST_MARKER } from "../requests";

const hosts: TestHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
});

async function host(): Promise<TestHost> {
  const created = await createTestHost();
  hosts.push(created);
  return created;
}

function openParams(h: TestHost, sessionKey: string, sessionDir: string, file?: string) {
  return {
    sessionKey,
    cwd: h.tempDir("cwd"),
    sessionDir,
    role: "node" as const,
    readOnly: false,
    checkTerminalPi: false,
    canopyTools: [],
    model: SCRIPTED_MODEL_REF,
    ...(file === undefined ? {} : { file }),
  };
}

const settledCount = (h: TestHost, key: string) =>
  h.events.filter(
    (event: SessionEvent) =>
      event.sessionKey === key &&
      typeof event.event === "object" &&
      event.event !== null &&
      "type" in event.event &&
      event.event.type === "agent_settled",
  ).length;

async function userTexts(file: string): Promise<string[]> {
  return (await readSessionFile(file)).entries.flatMap(({ entry }) => {
    const message: unknown = "message" in entry ? entry.message : undefined;
    if (typeof message !== "object" || message === null) return [];
    if (!("role" in message) || message.role !== "user" || !("content" in message)) return [];
    const { content } = message;
    if (typeof content === "string") return [content];
    return Array.isArray(content)
      ? content.flatMap((part: unknown) =>
          typeof part === "object" && part !== null && "text" in part ? [String(part.text)] : [],
        )
      : [];
  });
}

describe("request markers", () => {
  it("answers a resent requestId without prompting again", async () => {
    const h = await host();
    h.provider.push({ kind: "text", text: "once" }, { kind: "text", text: "unused" });
    const opened = await h.registry.open(openParams(h, "n1", h.tempDir("sessions")));

    await h.registry.prompt({ sessionKey: "n1", requestId: "r1", text: "do it" });
    await h.waitForEvent(() => settledCount(h, "n1") >= 1);
    await h.registry.prompt({ sessionKey: "n1", requestId: "r1", text: "do it" });

    expect(h.provider.requests).toHaveLength(1);
    expect(h.registry.hasRequest({ sessionKey: "n1", requestId: "r1" })).toEqual({ found: true });
    expect(h.registry.hasRequest({ sessionKey: "n1", requestId: "r2" })).toEqual({ found: false });
    expect(await userTexts(opened.file)).toEqual(["do it"]);
  });

  it("sends two concurrent copies of one request once", async () => {
    const h = await host();
    h.provider.push({ kind: "text", text: "once" }, { kind: "text", text: "unused" });
    await h.registry.open(openParams(h, "n1", h.tempDir("sessions")));

    await Promise.all([
      h.registry.prompt({ sessionKey: "n1", requestId: "r1", text: "do it" }),
      h.registry.prompt({ sessionKey: "n1", requestId: "r1", text: "do it" }),
    ]);
    await h.waitForEvent(() => settledCount(h, "n1") >= 1);

    expect(h.provider.requests).toHaveLength(1);
  });

  it("keeps markers in the session file, so a reopened session still skips the resend", async () => {
    const sessionDir = (await host()).tempDir("sessions");
    const first = hosts[0];
    if (first === undefined) throw new Error("no host");
    first.provider.push({ kind: "text", text: "once" });
    const opened = await first.registry.open(openParams(first, "n1", sessionDir));
    await first.registry.prompt({ sessionKey: "n1", requestId: "r1", text: "do it" });
    await first.waitForEvent(() => settledCount(first, "n1") >= 1);
    await first.registry.close({ sessionKey: "n1" });

    const markers = (await readSessionFile(opened.file)).entries.filter(
      ({ entry }) => "customType" in entry && entry.customType === REQUEST_MARKER,
    );
    expect(markers).toHaveLength(1);

    const second = await host();
    await second.registry.open(openParams(second, "n1", sessionDir, opened.file));
    await second.registry.prompt({ sessionKey: "n1", requestId: "r1", text: "do it" });
    expect(second.provider.requests).toHaveLength(0);
    expect(await userTexts(opened.file)).toEqual(["do it"]);
  });

  it("compacts once per requestId, also after the session was reopened", async () => {
    const first = await host();
    const sessionDir = first.tempDir("sessions");
    first.provider.push(
      { kind: "text", text: "one" },
      { kind: "text", text: "two" },
      { kind: "text", text: "the summary" },
    );
    const opened = await first.registry.open(openParams(first, "n1", sessionDir));
    await first.registry.prompt({ sessionKey: "n1", text: "do it" });
    await first.waitForEvent(() => settledCount(first, "n1") >= 1);
    // pi keeps the last 20,000 tokens as they are, so only what came before this is summarized.
    await first.registry.prompt({ sessionKey: "n1", text: "word ".repeat(20_000) });
    await first.waitForEvent(() => settledCount(first, "n1") >= 2);
    const compact = { sessionKey: "n1", requestId: "compact:c1" };
    await first.registry.compact(compact);
    await first.registry.close({ sessionKey: "n1" });

    const second = await host();
    await second.registry.open(openParams(second, "n1", sessionDir, opened.file));
    expect(await second.registry.compact(compact)).toEqual({ ok: true });
    const { entries } = await readSessionFile(opened.file);
    expect(entries.filter(({ entry }) => entry.type === "compaction")).toHaveLength(1);
  });
});
