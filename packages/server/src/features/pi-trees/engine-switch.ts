/**
 * Which engine runs a tree (option1-rewrite.md R4, Phase 3). A project's setting picks the engine
 * for trees created after it changes; a tree keeps the engine it was created on (the `trees` table
 * refuses an engine update). Durable thread ids are decimal and pi node ids start with `pt_`, so a
 * thread's engine follows from its id and, for pi nodes, its tree's row.
 */
import {
  DEFAULT_NEW_TREE_ENGINE,
  type NewTreeEngine,
  NewTreeEngineSchema,
  type TreeEngine,
} from "@pi-canopy/shared/engine/tree-engine";
import { z } from "zod";
import type { Store } from "@/features/store/open-store";
import { isPiThreadId } from "./ids";
import type { TreeRows } from "./tree-rows";

export class EngineSwitch {
  constructor(
    private readonly store: Store,
    private readonly trees: TreeRows,
    private readonly now: () => number,
    /** The engine of a project with no setting. */
    private readonly fallback: NewTreeEngine = DEFAULT_NEW_TREE_ENGINE,
  ) {}

  /** The engine the project's next tree runs on. */
  forNewTrees(projectId: string): NewTreeEngine {
    const row = this.store.db
      .prepare("SELECT engine FROM project_engines WHERE project_id = ?")
      .get(projectId);
    if (row === undefined) return this.fallback;
    return z.object({ engine: NewTreeEngineSchema }).parse(row).engine;
  }

  /** Changes the engine for trees created from now on; existing trees keep theirs. */
  setForNewTrees(projectId: string, engine: NewTreeEngine): void {
    this.store.transaction((tx) => {
      tx.db
        .prepare(
          `INSERT INTO project_engines (project_id, engine, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (project_id) DO UPDATE SET engine = excluded.engine,
             updated_at = excluded.updated_at`,
        )
        .run(projectId, engine, this.now());
      tx.changed({ table: "project_engines", key: projectId, op: "update" });
    });
  }

  /**
   * The engine running a thread: `durable` for a Durable thread id, the tree's engine for a pi
   * node, undefined for a `pt_` id with no node row.
   */
  ofThread(threadId: string): TreeEngine | undefined {
    if (!isPiThreadId(threadId)) return "durable";
    const node = this.trees.node(threadId);
    return node === undefined ? undefined : this.trees.tree(node.treeId)?.engine;
  }
}
