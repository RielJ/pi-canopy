import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { useGraphNode, useGraphState } from "@/features/sync/sync-provider";
import { matchesFilter } from "../filter/filter";
import { cardFacts, waitingOnIds } from "./card-facts";
import { useCardTask } from "./card-task";
import { useGraphContext, useNodeEmphasis } from "./graph-context";
import { arrowDirection } from "./graph-nav";
import { HeadPreviewTab } from "./head-preview-tab";
import { NodeMenu } from "./node-menu";
import { nodeTag, ThreadCard, unblocksCount } from "./thread-card";
import { TreeWaitChip } from "./tree-wait-chip";

/** React Flow node: carries no data; the card reads its own thread from the graph store by id. */
export type ThreadFlowNode = Node<Record<string, never>, "thread">;

/** Handles stay in the DOM for edge anchoring but are invisible and not connectable. */
const HANDLE_CLASS = "!pointer-events-none !opacity-0";

export function ThreadNode({ id }: NodeProps<ThreadFlowNode>) {
  const { graph, view, highlight, open, href, move } = useGraphContext();
  const node = useGraphNode(graph, id);
  const filter = useStore(view, (s) => s.filter);
  const emphasis = useNodeEmphasis(view, id, node === undefined || matchesFilter(node, filter));
  const active = useStore(view, (s) => s.activeId === id);
  const focused = useStore(view, (s) => s.focusId === id);
  const blocking = useStore(view, (s) => s.blocking?.has(id) === true);
  const dependedOn = useStore(view, (s) => s.dependedOn?.has(id) === true);
  const focusPending = useStore(view, (s) => s.activeId === id && s.focusPending);
  const task = useCardTask(node?.taskId);
  // Primitive selections, so a patch that leaves them equal does not re-render the card.
  // `#3 Parser, #5 Lexer`: the tag other cards show, then the title.
  const waitingOn = useGraphState(graph, (s) =>
    waitingOnIds(s, id)
      .flatMap((other) => {
        const blocker = s.nodes.get(other);
        if (blocker === undefined) return [];
        const tag = nodeTag(blocker);
        return [tag === undefined ? blocker.title : `${tag} ${blocker.title}`];
      })
      .join(", "),
  );
  const needsYou = useGraphState(graph, (s) => cardFacts(s, id).needsYou);
  const unblocksIds = useGraphState(graph, (s) =>
    cardFacts(s, id)
      .unblocks.map((other) => {
        const unblocked = s.nodes.get(other);
        return (unblocked === undefined ? undefined : nodeTag(unblocked)) ?? other;
      })
      .join(", "),
  );
  const waitSettled = useGraphState(graph, (s) => cardFacts(s, id).waitSettled);
  const waitTotal = useGraphState(graph, (s) => cardFacts(s, id).waitTotal);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // An arrow key made this card active: focus it as soon as it is on screen (it may mount late
  // under `onlyRenderVisibleElements` while the viewport pans to it).
  useEffect(() => {
    if (!focusPending) return;
    buttonRef.current?.focus({ preventScroll: true });
    view.setState({ focusPending: false });
  }, [focusPending, view]);

  if (node === undefined) return null;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const direction = arrowDirection(event.key);
    if (direction === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    move(id, direction);
  };

  return (
    <>
      <Handle
        type="target"
        position={Position.Top}
        isConnectable={false}
        className={HANDLE_CLASS}
      />
      {node.waitsFor === undefined ? null : <TreeWaitChip wait={node.waitsFor} />}
      {/* A HEAD runs its merged state as a preview: Run, the link, Stop (preview-spec). */}
      {node.kind === "head" && !node.archived ? (
        <HeadPreviewTab threadId={id} emphasis={emphasis} />
      ) : null}
      <NodeMenu node={node} onOpen={() => open(id)} href={() => href(id)}>
        <ThreadCard
          node={node}
          task={task}
          waitingOn={waitingOn}
          wait={waitTotal === 0 ? undefined : { settled: waitSettled, total: waitTotal }}
          needsYou={needsYou}
          // A task's own count can differ from the graph's: name the IDs only when they match it.
          unblocksIds={
            unblocksIds.split(", ").length === unblocksCount(node, task) ? unblocksIds : ""
          }
          emphasis={emphasis}
          tabbable={active}
          focused={focused}
          blocking={blocking}
          dependedOn={dependedOn}
          buttonRef={buttonRef}
          onOpen={() => open(id)}
          onKeyDown={onKeyDown}
          onHighlight={(on) => highlight(on ? id : null)}
        />
      </NodeMenu>
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className={HANDLE_CLASS}
      />
    </>
  );
}
