// `bun run --filter @pi-canopy/host load-sdk`: load pi the way a host does and print what loaded,
// e.g. `installed 1.10.0 patched=true (applied, 262 ms)`. Exits 1 when the patch is not in effect.
import { describeLoadedSdk, loadSdk } from "./load-sdk";

const loaded = await loadSdk();
process.stdout.write(`${describeLoadedSdk(loaded)}\n`);
process.exitCode = loaded.patched ? 0 : 1;
