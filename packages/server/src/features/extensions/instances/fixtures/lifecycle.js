// Fixture: module-level state plus session events. If pi's loader cached the module per path, two
// instances would share `count` and `loads`. Events go to `globalThis.__lifecycleEvents` and
// factory runs to `globalThis.__lifecycleLoads`; the tests read both.
let count = 0;
let loads = 0;

function record(event) {
  const events = (globalThis.__lifecycleEvents ??= []);
  events.push(event);
}

export default function lifecycle(pi) {
  loads += 1;
  (globalThis.__lifecycleLoads ??= []).push(loads);
  pi.registerTool({
    name: "lifecycle_count",
    label: "Count",
    description: "Returns how many times this module was called.",
    parameters: { type: "object", properties: {} },
    async execute() {
      count += 1;
      return { content: [{ type: "text", text: `module count=${count}` }] };
    },
  });
  pi.on("session_start", () => record(`start count=${count}`));
  pi.on("session_shutdown", () => record(`shutdown count=${count}`));
}
