/**
 * Tree workflow K7: whether an event bound for the HEAD of a HEAD-led tree wakes it now or waits
 * for the tree-done input. A rule set, not a debounce: roll-ups land minutes apart, so a short
 * debounce would rarely merge any.
 *
 * - Wake now: a question routed to the HEAD, a node its parent could not resolve, a tree edit,
 *   a message from you, and tree done.
 * - Queue: roll-ups and settles where every node passed. The tree-done input carries them, so a
 *   clean tree costs the HEAD one turn.
 */
export type HeadEvent =
  | "question"
  | "unresolved_node"
  | "tree_edit"
  | "user_message"
  | "tree_done"
  | "roll_up"
  | "passed_settle";

export function headWake(event: HeadEvent): "now" | "queue" {
  switch (event) {
    case "question":
    case "unresolved_node":
    case "tree_edit":
    case "user_message":
    case "tree_done":
      return "now";
    case "roll_up":
    case "passed_settle":
      return "queue";
  }
}
