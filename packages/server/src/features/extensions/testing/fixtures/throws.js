// Fixture: a `tool_call` hook that throws (FR-E10 disables it for the thread).
export default function throws(pi) {
  pi.on("tool_call", () => {
    throw new Error("fixture hook failed");
  });
}
