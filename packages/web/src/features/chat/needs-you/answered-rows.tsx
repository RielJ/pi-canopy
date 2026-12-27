/** The answered asks of the nodes below, collapsed, at the time they were asked (pi-kit NY-4). */
import type { AnsweredNeedsYouItem } from "@pi-canopy/shared/needs-you/needs-you";
import { ChevronRightIcon } from "lucide-react";
import { clockTime } from "@/lib/clock-time";
import { GRANTS } from "../approvals/approval-card";
import { nodePath } from "./drafts";
import { NodeLink } from "./node-link";

export function AnsweredRows({
  items,
  threadId,
}: {
  items: readonly AnsweredNeedsYouItem[] | undefined;
  /** The thread whose chat shows the rows. */
  threadId: string;
}) {
  if (items === undefined) return null;
  return (
    <div className="flex flex-col gap-1 pt-3">
      {items.map((item) => (
        <AnsweredRow key={item.card.key} item={item} threadId={threadId} />
      ))}
    </div>
  );
}

function AnsweredRow({
  item: { node, askedAt, card, answer },
  threadId,
}: {
  item: AnsweredNeedsYouItem;
  threadId: string;
}) {
  const question = questionOf(card);
  const grant = GRANTS.find((each) => each.grant === answer.grant);
  return (
    <details data-role="needs-you-answered" className="group/qa rounded-lg border text-sm">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground group-open/qa:rotate-90"
        />
        <span className="max-w-[30%] shrink-0 truncate text-muted-foreground">
          {nodePath(node)}
        </span>
        <span className="min-w-0 flex-1 truncate">{question}</span>
        <span className="max-w-[35%] truncate font-medium">{answer.text}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {clockTime(askedAt)}
        </span>
      </summary>
      <div className="flex min-w-0 flex-col gap-2 border-t px-3 py-2">
        <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">
          {question}
        </p>
        <CardDetail card={card} />
        <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">
          <span className="text-muted-foreground">Answer: </span>
          {answer.text}
        </p>
        {grant === undefined || card.kind !== "approval" ? null : (
          <p className="text-xs text-muted-foreground">
            Also approved every {card.tool} call in this tree {grant.title}
          </p>
        )}
        {answer.note === undefined ? null : (
          <p dir="auto" className="wrap-anywhere">
            <span className="text-muted-foreground">Reason: </span>
            {answer.note}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
          <span>
            Answered {answeredWhere(answer.answeredFrom, node.threadId, threadId)} at{" "}
            {clockTime(answer.answeredAt)}
          </span>
          <NodeLink node={node}>Open node</NodeLink>
        </div>
      </div>
    </details>
  );
}

function answeredWhere(from: string, asker: string, viewed: string): string {
  if (from === asker) return "on the node";
  return from === viewed ? "from this chat" : "from another chat";
}

function questionOf(card: AnsweredNeedsYouItem["card"]): string {
  switch (card.kind) {
    case "ask":
      return card.question;
    case "approval":
      return `Allow ${card.tool}? ${card.reason}`;
    case "prompt":
      return card.prompt.title;
    case "build":
      return `Ready to build. ${card.reason}`;
    case "outsideRead":
      return `Read ${card.path}?`;
    default: {
      const exhaustive: never = card;
      return exhaustive;
    }
  }
}

/** What the question came with: the agent it was meant for, an approval's command, a choice's options. */
function CardDetail({ card }: { card: AnsweredNeedsYouItem["card"] }) {
  if (card.kind === "ask" && card.meantFor !== undefined) {
    return (
      <p className="text-xs wrap-anywhere text-muted-foreground">
        Meant for {card.meantFor}, which couldn't answer
      </p>
    );
  }
  if (card.kind === "approval" && card.detail !== "") {
    return (
      <pre className="max-h-40 overflow-auto rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
        {card.detail}
      </pre>
    );
  }
  if (card.kind === "prompt" && card.prompt.kind === "select") {
    return (
      <ul className="list-disc pl-5 text-muted-foreground">
        {card.prompt.options.map(({ label }) => (
          <li key={label} className="wrap-anywhere">
            {label}
          </li>
        ))}
      </ul>
    );
  }
  return null;
}
