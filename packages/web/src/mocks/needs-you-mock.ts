import type { AskCard } from "@pi-canopy/shared/cards/cards";
import type { NeedsYouView, OpenNeedsYouItem } from "@pi-canopy/shared/needs-you/needs-you";

const ask = (card: Pick<AskCard, "askId" | "question" | "askKind" | "meantFor">): AskCard => ({
  kind: "ask",
  key: `ask:${card.askId}`,
  toTitle: "you",
  ...card,
});

/**
 * The dev mock's questions to the user, by the thread whose page shows them. `t-auth` asks one that
 * was meant for an agent and one that was meant for the user; its HEAD and Home show both. The HEAD
 * `root-canopy` also asks one itself.
 */
export function sampleNeedsYou(now: number): Record<string, NeedsYouView> {
  const node = {
    threadId: "t-auth",
    title: "Cookie sessions with better-auth one-time tokens",
    viaTitles: [],
  };
  const open: OpenNeedsYouItem[] = [
    {
      node,
      askedAt: now - 6 * 60_000,
      card: ask({
        askId: "t-auth:ask-handed-over",
        askKind: "code",
        meantFor: "Pick a router: TanStack vs React Router",
        question:
          "Where does the router read the session?\n\n- `beforeLoad` on the root route, so every page waits for it\n- a loader on each page that needs a signed-in user",
      }),
    },
    {
      node,
      askedAt: now - 4 * 60_000,
      card: ask({
        askId: "t-auth:ask-user",
        askKind: "product",
        question: "How long should a device stay signed in?",
      }),
    },
  ];
  const own: OpenNeedsYouItem = {
    node: { threadId: "root-canopy", title: "pi-canopy web shell", viaTitles: [] },
    askedAt: now - 8 * 60_000,
    card: ask({
      askId: "root-canopy:ask-user",
      askKind: "product",
      question: "Should the web shell open on Sessions or on Your turn?",
    }),
  };
  return {
    "root-canopy": { open: [own, ...open], answered: [] },
    "t-auth": { open, answered: [] },
  };
}

/** The views with an open ask answered on the thread `from`; undefined when no view has it open. */
export function withAskAnswered(
  views: Readonly<Record<string, NeedsYouView>>,
  { askId, answer, from, at }: { askId: string; answer: string; from: string; at: number },
): Record<string, NeedsYouView> | undefined {
  const isAsked = ({ card }: OpenNeedsYouItem) => card.kind === "ask" && card.askId === askId;
  if (!Object.values(views).some(({ open }) => open.some(isAsked))) return undefined;
  return Object.fromEntries(
    Object.entries(views).map(([threadId, { open, answered }]) => [
      threadId,
      {
        open: open.filter((item) => !isAsked(item)),
        answered: [
          ...answered,
          ...open.filter(isAsked).map((item) => ({
            ...item,
            answer: { text: answer, answeredAt: at, answeredFrom: from },
          })),
        ],
      },
    ]),
  );
}
