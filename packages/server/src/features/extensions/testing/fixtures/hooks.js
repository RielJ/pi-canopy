// Fixture: `before_agent_start` and `context` hooks plus skipped APIs (FR-E5, FR-E6).
export default function hooks(pi) {
  pi.registerCommand("fixture", { description: "Skipped on the server.", handler: async () => {} });
  pi.on("before_agent_start", (event) => ({
    systemPrompt: `${event.systemPrompt}\n\nFIXTURE RULES`,
  }));
  pi.on("context", (event, ctx) => {
    ctx.ui.notify("context ran", "info");
    ctx.ui.notify("context ran again", "info");
    return {
      messages: [...event.messages, { role: "user", content: "FIXTURE NOTE", timestamp: 0 }],
    };
  });
}
