/** What a node that did not move into its own worktree means for the request that asked for it. */
import { ApiRouteError, unsupported } from "@/app/errors";
import { conflict, notFound } from "../cards/answer-card";
import type { MoveFailure } from "./start-editing";

export function moveError(failure: MoveFailure): ApiRouteError {
  switch (failure.kind) {
    case "unsupported":
      return unsupported({ capability: "fork", message: failure.reason });
    case "not_discuss":
      return conflict("Only an open discuss node can go to build. A Grow driver only plans.");
    case "session_busy":
      return conflict(
        "This node is still running. Stop it first, or wait until its turn and background work end.",
      );
    case "settings_refused":
      return conflict(failure.message);
    case "no_thread":
      return notFound(failure.message);
    case "harness_unavailable":
      return new ApiRouteError({ status: 503, code: failure.kind, message: failure.message });
    case "session_gone":
    case "worktree_failed":
    case "unknown_entry":
      return new ApiRouteError({ status: 500, code: "internal", message: failure.message });
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}
