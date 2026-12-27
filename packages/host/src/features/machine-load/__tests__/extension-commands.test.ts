import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it } from "vitest";
import { answerCommands, COMMAND_CHANNEL } from "../extension-commands";
import { MachineSlots } from "../machine-slots";
import { NodeLoad } from "../node-load";

let dir: string;
let load: NodeLoad;
const events = createEventBus();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "canopy-ext-"));
  load = new NodeLoad({ slots: new MachineSlots({ dir, count: 1, pollMs: 10 }) });
  answerCommands(events, load);
});
afterEach(async () => {
  events.clear();
  await load.close();
  rmSync(dir, { recursive: true, force: true });
});

function ask(command: string): Promise<() => void> | undefined {
  let turn: Promise<() => void> | undefined;
  events.emit(COMMAND_CHANNEL, {
    command,
    answer: (given: Promise<() => void>) => (turn = given),
  });
  return turn;
}

it("answers a heavy command at once with its turn, which holds a slot until it ends", async () => {
  const turn = ask("just check");
  expect(turn).toBeDefined();
  const end = await turn;
  const other = new MachineSlots({ dir, count: 1, pollMs: 10 });
  expect(await other.take({ maxWaitMs: 50 })).toBeUndefined();
  end?.();
  const held = await other.take({ maxWaitMs: 2_000 });
  expect(held).toBeDefined();
  await held?.release();
});

it("leaves light commands and unknown messages alone", () => {
  expect(ask("ls")).toBeUndefined();
  expect(() => events.emit(COMMAND_CHANNEL, { command: 3 })).not.toThrow();
});
