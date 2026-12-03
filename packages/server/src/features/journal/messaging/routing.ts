/**
 * Tree workflow C5a: pure routing rules for node messages. Which node a `to` names, which asks go
 * to the user whatever their tag, and which ask would close a cycle of waiting nodes. No model call
 * anywhere: the credential check is a pattern match.
 */
import type { AskKind } from "@pi-canopy/shared/journal/journal";
import type { MessageTarget } from "@pi-canopy/shared/journal/messaging";
import type { OpenAskKey } from "./ask-signal";

/** A thread as routing reads it. */
export type RouteNode = {
  readonly id: string;
  readonly title: string;
  readonly rootId: string;
  readonly parentId: string | null;
  /** A tree's HEAD: the roots its tree waits for before it starts (multi-tree Grow FR-W1). */
  readonly waitsOn?: readonly string[];
};

export type RouteView = {
  /** A live (not deleted) thread. */
  thread(id: string): RouteNode | undefined;
  /** The live threads of a tree. */
  members(rootId: string): readonly RouteNode[];
  shortId(id: string): string;
  /** The `owns` of the plan branch that created a thread. */
  ownsOf(id: string): readonly string[];
  /** The node whose journal commit last touched `path`; undefined when none did. */
  lastChangedBy(rootId: string, path: string): Promise<string | undefined>;
  /** Multi-tree Grow FR-X5: the live driver of the tree rooted at `rootId`, if it has one. */
  driverOf(rootId: string): RouteNode | undefined;
  /** The HEADs of `driverId`'s live trees. */
  treesOf(driverId: string): readonly RouteNode[];
  /**
   * Where the tree rooted at `rootId` stands, when it is past building: `done` (its HEAD marked it
   * done, not merged yet), `merged`, or `closed`. `planId`: the plan that launched it.
   */
  endedOf(rootId: string): TreeEnd | undefined;
};

export type TreeEnd = {
  readonly kind: "done" | "merged" | "closed";
  readonly planId?: string;
};

export type Resolved =
  | { readonly kind: "you" }
  | { readonly kind: "node"; readonly id: string }
  | { readonly kind: "unknown"; readonly message: string };

function inside(path: string, owned: string): boolean {
  return path === owned || path.startsWith(`${owned}/`);
}

