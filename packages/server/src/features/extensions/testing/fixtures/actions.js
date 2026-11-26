// Fixture: calls pi.* actions from session_start, as agent-browser does, and returns what they
// gave back so a test can read it.
export default function actions(pi) {
  pi.on("session_start", () => {
    const all = pi.getAllTools().map((tool) => tool.name);
    pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "fixture_hidden"));
    pi.setSessionName("fixture");
    return { all, active: pi.getActiveTools(), name: pi.getSessionName() };
  });
  pi.registerTool({
    name: "fixture_actions",
    label: "Actions",
    description: "Does nothing.",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: "" }] };
    },
  });
  pi.registerTool({
    name: "fixture_hidden",
    label: "Hidden",
    description: "Deactivated by session_start.",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: "" }] };
    },
  });
}
