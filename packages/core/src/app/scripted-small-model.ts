/**
 * The small model of the scripted start (`main-faux.ts`): an OpenAI-compatible server on loopback,
 * listed in the throwaway agent dir's `models.json`. pi's one-shot calls take no extension
 * provider, so the scripted extension cannot answer them.
 *
 * It answers only Split with AI, with two drafts. Every other call (a title, a side quest's brief)
 * gets a 400, so canopy's fallback for it shows. No small model is picked until Settings sets one.
 */
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { SPLIT_SYSTEM_PROMPT } from "@/features/trees/forks/split-drafts";

export const SCRIPTED_SMALL_MODEL = { provider: "scripted-small", id: "tiny" };

const DRAFTS = JSON.stringify({
  threads: [
    { title: "Faux part 1", brief: "scripted: part 1", mode: "discuss" },
    { title: "Faux part 2", brief: "scripted: part 2", mode: "discuss", dependsOn: [0] },
  ],
});

/** The prompt as it reads inside a JSON body. */
const SPLIT_MARK = JSON.stringify(SPLIT_SYSTEM_PROMPT).slice(1, -1);

function chunk(delta: object, finish: "stop" | null): string {
  const body = {
    id: "scripted",
    object: "chat.completion.chunk",
    created: 0,
    model: SCRIPTED_SMALL_MODEL.id,
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  return `data: ${JSON.stringify(body)}\n\n`;
}

/** Listens on a free loopback port and writes `models.json`. Returns how to stop it. */
export async function startScriptedSmallModel(agentDir: string): Promise<() => void> {
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part: string) => {
      body += part;
    });
    request.on("end", () => {
      if (!body.includes(SPLIT_MARK)) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "the script has no answer for this" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ role: "assistant", content: DRAFTS }, null));
      response.end(`${chunk({}, "stop")}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  // A TCP server's address is always an object.
  const { port } = server.address() as AddressInfo;
  writeFileSync(
    join(agentDir, "models.json"),
    `${JSON.stringify({
      providers: {
        [SCRIPTED_SMALL_MODEL.provider]: {
          baseUrl: `http://127.0.0.1:${port}/v1`,
          api: "openai-completions",
          apiKey: "scripted",
          models: [{ id: SCRIPTED_SMALL_MODEL.id, name: "Scripted small" }],
        },
      },
    })}\n`,
  );
  return () => {
    server.close();
    server.closeAllConnections();
  };
}
