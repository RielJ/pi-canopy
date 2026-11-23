/**
 * Verification entry (`just start-faux`): the real server with pi-ai's faux provider as its only
 * model provider, so a run streams with no network and no credentials. Every reply echoes the
 * newest user message and counts its images, so a driver can prove what reached the model.
 *
 * It refuses to run with the account's real home directory: it is meant for a throwaway `HOME`
 * whose `~/.pi/agent/settings.json` names `faux` / `faux-1` as the default model.
 */
import { userInfo } from "node:os";
import type { Message } from "@earendil-works/pi-ai";
import {
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import { runServer } from "./run-server";

/** The model a throwaway HOME's settings.json must name. */
export const FAUX_MODEL = { provider: "faux", id: "faux-1" } as const;

/** The reply's fixed opening, for drivers to wait on. */
export const FAUX_REPLY_PREFIX = "Faux reply.";

function newestUser(messages: readonly Message[]): { text: string; images: number } {
  const user = messages.findLast((message) => message.role === "user");
  if (user === undefined) return { text: "", images: 0 };
  if (typeof user.content === "string") return { text: user.content, images: 0 };
  let text = "";
  let images = 0;
  for (const part of user.content) {
    if (part.type === "text") text += part.text;
    else images += 1;
  }
  return { text, images };
}

/** Answers every request, then queues itself again so the provider never runs dry. */
function echoReply(queue: (next: FauxResponseFactory) => void): FauxResponseFactory {
  const reply: FauxResponseFactory = (context) => {
    queue(reply);
    const { text, images } = newestUser(context.messages);
    return fauxAssistantMessage(
      `${FAUX_REPLY_PREFIX} You said: "${text.trim()}". Images received: ${images}. ` +
        "This answer streams a few characters at a time, so the transcript shows it arriving.",
    );
  };
  return reply;
}

if (process.env["HOME"] === undefined || process.env["HOME"] === userInfo().homedir) {
  process.stderr.write(
    "main-faux: set HOME to a throwaway directory; this entry must not touch your real ~/.pi or data dir.\n",
  );
  process.exit(2);
}

const faux = fauxProvider({
  provider: FAUX_MODEL.provider,
  models: [
    {
      id: FAUX_MODEL.id,
      name: "Faux (offline)",
      input: ["text", "image"],
      contextWindow: 128_000,
      maxTokens: 16_384,
    },
  ],
  tokensPerSecond: 40,
  tokenSize: { min: 2, max: 4 },
});
faux.appendResponses([echoReply((next) => faux.appendResponses([next]))]);

await runServer({
  providers: () => [faux.provider],
  banner: "faux provider only: replies are scripted and no model request leaves this machine",
});
