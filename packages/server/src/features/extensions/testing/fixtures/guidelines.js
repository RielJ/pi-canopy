// Fixture: a tool with prompt guidelines, as pi lists them in its system prompt's rules.
export default function guidelines(pi) {
  pi.registerTool({
    name: "fixture_search",
    label: "Search",
    description: "Searches.",
    promptGuidelines: [
      "Prefer fixture_search over grep.",
      " Prefer fixture_search over grep. ",
      "",
    ],
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: "ok" }] };
    },
  });
}
