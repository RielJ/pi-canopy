// Child process for crash.test.ts (AC-1), started with `node --import tsx`. It boots the full
// server (threads + runs) on `<dir>`, creates a root whose first message starts a discuss run,
// and answers that run's model request with a long reply that pi-ai's faux provider streams at a
// few tokens per second. Once the stream has started it prints `STREAMING <threadId>`; the parent
// then SIGKILLs this process, so the harness dies mid-stream with no clean shutdown.
//
// argv: <dir> <repoPath>
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { bootRunsServer, callApi } from "./runs-server";

const [dir, repoPath] = process.argv.slice(2);
if (dir === undefined || repoPath === undefined) {
  process.stderr.write("usage: crash-child.ts <dir> <repoPath>\n");
  process.exit(2);
}

const faux = fauxProvider({
  models: [{ id: "faux-1", contextWindow: 128_000, maxTokens: 16_384 }],
  tokensPerSecond: 4,
  tokenSize: { min: 1, max: 1 },
});
let threadId: string | undefined;
faux.appendResponses([
  () => {
    // The request is in flight; the reply below streams for about a minute.
    setTimeout(() => process.stdout.write(`STREAMING ${threadId ?? ""}\n`), 200);
    return fauxAssistantMessage("partial ".repeat(60));
  },
]);

const booted = await bootRunsServer({ dir, provider: faux.provider });
const res = await callApi(booted, "POST", "/roots", {
  requestId: "crash-root",
  title: "Crash root",
  repoPath,
  message: "answer slowly",
});
if (res.status !== 201) {
  process.stderr.write(`create root failed: ${res.status} ${JSON.stringify(res.json)}\n`);
  process.exit(1);
}
threadId = CreateRootResponseSchema.parse(res.json).root.id;
