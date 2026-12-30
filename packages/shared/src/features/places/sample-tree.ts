/**
 * One tree for the tests of every view: the graph and `list_nodes` must both show `drawn`. It has a
 * wait on a deeper node, a wait across leads, a node beside a lead's own nodes and one inside it.
 */

export type SampleNode = {
  readonly id: string;
  readonly parentId: string | null;
  readonly afterId: string | null;
  readonly dependsOn: readonly string[];
};

const node = (
  id: string,
  { parentId = "head", afterId = null, waits = [] }: Partial<SampleNode> & { waits?: string[] },
): SampleNode => ({
  id,
  parentId,
  afterId,
  dependsOn: [...(afterId === null ? [] : [afterId]), ...waits],
});

export const SAMPLE_TREE: readonly SampleNode[] = [
  node("head", { parentId: null }),
  node("a", {}),
  node("b", { afterId: "a" }),
  node("waits", { waits: ["b"] }),
  node("a1", { parentId: "a" }),
  node("a2", { parentId: "a", afterId: "a1", waits: ["waits"] }),
  node("last", { afterId: "waits" }),
];

/** Below which node each one is, and in which row. */
export const SAMPLE_DRAWN: readonly {
  readonly id: string;
  readonly above: string;
  readonly row: number;
}[] = [
  { id: "a", above: "head", row: 1 },
  { id: "b", above: "a", row: 2 },
  { id: "waits", above: "head", row: 3 },
  { id: "a1", above: "a", row: 2 },
  { id: "a2", above: "a1", row: 4 },
  { id: "last", above: "waits", row: 4 },
];
