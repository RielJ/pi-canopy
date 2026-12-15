// Child process for load-sdk.test.ts, started with `node --import tsx`: each SDK load needs a
// fresh process. Loads pi as a host would from the agent dir in argv[2], prints one JSON line.
import { loadSdk } from "../load-sdk";
import { resolveRelease } from "@/features/protocol/release";

const loaded = await loadSdk(resolveRelease(process.argv[2]));
process.stdout.write(
  JSON.stringify({
    source: loaded.release.source,
    version: loaded.release.version,
    extensionCache: loaded.extensionCache,
    patched: loaded.patched,
    hasSdk: typeof loaded.sdk.createAgentSession === "function",
  }) + "\n",
);
