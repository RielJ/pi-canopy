/**
 * Tree workflow K10: what a tree has spent, from each member conversation's `pi.usage` ledger.
 *
 * `pi.usage` holds a conversation's own spend (a fork starts empty), so summing every member of
 * the tree counts each request once. Reply forks of Done nodes that are not threads are not
 * members and are not counted.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  type Harness,
  UsageDoc,
  type UsageState,
} from "@earendil-works/pi-durable";

/** The dollar cost recorded in one `pi.usage` ledger: model calls and tool results. */
export function ledgerCost(state: Readonly<UsageState> | undefined): number {
  if (state === undefined) return 0;
  let total = 0;
  for (const bucket of [state.models, state.tools]) {
    for (const usage of Object.values(bucket)) total += usage.cost.total;
  }
  return total;
}

/** Reads one conversation's ledger cost. */
export type ConversationSpend = (conversationId: ConversationId) => Promise<number>;

/** The {@link ConversationSpend} over the harness: attach, read the committed value, detach. */
export function harnessSpend(
  harness: Pick<Harness, "observeDoc">,
  context: Context,
): ConversationSpend {
  return async (conversationId) => {
    const observation = await harness.observeDoc(
      UsageDoc,
      conversationId,
      { advance: () => {}, end: () => {} },
      context,
    );
    if (observation === undefined) return 0;
    try {
      return ledgerCost(observation.value);
    } finally {
      observation.detach();
    }
  };
}

/** The tree's spend: the sum over `members`' conversations. */
export async function treeSpend(
  members: readonly { readonly conversationId: ConversationId }[],
  spend: ConversationSpend,
): Promise<number> {
  const costs = await Promise.all(members.map((member) => spend(member.conversationId)));
  return costs.reduce((sum, cost) => sum + cost, 0);
}
