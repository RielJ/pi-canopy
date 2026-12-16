import type { DecideOutsideReadRequest } from "@pi-canopy/shared/contract/threads/message-requests";
import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/contract/threads/outside-read";
import type { ToolCallView } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { mockContractRoute, mockError } from "./mock-route";
import { assistantRow, finishedCall, textPart, toolCall, userRow } from "./row-builder";
import { threadView, type ThreadView } from "./thread-fixtures";

export type OutsideReadCall = DecideOutsideReadRequest & { threadId: string };

/**
 * A `read` call that got an outside-read request back. Until CP3b the web reads the request from
 * the call's arguments (`outsideReadRequest`), so they carry `kind` and `dir` next to `path`.
 */
function requestCall(callId: string, path: string, dir: string): ToolCallView {
  return finishedCall(
    toolCall({
      id: callId,
      name: "read",
      args: { kind: OUTSIDE_READ_REQUEST_KIND, path, dir },
    }),
    {
      text: `${path} is outside the repo. The user sees a request to allow reading ${dir}. Stop here.`,
    },
  );
}

/**
 * Dev mock (`?outside-read` on any page): `root-docs` becomes a discuss chat with one allowed
 * request and one still waiting, with a long path, to judge the card at 390 px.
 */
export function outsideReadTranscripts(): Record<string, ThreadView> {
  const sdk = "/Users/dev/code/payments-sdk";
  const deep =
    "/Users/dev/code/billing-service/node_modules/@acme/payments-sdk-internal/dist/esm/transport/retry";
  return {
    "root-docs": threadView({
      entries: [
        userRow({
          seq: 1,
          text: "How does the payments SDK retry a failed charge? It lives next to this repo.",
        }),
        assistantRow({
          seq: 2,
          parts: [requestCall("read-sdk", `${sdk}/src/client.ts`, sdk)],
          turnEnd: true,
        }),
        userRow({ seq: 4, text: `Allowed reading ${sdk}.` }),
        assistantRow({
          seq: 5,
          parts: [
            textPart(
              "`client.ts` hands retries to the transport layer. The built copy in billing-service may differ, so I want to compare it.",
            ),
            requestCall("read-built", `${deep}/backoff-policy.js`, deep),
          ],
          turnEnd: true,
        }),
      ],
    }),
  };
}

/**
 * POST /threads/:id/outside-reads. Like the server, the decision goes out as a user message
 * (`Allowed reading <dir>.` or `Denied reading <dir>.`), so the card turns into its one-line
 * outcome when the entry arrives. A replayed `requestId` sends nothing new. The mock keeps no
 * grants: nothing in mock mode reads them.
 */
export function outsideReadHandlers({
  calls,
  views,
  wait,
  broadcast,
}: {
  /** Every valid request, in order, replays included. */
  calls: OutsideReadCall[];
  views: Record<string, ThreadView>;
  wait: () => Promise<void>;
  broadcast: (threadId: string, frame: unknown) => void;
}) {
  return [
    mockContractRoute("decideOutsideRead", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      const replay = calls.some(
        (call) => call.threadId === threadId && call.requestId === body.requestId,
      );
      calls.push({ ...body, threadId });
      if (replay) return { ok: true };
      const view = views[threadId];
      if (view === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread" });
      }
      const seq = Math.max(0, ...view.rows.map((row) => row.seq)) + 1;
      const text = `${body.decision === "allow" ? "Allowed" : "Denied"} reading ${body.dir}.`;
      const user = userRow({ seq, text });
      views[threadId] = { ...view, rows: [...view.rows, user] };
      broadcast(threadId, { type: "thread.rows", id: threadId, upsert: [user], remove: [] });
      return { ok: true };
    }),
  ];
}
