// Fixture: reports `ctx.sessionManager.getSessionId()` from session_start and from a tool, the way
// pi-agent-browser derives its per-root browser name (`pi-root-<sha256(id)>`).
export default function sessionId(pi) {
  let started = "none";
  pi.on("session_start", (_event, ctx) => {
    started = ctx.sessionManager.getSessionId();
  });
  pi.registerTool({
    name: "fixture_session_id",
    label: "Session id",
    description: "Returns the session id seen at session_start and now.",
    parameters: { type: "object", properties: {} },
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const now = ctx.sessionManager.getSessionId();
      return { content: [{ type: "text", text: `start=${started} call=${now}` }] };
    },
  });
}
