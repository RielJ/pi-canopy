// @ts-nocheck CP3a-2d: convert to contract rows
import {
  OUTSIDE_READ_REQUEST_KIND,
  type DecideOutsideReadRequest,
} from "@pi-canopy/shared/api/endpoints";
import { z } from "zod";
import { mockError, mockRoute } from "./mock-route";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "./thread-fixtures";

const ViewSchema = z.looseObject({ entries: z.array(z.looseObject({ id: z.number() })) });

export type OutsideReadCall = DecideOutsideReadRequest & { threadId: string };

/** A `read` call whose result is an outside-read request, as the server stores it. */
function requestEntries(id: number, callId: string, path: string, dir: string) {
  return [
    assistantEntry(
      id,
      assistantMessage({
        content: [{ type: "toolCall", id: callId, name: "read", arguments: { path } }],
        stopReason: "toolUse",
      }),
    ),
    toolResultEntry(id + 1, {
      toolCallId: callId,
      toolName: "read",
      text: `${path} is outside the repo. The user sees a request to allow reading ${dir}. Stop here.`,
      details: { kind: OUTSIDE_READ_REQUEST_KIND, path, dir },
    }),
  ];
}

/**
 * Dev mock (`?outside-read` on any page): `root-docs` becomes a discuss chat with one allowed
 * request and one still waiting, with a long path, to judge the card at 390 px.
 */
export function outsideReadTranscripts(): Record<string, unknown> {
  const sdk = "/Users/dev/code/payments-sdk";
  const deep =
    "/Users/dev/code/billing-service/node_modules/@acme/payments-sdk-internal/dist/esm/transport/retry";
  return {
    "root-docs": threadView({
      entries: [
        userEntry(
          1,
          "How does the payments SDK retry a failed charge? It lives next to this repo.",
        ),
        ...requestEntries(2, "read-sdk", `${sdk}/src/client.ts`, sdk),
        userEntry(4, `Allowed reading ${sdk}.`),
        assistantEntry(
          5,
          assistantMessage({
            content: [
              {
                type: "text",
                text: "`client.ts` hands retries to the transport layer. The built copy in billing-service may differ, so I want to compare it.",
              },
              {
                type: "toolCall",
                id: "read-built",
                name: "read",
                arguments: { path: `${deep}/backoff-policy.js` },
              },
            ],
            stopReason: "toolUse",
          }),
        ),
        toolResultEntry(6, {
          toolCallId: "read-built",
          toolName: "read",
          text: `${deep}/backoff-policy.js is outside the repo. Stop here.`,
          details: {
            kind: OUTSIDE_READ_REQUEST_KIND,
            path: `${deep}/backoff-policy.js`,
            dir: deep,
          },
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
  views: Record<string, unknown>;
  wait: () => Promise<void>;
  broadcast: (threadId: string, frame: unknown) => void;
}) {
  return [
    mockRoute("decideOutsideRead", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      const replay = calls.some(
        (call) => call.threadId === threadId && call.requestId === body.requestId,
      );
      calls.push({ ...body, threadId });
      if (replay) return { ok: true };
      const view = ViewSchema.safeParse(views[threadId]);
      if (!view.success) {
        return mockError({ status: 404, code: "not_found", message: "No such thread" });
      }
      const { entries } = view.data;
      const id = Math.max(0, ...entries.map((entry) => entry.id)) + 1;
      const text = `${body.decision === "allow" ? "Allowed" : "Denied"} reading ${body.dir}.`;
      const user = userEntry(id, text);
      views[threadId] = { ...view.data, entries: [...entries, user] };
      broadcast(threadId, {
        type: "thread.ops",
        id: threadId,
        ops: [["p", ["entries"], entries.length, 0, [user]]],
      });
      return { ok: true };
    }),
  ];
}
