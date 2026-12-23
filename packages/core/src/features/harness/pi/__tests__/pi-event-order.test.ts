/**
 * What the event mapper relies on in pi's raw event stream (CP5a-C questions), observed on a real
 * host with pi's own `bash`:
 * - the assistant's saved entry (`canopy_entries`) arrives after its `message_end`;
 * - tool execution starts only after that `message_end`;
 * - `bash`'s `partialResult` is the whole output so far until it passes pi's limit, then a tail.
 */
import { afterAll, expect, it, vi } from "vitest";
import type { PiEvent } from "@pi-canopy/host/protocol/messages";
import { CANOPY_ENTRIES_EVENT } from "@pi-canopy/host/protocol/session-entries";
import { PiEventMapper } from "../events/event-mapper";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

afterAll(disposePiFixtures, 60_000);

/** 40 batches of 100 numbered lines: 4000 lines, past pi's 2000-line bash limit. */
const COMMAND = 'for i in $(seq 1 40); do seq 1 100 | sed "s/^/b$i-/"; sleep 0.02; done';

it("pi's event order and bash partial results", async () => {
  const raw: PiEvent[] = [];
  const handle = PiEventMapper.prototype.handle;
  const spy = vi.spyOn(PiEventMapper.prototype, "handle").mockImplementation(function (
    this: PiEventMapper,
    event: PiEvent,
  ) {
    raw.push(event);
    handle.call(this, event);
  });
  const fixture = piContractFixture({ realTools: true });
  fixture.script([
    {
      steps: [
        {
          kind: "toolCall",
          name: "bash",
          toolKind: "shell",
          paths: [],
          args: { command: COMMAND },
          output: "",
        },
        { kind: "text", text: "done" },
      ],
      usage: null,
    },
  ]);
  const { harness } = fixture;
  const started = await harness.start({
    cwd: fixture.cwd,
    systemPrompt: "x",
    tools: [],
    guard: writesIn(fixture.cwd),
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  let ended: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    ended = resolve;
  });
  harness.subscribe({
    sessionId: started.value,
    listener: (event) => {
      if (event.type === "turnEnded") ended();
    },
  });
  await harness.deliver({
    sessionId: started.value,
    requestId: RequestIdSchema.parse("r1"),
    parts: [{ type: "text", markdown: "run it" }],
    whenBusy: "followUp",
  });
  await done;
  spy.mockRestore();

  const types = raw.map((event) => event.type);
  const firstEnd = raw.findIndex(
    (event) => event.type === "message_end" && roleOf(event) === "assistant",
  );
  const firstSaved = raw.findIndex(
    (event, index) => index > 0 && event.type === CANOPY_ENTRIES_EVENT && savesAssistant(event),
  );
  const toolStart = types.indexOf("tool_execution_start");
  expect(firstEnd).toBeGreaterThan(-1);
  expect(firstSaved, "saved entry after message_end").toBeGreaterThan(firstEnd);
  expect(toolStart, "tool runs after message_end").toBeGreaterThan(firstEnd);

  const partials = raw
    .filter((event) => event.type === "tool_execution_update")
    .map((event) => textOf(event["partialResult"]));
  expect(partials.length).toBeGreaterThan(1);
  const prefixUntil = partials.findIndex(
    (text, index) => index > 0 && !text.startsWith(partials[index - 1] ?? ""),
  );
  expect(prefixUntil, "pi's bash switches from a growing prefix to a tail").toBeGreaterThan(0);
  // The tail is the last 2000 lines (2026-12-17: 13 updates, the 8th the first tail).
  const last = (partials.at(-1) ?? "").split("\n");
  expect(last).toHaveLength(2000);
  expect(last[0]).toBe("b21-1");
}, 60_000);

function roleOf(event: PiEvent): string | undefined {
  const message = event["message"];
  if (typeof message !== "object" || message === null || !("role" in message)) return undefined;
  return typeof message.role === "string" ? message.role : undefined;
}

function savesAssistant(event: PiEvent): boolean {
  return JSON.stringify(event["entries"]).includes('"role":"assistant"');
}

function textOf(result: unknown): string {
  if (typeof result !== "object" || result === null || !("content" in result)) return "";
  const { content } = result;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: unknown) =>
      typeof block === "object" &&
      block !== null &&
      "text" in block &&
      typeof block.text === "string"
        ? block.text
        : "",
    )
    .join("");
}
