/**
 * The user's answer to a card. The first answer wins: it is stored in the same transaction as the
 * message that carries it to the node, and a later one gets the stored answer back.
 *
 * A harness that still holds the call gets the answer at once (`now`). One that stopped waiting
 * gets it as a message, like the answer to canopy's own questions (`queued`).
 */
import type {
  AnswerableCard,
  BuildOption,
  CardAnswer,
  CardId,
  CardPrompt,
} from "@pi-canopy/shared/cards/cards";
import type { AnswerCardResponse, CheckoutView } from "@pi-canopy/shared/cards/project-cards";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { HarnessEvent } from "@/features/harness/port/events";
import type { BuildChoices, PreparedBuild } from "../build-choice/propose-build";
import type { NodeRemoval } from "../children/remove-node";
import { isWithin } from "../children/subtree";
import { canopyNote, cardAnswersText } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { HeldAnswer, NodeSessions } from "../sessions/node-sessions";
import type { CardDelivery, CardStore, HeldCall, StoredCard } from "./card-store";
import type { AllowedReads } from "./harness-cards";

export type WithdrawResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export const ALREADY_ANSWERED = "This question was already answered. Go on with your work.";
export const ALREADY_WITHDRAWN = "This question was already withdrawn.";
export const NOT_YOURS = "Another node asked this question. You can only withdraw your own.";

export interface CardAnswers {
  /**
   * `from`: the thread whose page it was answered on, the node that asked or one above it; absent,
   * the node that asked. Throws an `ApiRouteError` for a card that cannot be answered or an answer
   * that does not fit it.
   */
  answer(args: {
    readonly cardId: CardId;
    readonly answer: CardAnswer;
    readonly from?: ThreadId;
  }): Promise<AnswerCardResponse>;
  /**
   * A node takes back one question of an `ask_user` call. Undefined when no card has the id. For use
   * inside a batch.
   */
  withdraw(args: { readonly cardId: CardId; readonly by: ThreadId }): WithdrawResult | undefined;
  /** The project folder an open Ready to build card asks about. */
  checkout(cardId: CardId): Promise<CheckoutView>;
  /**
   * The harness asks again about a call that has a card, as pi does after a server restart. An
   * answer given in between reached nobody, so the call gets it now.
   */
  askedAgain(threadId: ThreadId, call: HeldCall): void;
  /** Withdraws the cards the harness held in the turn that ended. */
  turnEnded(threadId: ThreadId, event: Extract<HarnessEvent, { type: "turnEnded" }>): void;
}

export const badRequest = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 400, code: "bad_request", message });
export const conflict = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 409, code: "conflict", message });
export const notFound = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message });

/** Why the answer does not fit the card; undefined when it does. */
export function misfit(card: AnswerableCard, answer: CardAnswer): string | undefined {
  if (answer.kind === "reject") return undefined;
  if (card.kind === "approval") {
    if (answer.kind !== "approval") return "An approval card takes an approval.";
    const { grant, note, always } = answer;
    if (always === true && !answer.approve) return "A denial cannot allow a folder.";
    if (always === true && card.readFolders === undefined) {
      return "This card has nothing to always allow.";
    }
    if (note !== undefined && answer.approve) return "Only a denial carries a reason.";
    if (grant === undefined) return undefined;
    if (!answer.approve) return "A denial cannot carry a grant.";
    return card.grants.includes(grant) ? undefined : `This card does not offer "${grant}".`;
  }
  if (card.kind === "build") {
    if (answer.kind !== "build") return "This card takes one of its build choices.";
    if (!card.options.includes(answer.choice)) {
      return `This card does not offer "${answer.choice}".`;
    }
    if (answer.uncommitted !== undefined && answer.choice === "project_folder") {
      return "The project folder keeps its uncommitted files.";
    }
    const { choice, agents, dontAskAgain, sessions } = answer;
    if ((choice === "separate") !== (sessions !== undefined)) {
      return choice === "separate"
        ? "Separate sessions need their titles and briefs."
        : "Only separate sessions have sessions.";
    }
    if (choice === "split") {
      return agents === undefined ? "A split needs its agents." : undefined;
    }
    return agents !== undefined || dontAskAgain !== undefined
      ? "Only a split has agents."
      : undefined;
  }
  const { prompt } = card;
  switch (prompt.kind) {
    case "select":
      // The user can always type their own answer.
      if (answer.kind === "text") return emptyText(answer.text);
      if (answer.kind !== "select") return "A select card takes a choice or a text.";
      return choicesMisfit(prompt, answer.choices);
    case "confirm":
      return answer.kind === "confirm" ? undefined : "A confirm card takes yes or no.";
    case "input":
    case "editor":
      return answer.kind === "text" ? emptyText(answer.text) : "This card takes a text.";
    default: {
      const _exhaustive: never = prompt;
      return _exhaustive;
    }
  }
}

