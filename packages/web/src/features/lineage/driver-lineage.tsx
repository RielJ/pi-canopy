import type { DriverState } from "@pi-canopy/shared/contract/grow/grow";
import { Link } from "@tanstack/react-router";
import { LINK } from "./link-style";

/**
 * FR-I2: an Improve driver is a standalone discussion, so it has no Ancestors, Siblings or Waits
 * on. Before Launch it says so; after, it links to the feature root's graph, or to each tree's.
 */
export function DriverLineage({ driver }: { driver: DriverState }) {
  const featureRootId = driver.featureRootId;
  return (
    <section aria-label="Feature" className="flex flex-col gap-1 px-2 text-small">
      {featureRootId === undefined ? (
        <p className="text-muted-foreground">Not launched yet</p>
      ) : driver.trees !== undefined && driver.trees.length > 1 ? (
        // Multi-tree Grow FR-V2: one link per tree, oldest first.
        <ul className="flex flex-col gap-1">
          {driver.trees.map((tree) => (
            <li key={tree.rootId}>
              <Link
                from="/p/$projectId"
                to="/p/$projectId/r/$rootId"
                params={{ rootId: tree.rootId }}
                className={LINK}
              >
                Open {tree.title} in Canopy
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Link
          from="/p/$projectId"
          to="/p/$projectId/r/$rootId"
          params={{ rootId: featureRootId }}
          className={LINK}
        >
          Open the feature in Canopy
        </Link>
      )}
    </section>
  );
}
