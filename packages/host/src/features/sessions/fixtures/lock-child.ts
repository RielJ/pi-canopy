// Child process for session-lock.test.ts: takes the lock on argv[2] once the file argv[3] exists,
// prints `held` or `refused`, and stays alive until it is killed.
import { existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { isLockedError, lockSession } from "../session-lock";

const [, , file = "", go = ""] = process.argv;
process.stdout.write("ready\n");
while (!existsSync(go)) await setTimeout(1);
try {
  await lockSession(file, () => process.stdout.write("lost\n"));
  process.stdout.write("held\n");
} catch (error) {
  process.stdout.write(isLockedError(error) ? "refused\n" : `failed: ${String(error)}\n`);
}
setInterval(() => {}, 1_000);
