// Fixture: a session_before_compact handler shaped like the memory extension's. It finds a model in
// ctx.modelRegistry, runs one request on it, and records what it saw on globalThis for the test.
// The compaction instructions pick its answer: "cancel", "summary", or anything else to observe.
export default function compact(pi) {
  pi.on("session_before_compact", async (event, ctx) => {
    const model = ctx.modelRegistry.find("faux", "faux-1");
    const response = await ctx.modelRegistry.complete(model, {
      messages: [{ role: "user", content: [{ type: "text", text: "extract" }], timestamp: 0 }],
    });
    globalThis.__canopyCompactSeen = {
      reason: event.reason,
      willRetry: event.willRetry,
      firstKeptEntryId: event.preparation.firstKeptEntryId,
      summarized: event.preparation.messagesToSummarize.map((message) => message.role),
      tokensBefore: event.preparation.tokensBefore,
      read: [...event.preparation.fileOps.read],
      aborted: event.signal.aborted,
      completed: response.content.map((part) => part.text).join(""),
    };
    if (event.customInstructions === "cancel") return { cancel: true };
    if (event.customInstructions === "summary") {
      return {
        compaction: {
          summary: "FIXTURE SUMMARY",
          firstKeptEntryId: event.preparation.firstKeptEntryId,
          tokensBefore: event.preparation.tokensBefore,
        },
      };
    }
    return undefined;
  });
}
