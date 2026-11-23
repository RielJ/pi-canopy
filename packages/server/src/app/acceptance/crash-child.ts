// Child process for ac-1-crash.test.ts, started with `node --import tsx`. It boots the full server
// (the `main.ts` feature list) on `<dir>` at `<port>`, pairs over HTTP with a printed link, creates
// a root whose first message starts a discuss run, and answers that run with a long reply that
// pi-ai's faux provider streams at a few tokens per second. Once the stream has started it prints
// `COOKIE <cookie>` and `STREAMING <threadId>`; the parent then SIGKILLs this process, so the
// harness dies mid-stream with no clean shutdown.
//
// argv: <dir> <port> <repoPath>
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { bootAcceptanceServer, createRoot, pairOverHttp } from "./acceptance-server";

const [dir, portArg, repoPath] = process.argv.slice(2);
if (dir === undefined || portArg === undefined || repoPath === undefined) {
  process.stderr.write("usage: crash-child.ts <dir> <port> <repoPath>\n");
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

const booted = await bootAcceptanceServer({ dir, provider: faux.provider, port: Number(portArg) });
const cookie = await pairOverHttp(booted);
process.stdout.write(`COOKIE ${cookie}\n`);
threadId = await createRoot({ booted, cookie, repoPath, message: "answer slowly" });
