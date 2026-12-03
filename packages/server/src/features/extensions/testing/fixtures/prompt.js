// Fixture: keeps `before_agent_start`'s prompt, as the memory extension's `lastUserText` does, and
// reports every prompt it saw through a tool.
export default function prompt(pi) {
  const seen = [];
  pi.on("before_agent_start", (event) => {
    seen.push(event.prompt);
  });
  pi.registerTool({
    name: "fixture_prompts",
    label: "Prompts",
    description: "List the prompts before_agent_start saw.",
    parameters: { type: "object", properties: {} },
    execute: async () => ({
      content: [{ type: "text", text: JSON.stringify(seen) }],
      details: {},
    }),
  });
}