function choicesMisfit(
  { options, multiSelect }: Extract<CardPrompt, { kind: "select" }>,
  choices: readonly string[],
): string | undefined {
  if (!multiSelect && choices.length > 1) return "This card takes one choice.";
  if (new Set(choices).size < choices.length) return "A choice repeats.";
  const unknown = choices.find((choice) => !options.some(({ label }) => label === choice));
  return unknown === undefined ? undefined : `"${unknown}" is not one of the card's options.`;
}

const emptyText = (text: string): string | undefined =>
  text.trim() === "" ? "The answer is empty." : undefined;

const BUILD_LABEL: Record<BuildOption, string> = {
  separate: "Separate sessions",
  split: "Split into agents",
  own_worktree: "Own worktree",
  project_folder: "Project folder",
};

/** The answer in words, for the node and the Needs-you view. */
export function answerText(card: AnswerableCard, answer: CardAnswer): string {
  switch (answer.kind) {
    case "reject":
      if (card.kind === "build") return "Not now";
      return card.kind === "approval" ? "Denied" : "Declined";
    case "build":
      return BUILD_LABEL[answer.choice];
    case "select":
      return answer.choices.join(", ");
    case "confirm":
      return answer.value ? "Yes" : "No";
    case "text":
      return answer.text;
    case "approval":
      return answer.approve ? "Approved" : "Denied";
    default: {
      const _exhaustive: never = answer;
      return _exhaustive;
    }
  }
}

const isApproved = (answer: CardAnswer): boolean => answer.kind === "approval" && answer.approve;

/** What the node reads after "The user denied …": the user's reason, or a plain full stop. */
const whyDenied = (answer: CardAnswer): string =>
  answer.kind === "approval" && answer.note !== undefined ? `. Their reason: ${answer.note}` : ".";

const forNode = (card: AnswerableCard, answer: CardAnswer): string =>
  answer.kind === "reject" ? "(The user declined to answer.)" : answerText(card, answer);

