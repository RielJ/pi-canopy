// Fixture: a pi package's extension entry.
export default function pkg(pi) {
  pi.on("before_agent_start", () => ({ systemPrompt: undefined }));
}
