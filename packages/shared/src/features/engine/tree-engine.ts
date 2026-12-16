import { z } from "zod";

/**
 * What runs a tree's nodes (option1-rewrite.md R4), fixed when the tree is created:
 * - `durable`: Pi Durable, today's engine.
 * - `pi`: pi sessions in canopy's hosts.
 * - `archive`: a read-only snapshot of an old Durable tree.
 */
export const TreeEngineSchema = z.enum(["durable", "pi", "archive"]);
export type TreeEngine = z.infer<typeof TreeEngineSchema>;

/** The engines a project can start new trees on. */
export const NewTreeEngineSchema = z.enum(["durable", "pi"]);
export type NewTreeEngine = z.infer<typeof NewTreeEngineSchema>;

/**
 * A project with no setting starts new trees on pi (option1-rewrite.md S44). Durable stays
 * selectable per project in Settings for one release.
 */
export const DEFAULT_NEW_TREE_ENGINE: NewTreeEngine = "pi";

/** A pi node's id: `pt_` and a uuid. Durable thread ids are decimal. */
export const PI_NODE_ID_PATTERN = /^pt_[0-9a-f-]{36}$/;

/** True when a thread id names a pi node, so its tree runs on pi. */
export function runsOnPi(threadId: string): boolean {
  return PI_NODE_ID_PATTERN.test(threadId);
}
