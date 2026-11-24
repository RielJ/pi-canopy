// Fixture: a `session_shutdown` handler that waits on `globalThis.__shutdownGate` (a promise the
// test resolves). Events go to `globalThis.__lifecycleEvents`, like `lifecycle.js`.
function record(event) {
  const events = (globalThis.__lifecycleEvents ??= []);
  events.push(event);
}

export default function slowShutdown(pi) {
  pi.on("session_start", () => record("start"));
  pi.on("session_shutdown", async () => {
    record("shutdown begin");
    await globalThis.__shutdownGate;
    record("shutdown end");
  });
}
