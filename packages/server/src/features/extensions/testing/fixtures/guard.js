// Fixture: a guard that asks `ctx.ui.confirm` before every call (FR-E6 resolves it as denied).
export default function guard(pi) {
  pi.on("tool_call", async (event, ctx) => {
    const ok = await ctx.ui.confirm("Allow?", `Run ${event.toolName}?`);
    return ok ? undefined : { block: true, reason: "guard denied" };
  });
}
