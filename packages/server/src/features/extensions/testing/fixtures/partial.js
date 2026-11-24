// Fixture: a mapped tool plus a skipped command (FR-E3 "partial").
export default function partial(pi) {
  pi.registerCommand("deploy", { description: "Deploy", handler: async () => {} });
  pi.registerTool({
    name: "fixture_partial",
    label: "Partial",
    description: "Says hi.",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: "hi" }] };
    },
  });
}
