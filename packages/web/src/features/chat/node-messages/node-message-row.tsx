import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronRightIcon, MessagesSquareIcon } from "lucide-react";
import { Markdown } from "../content/markdown";
import type { NodeMessage } from "./node-message";

/**
 * One `ask`, `send` or `reply` this node made (C5b): a quiet line, "Asked Docs", that opens to what
 * it wrote and, for an ask, the answer. It mirrors the "Question from …" line the other node sees.
 */
export function NodeMessageRow({ message }: { message: NodeMessage }) {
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
          Text
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="mt-2 flex flex-col gap-2 border-t pt-2 text-sm text-foreground/90">
        <Markdown text={message.text} />
        {message.answer === undefined ? null : (
          <div className="border-t pt-2">
            <Markdown text={message.answer} />
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
