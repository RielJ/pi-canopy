/**
 * Helper process of a pi session outside canopy: `bun packages/host/src/app/terminal-queue.ts
 * <slotsDir>`. See `features/machine-load/terminal-queue.ts`.
 */
import { createInterface } from "node:readline";
import { MachineSlots } from "@/features/machine-load/machine-slots";
import { serveTerminalQueue } from "@/features/machine-load/terminal-queue";

const [dir] = process.argv.slice(2);
if (dir === undefined) throw new Error("usage: terminal-queue.ts <slotsDir>");

await serveTerminalQueue({
  lines: createInterface({ input: process.stdin }),
  answer: (reply) => process.stdout.write(`${JSON.stringify(reply)}\n`),
  slots: new MachineSlots({ dir }),
});
process.exit(0);
