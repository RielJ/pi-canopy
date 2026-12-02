import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ThreadLink } from "@/features/thread-links/thread-link";
import { ChevronRightIcon, MessagesSquareIcon } from "lucide-react";
import { Markdown } from "../content/markdown";
import type { Answerer, NodeMessage } from "./node-message";

/** "Answered by <node link>", "Answered by you", or the node's records it was quoted from. */
function AnsweredBy({ answerer }: { answerer: Answerer }) {
  if (answerer.kind === "you") return <span>Answered by you</span>;
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      {answerer.fromRecords ? "Answered from the records of " : "Answered by "}
      <ThreadLink target={{ kind: "short-id", shortId: answerer.shortId }}>
        {answerer.title}
      </ThreadLink>
    </span>
  );
}

/**
 * One `ask`, `send` or `reply` this node made (C5b): a quiet line, "Asked Docs". An answered ask
 * names and links the node that answered and shows the answer; it opens to the question. A send or
 * reply opens to what it wrote. It mirrors the "Question from …" line the other node sees.
 */
export function NodeMessageRow({ message }: { message: NodeMessage }) {
  const { answer, answeredBy } = message;
  return (
    <Collapsible
      data-role="node-message"
      className="group/node-message rounded-xl border border-dashed px-3 py-2 text-xs text-muted-foreground sm:px-4"
    >
      <div className="flex items-center gap-2">
        <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 font-medium text-foreground/90 [overflow-wrap:anywhere]">
          {message.label}
        </span>
        <CollapsibleTrigger className="ml-auto flex min-h-8 shrink-0 items-center gap-1 rounded-md px-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [@media(hover:hover)]:hover:text-foreground">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 transition-transform group-data-[state=open]/node-message:rotate-90 motion-reduce:transition-none"
          />
          {answer === undefined ? "Text" : "Question"}
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="mt-2 border-t pt-2 text-foreground/90">
        <Markdown text={message.text} />
      </CollapsibleContent>
      {answer === undefined ? null : (
        <div data-role="node-answer" className="mt-2 flex flex-col gap-2 border-t pt-2">
          {answeredBy === undefined ? null : <AnsweredBy answerer={answeredBy} />}
          <div className="text-foreground/90">
            <Markdown text={answer} />
          </div>
        </div>
      )}
    </Collapsible>
  );
}