export function createCardAnswers({
  records,
  cards,
  outbox,
  sessions,
  removal,
  buildChoices,
  allowedReads,
  advance,
  log,
}: {
  records: Pick<ThreadRecords, "batch" | "getThread" | "getTree" | "listTrees">;
  cards: CardStore;
  outbox: Pick<NodeOutbox, "post">;
  sessions: Pick<NodeSessions, "answerHeld">;
  removal: Pick<NodeRemoval, "answered">;
  buildChoices: Pick<BuildChoices, "answered" | "checkout" | "prepare">;
  allowedReads: AllowedReads;
  /** The node waits for one thing less. */
  advance: (node: { readonly threadId: ThreadId; readonly treeId: TreeId }) => void;
  log: Logger;
}): CardAnswers {
  /** One answer at a time per card. */
  const answering = new Map<CardId, Promise<unknown>>();

  /** The stored answer, or the card while it can be answered. */
  function lookup(cardId: CardId): AnswerCardResponse | (StoredCard & { readonly treeId: TreeId }) {
    const stored = cards.get(cardId);
    const thread = stored === undefined ? undefined : records.getThread(stored.threadId);
    if (stored === undefined || thread === undefined) throw notFound(`No card ${cardId}`);
    const { state } = stored;
    if (state.kind === "answered") return { answer: state.answer, delivery: state.delivery };
    if (state.kind === "withdrawn") throw conflict("This question was withdrawn.");
    if (records.getTree(thread.treeId)?.closed !== null) {
      throw conflict("This tree is closed. Reopen it to answer.");
    }
    return { ...stored, treeId: thread.treeId };
  }

  /**
   * Posts one message with every answer of an `ask_user` call once no question of it is open. A
   * withdrawn one stays in it: the web finds the answers by the call's questions, in order.
   */
  function tellAskUser(threadId: ThreadId, callKey: string): void {
    const call = cards
      .list({ threadId })
      .filter(({ purpose }) => purpose.kind === "askUser" && purpose.callKey === callKey);
    if (call.some(({ state }) => state.kind === "open")) return;
    if (!call.some(({ state }) => state.kind === "answered")) return;
    const answered = call.flatMap(({ card, purpose, state }) =>
      purpose.kind === "askUser"
        ? [
            {
              question: purpose.question,
              answer:
                state.kind === "answered"
                  ? forNode(card, state.answer)
                  : "(You withdrew this question.)",
            },
          ]
        : [],
    );
    outbox.post({
      key: `ask-user:${callKey}`,
      threadId,
      text: cardAnswersText(answered),
    });
  }

  /**
   * Does what the answer asks for and tells the node. For use inside a batch; run what it returns
   * once that committed. `build` is what `buildChoices.prepare` returned.
   */
  function apply(
    { threadId, card, purpose }: StoredCard,
    answer: CardAnswer,
    build: PreparedBuild,
  ): (() => Promise<void>) | undefined {
    switch (purpose.kind) {
      case "askUser":
        tellAskUser(threadId, purpose.callKey);
        return undefined;
      case "removeNode":
        return removal.answered({
          leadId: threadId,
          targetId: purpose.targetId,
          title: purpose.title,
          after: purpose.after,
          isYes: answer.kind === "confirm" && answer.value,
          key: `card-answer:${card.id}`,
        });
      case "buildChoice":
        return buildChoices.answered({
          threadId,
          card,
          answer,
          prepared: build,
          key: `card-answer:${card.id}`,
        });
      case "harnessAsk":
        outbox.post({
          key: `card-answer:${card.id}`,
          threadId,
          text: cardAnswersText([{ question: purpose.question, answer: forNode(card, answer) }]),
        });
        return undefined;
      case "harnessApproval": {
        if (card.kind !== "approval") return undefined;
        const detail = card.detail === "" ? "" : ` (${card.detail})`;
        const call = `your \`${card.tool}\` call${detail}, which no longer waits`;
        outbox.post({
          key: `card-answer:${card.id}`,
          threadId,
          text: canopyNote(
            isApproved(answer)
              ? `The user approved ${call}. It did not run: try it again.`
              : `The user denied ${call}. It did not run. Try another way, or go on without it${whyDenied(answer)}`,
          ),
        });
        return undefined;
      }
      default: {
        const _exhaustive: never = purpose;
        return _exhaustive;
      }
    }
  }

  /** `now` when the harness still held the call and took the answer. */
  async function handOver(
    { threadId, card, purpose }: StoredCard,
    answer: CardAnswer,
  ): Promise<CardDelivery> {
    if (purpose.kind !== "harnessAsk" && purpose.kind !== "harnessApproval") return "queued";
    const held: HeldAnswer =
      purpose.kind === "harnessAsk"
        ? {
            kind: "ask",
            askId: purpose.askId,
            answer: answer.kind === "reject" ? null : answerText(card, answer),
          }
        : {
            kind: "approval",
            callId: purpose.callId,
            decision: isApproved(answer)
              ? { kind: "approve" }
              : { kind: "deny", reason: `The user denied this call${whyDenied(answer)}` },
          };
    const { sessionId } = purpose;
    return (await sessions.answerHeld({ threadId, sessionId, held })) ? "now" : "queued";
  }

  async function answerOnce(
    cardId: CardId,
    answer: CardAnswer,
    from: ThreadId | undefined,
  ): Promise<AnswerCardResponse> {
    const asker = cards.get(cardId)?.threadId;
    if (
      from !== undefined &&
      asker !== undefined &&
      !isWithin({ records, id: asker, ancestorId: from })
    ) {
      throw notFound(`No card ${cardId} in thread ${from}`);
    }
    const found = lookup(cardId);
    if ("delivery" in found) return found;
    const problem = misfit(found.card, answer);
    if (problem !== undefined) throw badRequest(problem);
    const { threadId, treeId } = found;
    const repoPath = records.getTree(treeId)?.repo.path;
    const readFolders = found.card.kind === "approval" ? found.card.readFolders : undefined;
    const always = answer.kind === "approval" && answer.always === true;
    if (always && repoPath !== undefined && readFolders !== undefined) {
      // Before the call runs: the agent's next read can come right after it.
      if (!allowedReads.allow(repoPath, readFolders)) {
        throw conflict("This project cannot save more allowed folders. Remove some in Settings.");
      }
    }
    const build = await buildChoices.prepare({ threadId, answer });
    const delivery = await handOver(found, answer);
    // The node can be removed while the harness takes the answer.
    if (cards.get(cardId)?.state.kind !== "open") throw conflict("This question was withdrawn.");
    const afterCommit = records.batch(() => {
      cards.answer({ id: cardId, answer, delivery, from: from ?? threadId });
      return delivery === "queued" ? apply(found, answer, build) : undefined;
    });
    advance({ threadId, treeId });
    try {
      await afterCommit?.();
    } catch (err) {
      log.warn({ err, threadId, cardId }, "an answer's effect after its commit failed");
    }
    if (always && repoPath !== undefined) await approveAllowed(repoPath);
    return { answer, delivery };
  }

  /** The project's other cards that ask for what it allows now: agents often read several at once. */
  async function approveAllowed(repoPath: string): Promise<void> {
    const waiting = records
      .listTrees()
      .filter((tree) => tree.closed === null && tree.repo.path === repoPath)
      .flatMap((tree) => cards.list({ treeId: tree.id }))
      .filter(
        ({ card, state }) =>
          state.kind === "open" &&
          card.kind === "approval" &&
          card.readFolders !== undefined &&
          allowedReads.covers(repoPath, card.readFolders),
      );
    for (const { card, threadId } of waiting) {
      try {
        await answers.answer({ cardId: card.id, answer: { kind: "approval", approve: true } });
      } catch (err) {
        log.warn({ err, threadId, cardId: card.id }, "an allowed read was not approved");
      }
    }
  }

  const answers: CardAnswers = {
    async answer({ cardId, answer, from }) {
      const before = answering.get(cardId) ?? Promise.resolve();
      const mine = before.catch(() => undefined).then(() => answerOnce(cardId, answer, from));
      answering.set(cardId, mine);
      try {
        return await mine;
      } finally {
        if (answering.get(cardId) === mine) answering.delete(cardId);
      }
    },

    withdraw({ cardId, by }) {
      const stored = cards.get(cardId);
      if (stored === undefined) return undefined;
      const { threadId, purpose, state } = stored;
      if (threadId !== by) return { ok: false, error: NOT_YOURS };
      if (purpose.kind !== "askUser") {
        return { ok: false, error: "Only the user can settle this card. It is not a question." };
      }
      if (state.kind === "answered") return { ok: false, error: ALREADY_ANSWERED };
      if (state.kind === "withdrawn") return { ok: false, error: ALREADY_WITHDRAWN };
      cards.withdrawCard(cardId);
      tellAskUser(threadId, purpose.callKey);
      return { ok: true };
    },

    async checkout(cardId) {
      const found = lookup(cardId);
      if ("delivery" in found) throw conflict("This card is already answered.");
      if (found.card.kind !== "build") throw badRequest("This card asks about no folder.");
      return buildChoices.checkout(found.threadId);
    },

    askedAgain(threadId, call) {
      const stored = cards.ofCall(threadId, call);
      if (stored?.state.kind !== "answered") return;
      handOver(stored, stored.state.answer).catch((err: unknown) => {
        const { callId } = call;
        log.warn({ err, threadId, callId }, "a call that asked again did not get its answer");
      });
    },

    turnEnded(threadId, { sessionId, turnId }) {
      for (const { card, purpose, state } of cards.list({ threadId })) {
        if (state.kind !== "open") continue;
        if (purpose.kind !== "harnessAsk" && purpose.kind !== "harnessApproval") continue;
        if (purpose.sessionId !== sessionId || purpose.turnId !== turnId) continue;
        const current = answering.get(card.id);
        if (current === undefined) {
          cards.withdrawCard(card.id);
          continue;
        }
        // An answer on its way still counts. The card goes only when that answer is refused.
        const withdraw = (): void => {
          if (cards.get(card.id)?.state.kind !== "open") return;
          cards.withdrawCard(card.id);
          const treeId = records.getThread(threadId)?.treeId;
          if (treeId !== undefined) advance({ threadId, treeId });
        };
        void current.then(withdraw, withdraw);
      }
    },
  };
  return answers;
}
