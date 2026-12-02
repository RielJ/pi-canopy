// Fixture: before_provider_request, message_end and agent_end handlers. They record what they saw on
// globalThis for the test; message_end also returns a replacement, which the server cannot apply.
export default function events(pi) {
  const seen = { messageEnd: [], agentEnd: [] };
  globalThis.__canopyEventsSeen = seen;
  pi.on("before_provider_request", (event) => ({ ...event.payload, tagged: true }));
  pi.on("before_provider_request", (event) => ({ ...event.payload, second: event.payload.tagged }));
  pi.on("message_end", (event) => {
    seen.messageEnd.push(event.message.role);
    return { message: event.message };
  });
  pi.on("agent_end", (event) => {
    seen.agentEnd.push(event.messages.map((message) => message.role));
  });
}
