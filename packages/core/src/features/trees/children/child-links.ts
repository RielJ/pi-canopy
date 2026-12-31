/**
 * What a model says about the places and waits of new children, in the form a split card stores: it
 * names agents of the same list by index, so they can be renamed and removed in the card.
 */
import type { SplitAgent } from "@pi-canopy/shared/cards/split";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { idAndTitle, nodeByRef } from "../messages/node-texts";
import type { ThreadRecord } from "../records/thread-records";
import type { ProposedChild } from "./child-args";
import { isOpen } from "./child-state";
import type { Found, Subtree } from "./subtree";

type Target =
  | { readonly kind: "new"; readonly index: number; readonly title: string }
  | { readonly kind: "node"; readonly node: ThreadRecord };

const refuse = (error: string) => ({ ok: false, error }) as const;

/** Why nothing can be handed over by a node that is over. */
export const tooLateText = (node: ThreadRecord): string =>
  node.lifecycle === "dropped"
    ? `${idAndTitle(node)} is dropped, so it hands nothing over.`
    : `${idAndTitle(node)} is done, so it hands nothing over. Wait until it is \`done\` instead: ` +
      "its report then comes along.";

/** One wait per node: of two, the longer one would get lost. */
export const twiceText = (name: string): string =>
  `\`waitsFor\` names ${name} twice. Name it once, with everything you need from it in \`need\`. ` +
  "If any of that is only there when the node is done, leave `until` out.";

export function linkChildren(
  { editor, members, find }: Subtree,
  children: readonly ProposedChild[],
): Found<readonly SplitAgent[]> {
  /** An ID first, then a title: of this call, of the editor's children, of the whole tree. */
  const targetOf = (ref: string): Target | undefined => {
    const byRef = nodeByRef(members, ref);
    if (byRef !== undefined) return { kind: "node", node: byRef };
    const index = children.findIndex((child) => child.title === ref);
    if (index !== -1) return { kind: "new", index, title: ref };
    const node = find(ref);
    return node === undefined ? undefined : { kind: "node", node };
  };

  /** What the card shows and the answer finds the node by. */
  const nameOf = (target: Target): string => {
    if (target.kind === "new") return target.title;
    const { title, label } = target.node;
    const found = targetOf(title);
    return found?.kind === "node" && found.node.id === target.node.id ? title : label;
  };

  const linked: SplitAgent[] = [];
  for (const [index, child] of children.entries()) {
    const { after, independent, before, waitsFor = [], ...agent } = child;
    const places = [after !== undefined, independent === true, before !== undefined];
    if (places.filter(Boolean).length > 1) {
      return refuse(
        `"${child.title}": give only one of \`after\`, \`before\` and \`independent\`.`,
      );
    }

    const waits: Target[] = [];
    for (const ref of [...(after === undefined ? [] : [after]), ...waitsFor.map((w) => w.node)]) {
      const target = targetOf(ref);
      if (target === undefined) {
        return refuse(
          `"${child.title}": no node is "${ref}". Use an ID from list_nodes, or the exact title ` +
            "of a child in this call.",
        );
      }
      if (target.kind === "new" && target.index === index) {
        return refuse(`"${child.title}" cannot wait on itself.`);
      }
      if (ref === after && target.kind === "node" && target.node.parentId !== editor.id) {
        return refuse(
          `"${child.title}" can only come after a child of yours, and ${idAndTitle(target.node)} ` +
            "is not one. To wait for it, name it in `waitsFor`.",
        );
      }
      if (ref === after && target.kind === "node" && target.node.lifecycle === "dropped") {
        return refuse(
          `"${child.title}": ${idAndTitle(target.node)} is dropped, so nothing can come after it.`,
        );
      }
      waits.push(target);
    }
    const named = new Set<ThreadId | number>();
    for (const { node: ref, until } of waitsFor) {
      const target = targetOf(ref);
      if (target === undefined) continue;
      const key = target.kind === "new" ? target.index : target.node.id;
      if (named.has(key)) {
        const name = target.kind === "new" ? `"${target.title}"` : idAndTitle(target.node);
        return refuse(`"${child.title}": ${twiceText(name)}`);
      }
      named.add(key);
      if (until === "handed_over" && target.kind === "node" && !isOpen(target.node)) {
        return refuse(`"${child.title}": ${tooLateText(target.node)}`);
      }
    }
    const target = before === undefined ? undefined : targetOf(before);
    if (before !== undefined && target?.kind !== "node") {
      return refuse(`"${child.title}": \`before\` takes one of your earlier children.`);
    }

    const inCall = [...new Set(waits.flatMap((each) => (each.kind === "new" ? each.index : [])))];
    const earlier = [...new Set(waits.filter((each) => each.kind === "node").map(nameOf))];
    const needs = waitsFor.flatMap(({ node, need, until }) => {
      const waited = targetOf(node);
      if (waited === undefined) return [];
      const entry = { node: nameOf(waited), need };
      return [until === "handed_over" ? { ...entry, until } : entry];
    });
    const [first] = waits;
    linked.push({
      ...agent,
      ...(inCall.length === 0 ? {} : { dependsOn: inCall }),
      ...(earlier.length === 0 ? {} : { dependsOnTitles: earlier }),
      ...(after === undefined || first === undefined ? {} : { after: nameOf(first) }),
      ...(independent === true ? { independent } : {}),
      ...(target === undefined ? {} : { before: nameOf(target) }),
      ...(needs.length === 0 ? {} : { needs }),
    });
  }
  return { ok: true, value: linked };
}

/**
 * Asks where the children that name no place belong, once the editor has other children or the
 * child waits for something. Alone in a first call, a child is independent.
 */
export function askPlace(
  hasChildren: boolean,
  children: readonly ProposedChild[],
): string | undefined {
  const loose = children.filter(
    ({ after, independent, before, waitsFor = [] }) =>
      after === undefined &&
      before === undefined &&
      independent !== true &&
      (hasChildren || waitsFor.length > 0),
  );
  if (loose.length === 0) return undefined;
  return (
    `Say where ${loose.map(({ title }) => `"${title}"`).join(", ")} ` +
    `${loose.length === 1 ? "belongs" : "belong"}: \`after\` with the node whose work it goes on ` +
    "from, `before` with the node it goes in front of, or `independent: true` when it is new work."
  );
}
