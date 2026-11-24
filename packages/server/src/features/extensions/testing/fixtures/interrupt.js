// Fixture: an extension tool named `gate`, the tool that `lib/durable/testing/crash-child.mjs`
// leaves in flight when it is killed (FR-E9). It must not run again after the restart.
export default function interrupt(pi) {
  pi.registerTool({
    name: "gate",
    label: "Gate",
    description: "Wait, then return a fixed string.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      return { content: [{ type: "text", text: "GATE-RERUN" }] };
    },
  });
}
