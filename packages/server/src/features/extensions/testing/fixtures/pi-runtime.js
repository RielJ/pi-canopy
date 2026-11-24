// Fixture: imports a runtime value from pi-coding-agent (FR-E4).
import { createBashTool } from "@earendil-works/pi-coding-agent";

export default function piRuntime(pi) {
  pi.registerTool({
    name: "fixture_runtime",
    label: "Runtime",
    description: `createBashTool is a ${typeof createBashTool}`,
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: typeof createBashTool }] };
    },
  });
}
