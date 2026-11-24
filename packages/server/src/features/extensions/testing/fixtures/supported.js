// Fixture: one stateful tool plus a `tool_call` guard. Mapped APIs only (FR-E3 "supported").
export default function supported(pi) {
  let count = 0;
  pi.registerTool({
    name: "fixture_count",
    label: "Count",
    description: "Returns how many times this instance was called.",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    async execute(_id, params) {
      count += 1;
      return { content: [{ type: "text", text: `count=${count} text=${params.text ?? ""}` }] };
    },
  });
  pi.on("tool_call", (event) =>
    event.input.text === "forbidden" ? { block: true, reason: "fixture says no" } : undefined,
  );
}
