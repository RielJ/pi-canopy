// Child process for the M0.7 crash-resume spike (m0-spike.test.ts). Plain ESM so plain `node`
// runs it with no loader. It opens the SQLite file given as argv[2], starts a run whose first
// answer calls the `gate` tool, and blocks inside that tool forever. The parent kills it with
// SIGKILL once it prints `STARTED`, so the process dies mid-tool-call with no clean shutdown.
//
// argv: <sqlite path> <replay: "safe" | "unsafe">
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const [path, replay] = process.argv.slice(2);
if (path === undefined || (replay !== "safe" && replay !== "unsafe")) {
  process.stderr.write("usage: crash-child.mjs <sqlite path> <safe|unsafe>\n");
  process.exit(2);
}

const ctx = BACKGROUND_CONTEXT;
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
  fauxAssistantMessage([fauxToolCall("gate", {}, { id: "call-1" })], { stopReason: "toolUse" }),
]);

const gate = defineTool({
  name: "gate",
  description: "Wait, then return a fixed string.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  replay,
  execute: async () => {
    process.stdout.write("STARTED\n");
    // Keep the process alive; it never returns.
    setInterval(() => {}, 1_000);
    await new Promise(() => {});
    return {};
  },
});

const registry = createRegistry();
registry.install(defineExtension({ name: "spike", tools: [gate] }));
const storage = await openNodeSqliteStorage(path);
const harness = await Harness.open(storage, { models, registry }, ctx);
const root = await harness.root(ctx, {
  agent: { model: { provider: faux.provider.id, modelId: faux.models[0].id } },
});
const submission = await root.submit({ type: "input", content: "go", requestId: "crash-1" }, ctx);
process.stdout.write(`SUBMISSION ${submission.id}\n`);