function normalPath(path: string): string {
  return path.replace(/^\.\//, "").replace(/\/+$/, "");
}

/** The node `target` names, seen from `askerId`. */
export async function resolveTarget(
  view: RouteView,
  askerId: string,
  target: MessageTarget,
): Promise<Resolved> {
  const asker = view.thread(askerId);
  if (asker === undefined) return { kind: "unknown", message: "This thread is not a tree node." };
  const isHead = asker.id === asker.rootId;
  const driver = isHead ? view.driverOf(asker.rootId) : undefined;
  // FR-X2, FR-X3: a driver names its trees' HEADs; a HEAD names the HEADs of its driver's other trees.
  const trees = view.treesOf(askerId);
  const peers =
    driver === undefined
      ? []
      : view.treesOf(driver.id).filter((head) => head.rootId !== asker.rootId);
  const others = [
    ...view.members(asker.rootId).filter((member) => member.id !== askerId),
    ...trees,
    ...peers,
  ];
  if (typeof target !== "string") {
    const path = normalPath(target.ownerOf);
    const owner = others.find((member) =>
      view.ownsOf(member.id).some((owned) => inside(path, normalPath(owned))),
    );
    if (owner !== undefined) return { kind: "node", id: owner.id };
    const changed = await view.lastChangedBy(asker.rootId, path);
    if (changed !== undefined && changed !== askerId && view.thread(changed) !== undefined) {
      return { kind: "node", id: changed };
    }
    return {
      kind: "unknown",
      message: `No node owns or changed ${path}. Ask "parent" instead.`,
    };
  }
  const name = target.trim();
  const lower = name.toLowerCase();
  if (lower === "you" || lower === "user") return { kind: "you" };
  if (lower === "driver") {
    // FR-X1: only a HEAD reaches its driver; a node inside the tree goes through its parents.
    if (!isHead) {
      return { kind: "unknown", message: 'Only a HEAD reaches the driver. Ask "parent" instead.' };
    }
    if (driver === undefined) return { kind: "unknown", message: "This tree has no driver." };
    return { kind: "node", id: driver.id };
  }
  if (lower === "parent") {
    return asker.parentId === null || view.thread(asker.parentId) === undefined
      ? { kind: "you" }
      : { kind: "node", id: asker.parentId };
  }
  const bare = name.replace(/^thread:/, "");
  const byId = others.find((member) => member.id === bare || view.shortId(member.id) === bare);
  if (byId !== undefined) return reachable(view, trees, byId);
  const byTitle = others.filter((member) => member.title.toLowerCase() === lower);
  if (byTitle.length === 1 && byTitle[0] !== undefined) return reachable(view, trees, byTitle[0]);
  if (byTitle.length > 1) {
    const ids = byTitle.map((member) => `thread:${view.shortId(member.id)}`).join(", ");
    return { kind: "unknown", message: `"${name}" names several nodes (${ids}). Use an id.` };
  }
  return {
    kind: "unknown",
    message: `No node "${name}" in this tree. Use an id or title from the roster in your context.`,
  };
}

/**
 * FR-X2: a driver's message to a merged or closed tree is refused, since nothing there acts on it.
 * Every other match resolves.
 */
function reachable(view: RouteView, trees: readonly RouteNode[], node: RouteNode): Resolved {
  if (!trees.some((head) => head.id === node.id)) return { kind: "node", id: node.id };
  const end = view.endedOf(node.rootId);
  if (end === undefined || end.kind === "done") return { kind: "node", id: node.id };
  const after = end.planId === undefined ? "" : ` with after: ["${end.planId}"]`;
  return {
    kind: "unknown",
    message: `"${node.title}" is ${end.kind}. Propose a new tree${after}.`,
  };
}

/** Kinds that always go to the user. */
const USER_KINDS: ReadonlySet<AskKind> = new Set(["product", "secret", "permission"]);

const CREDENTIAL =
  /\b(api[ _-]?keys?|access[ _-]?keys?|(?:api|auth|access|bearer|refresh|github|npm)[ _-]?tokens?|passwords?|passphrases?|credentials?|secrets?|private[ _-]?keys?|ssh[ _-]?keys?|oauth|auth\.json|\.env)\b/i;
const OUTSIDE_REPO =
  /(^|[\s"'`(])(~\/|\/(Users|home|etc|var|opt|root)\/)|\boutside (the|this) (repo|repository)\b|\bsudo\b/i;

/**
 * Why an ask goes to the user whatever its `to`: its kind, or a question that asks for a
 * credential or for access outside the repository. Undefined when it may go to a node.
 */
export function userOnlyReason(kind: AskKind, question: string): string | undefined {
  if (USER_KINDS.has(kind)) return `${kind} questions go to the user`;
  if (CREDENTIAL.test(question)) return "it asks about a credential";
  if (OUTSIDE_REPO.test(question)) return "it asks about access outside the repository";
  return undefined;
}

/**
 * The open ask that an ask from `askerId` to `recipientId` would close a cycle with: the ask, on
 * the chain of waits that starts at the recipient, which waits on the asker. Undefined when the
 * new ask closes no cycle.
 */
export function cycleWith(
  open: readonly OpenAskKey[],
  askerId: string,
  recipientId: string,
): OpenAskKey | undefined {
  const byAsker = new Map(open.map((ask) => [ask.from, ask]));
  const seen = new Set<string>();
  for (let ask = byAsker.get(recipientId); ask !== undefined; ask = byAsker.get(ask.to)) {
    if (ask.to === askerId) return ask;
    if (seen.has(ask.from)) return undefined;
    seen.add(ask.from);
  }
  return undefined;
}

/** True when an answer asks a question back: a reply cannot. */
export function asksBack(answer: string): boolean {
  return /\?\s*$/.test(answer.trim());
}
