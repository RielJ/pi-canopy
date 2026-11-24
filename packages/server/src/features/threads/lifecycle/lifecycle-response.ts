/** The lifecycle routes' result-to-response mapper, shared by the fork-group routes. */
import type { AckResponse } from "@pi-canopy/shared/api/endpoints";
import { apiErrorResponse } from "@/app/errors";
import type { LifecycleResult } from "./lifecycle-service";

/** A lifecycle result as a response: 200 `{ ok: true }` for a change or a retried request. */
export function lifecycleResponse(result: LifecycleResult): Response {
  switch (result.kind) {
    case "changed":
    case "unchanged":
      return Response.json({ ok: true } satisfies AckResponse);
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
    case "conflict":
      return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}
