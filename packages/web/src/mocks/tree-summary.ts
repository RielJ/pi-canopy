import type { RootSummary } from "@pi-canopy/shared/api/views";
import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";
import { allCapabilities } from "./thread-fixtures";

/**
 * The contract's `TreeSummary` of a mock root: the fixtures still hold `RootSummary`s, which carry
 * the same fields except the harness block (`archived` moved into `tree`) and `statusCounts`.
 */
export function treeSummaryOf(root: RootSummary): TreeSummary {
  return {
    id: root.id,
    title: root.title,
    ...(root.projectId === undefined ? {} : { projectId: root.projectId }),
    tree:
      root.archived === true
        ? { archived: true }
        : { archived: false, harness: "pi", capabilities: allCapabilities() },
    repo: root.repo,
    ...(root.baseShortSha === undefined ? {} : { baseShortSha: root.baseShortSha }),
    createdAt: root.createdAt,
    lastActivityAt: root.lastActivityAt,
    threadCount: root.threadCount,
    ...(root.system === undefined ? {} : { system: root.system }),
    ...(root.feature === undefined ? {} : { feature: root.feature }),
    ...(root.closed === undefined ? {} : { closed: root.closed }),
  };
}
