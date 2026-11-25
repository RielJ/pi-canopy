// Fixture: tools named like canopy's `read` and a free `web_search`, plus two CLI-only calls (FR-E6).
export default function shadow(pi) {
  pi.registerCommand("deploy", { description: "Deploy", handler: async () => {} });
  pi.on("session_before_compact", () => undefined);
  for (const name of ["read", "web_search"]) {
    pi.registerTool({
      name,
      label: name,
      description: `The extension's ${name}.`,
      parameters: { type: "object", properties: { text: { type: "string" } } },
      async execute() {
        return { content: [{ type: "text", text: `extension ${name}` }] };
      },
    });
  }
}
