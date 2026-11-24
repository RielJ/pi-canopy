import {
  type DependencyThread,
  type DependsOnCheck,
  type DependsOnError,
  formatDependsOnError,
  validateDependsOn,
} from "@pi-canopy/shared/threads/dependencies";
import type { ThreadProjection } from "./views/projection";

/** The live threads as the dependency check sees them. */
function dependencyThreads(projection: Pick<ThreadProjection, "threads">): DependencyThread[] {
  return projection
    .threads()
    .flatMap(({ id, doc }) =>
      doc.deletedAt === undefined
        ? [{ id, rootId: doc.rootId, parentId: doc.parentId, dependsOn: doc.dependsOn }]
        : [],
    );
}

/** Whether `thread` may depend on `dependsOn` (FR-11), judged against the projection now. */
export function checkDependsOn(input: {
  projection: Pick<ThreadProjection, "threads">;
  thread: { readonly id: string; readonly rootId: string };
  dependsOn: readonly string[];
}): DependsOnCheck {
  return validateDependsOn({
    thread: input.thread,
    dependsOn: input.dependsOn,
    threads: dependencyThreads(input.projection),
  });
}

/** A rejected `dependsOn` as a 400 result: `cycle` for a cycle, `bad_request` for the rest. */
export function dependsOnRejection(error: DependsOnError): {
  readonly kind: "cycle" | "bad_request";
  readonly message: string;
} {
  return {
    kind: error.kind === "cycle" ? "cycle" : "bad_request",
    message: formatDependsOnError(error),
  };
}
