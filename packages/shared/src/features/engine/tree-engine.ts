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

/** A project with no setting starts new trees on Durable until the cutover. */
export const DEFAULT_NEW_TREE_ENGINE: NewTreeEngine = "durable";
