/**
 * Tree-roles FR-T6: every tool whose gate depends on role starts its description with the roles
 * that may call it, so a model that sees the tool through a stale selection knows not to call it.
 * The prefixes match `agentFor`'s role → extension map in `./agent-for`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FEATURES = join(import.meta.dirname, "..");

const TREE_LEADS = "HEAD and sub-heads only:";
const HEAD = "HEADs only:";
const DRIVERS = "Drivers only:";
const FEATURE_BUILDS = "Feature Build nodes only:";

/** Each role-gated tool: the file that registers it, and its required description prefix. */
const GATED: readonly {
  readonly constant: string;
  readonly file: string;
  readonly prefix: string;
}[] = [
  {
    constant: "LIST_NODES_TOOL_NAME",
    file: "threads/tree-edit/tree-edit-tools.ts",
    prefix: TREE_LEADS,
  },
  {
    constant: "REMOVE_NODE_TOOL_NAME",
    file: "threads/tree-edit/tree-edit-tools.ts",
    prefix: TREE_LEADS,
  },
  {
    constant: "MOVE_NODE_TOOL_NAME",
    file: "threads/tree-edit/tree-edit-tools.ts",
    prefix: TREE_LEADS,
  },
  {
    constant: "UPDATE_NODE_TOOL_NAME",
    file: "threads/tree-edit/tree-edit-tools.ts",
    prefix: TREE_LEADS,
  },
  {
    constant: "REOPEN_CHILD_TOOL_NAME",
    file: "threads/lifecycle/reopen-child-tool.ts",
    prefix: TREE_LEADS,
  },
  { constant: "ROLL_UP_TOOL_NAME", file: "threads/lifecycle/roll-up-tool.ts", prefix: TREE_LEADS },
  { constant: "MERGE_FEATURE_TOOL_NAME", file: "feature-roots/merge/feature.ts", prefix: HEAD },
  { constant: "MARK_FEATURE_DONE_TOOL_NAME", file: "feature-roots/merge/feature.ts", prefix: HEAD },
  { constant: "CLEANUP_FEATURE_TOOL_NAME", file: "feature-roots/merge/feature.ts", prefix: HEAD },
  { constant: "LAUNCH_PLAN_TOOL_NAME", file: "improve/driver/driver-tools.ts", prefix: DRIVERS },
  {
    constant: "PROPOSE_COMPLETE_TOOL_NAME",
    file: "improve/driver/driver-tools.ts",
    prefix: DRIVERS,
  },
  {
    constant: "TREE_SYNC_TOOL_NAME",
    file: "feature-roots/merge/tree-sync-tool.ts",
    prefix: FEATURE_BUILDS,
  },
];

/** The first string literal of the `description` after `name: <constant>,`. */
function descriptionOf(source: string, constant: string): string | undefined {
  const at = source.indexOf(`name: ${constant},`);
  if (at === -1) return undefined;
  const match = /description:\s*(["`])((?:\\.|(?!\1).)*)\1/s.exec(source.slice(at));
  return match?.[2];
}

describe("role-gated tool descriptions (tree-roles FR-T6)", () => {
  it.each(GATED)(
    "$constant starts with the roles that may call it",
    ({ constant, file, prefix }) => {
      const description = descriptionOf(readFileSync(join(FEATURES, file), "utf8"), constant);
      expect({ constant, description: description?.slice(0, prefix.length) }).toEqual({
        constant,
        description: prefix,
      });
    },
  );
});
