// Fixture: a tool that returns the folder the extension runs in (`ctx.cwd`), as fff indexes it.
export default function cwd(pi) {
  pi.registerTool({
    name: "fixture_cwd",
    label: "Cwd",
    description: "Returns ctx.cwd.",
    parameters: { type: "object", properties: {} },
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      return { content: [{ type: "text", text: ctx.cwd }] };
    },
  });
}
