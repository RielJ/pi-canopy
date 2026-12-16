import { Markdown } from "@/features/chat/content/markdown";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { splitAttachedFiles } from "@pi-canopy/shared/contract/plans/brief-attachments";
import { ChevronDownIcon, PaperclipIcon } from "lucide-react";

/**
 * A plan branch's brief as Markdown. Files the planner attached (`propose_threads` `attach`) are
 * copied into the end of the brief and can run to hundreds of KB, so they sit collapsed under a
 * one-line toggle; Radix renders their Markdown only while open.
 */
export function BranchBrief({ brief }: { brief: string }) {
  const { text, attached } = splitAttachedFiles(brief);
  return (
    <>
      <Markdown text={text} />
      {attached === undefined ? null : (
        <Collapsible className="flex min-w-0 flex-col gap-1.5">
          <CollapsibleTrigger className="group flex min-h-9 items-center gap-1.5 self-start rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-7">
            <PaperclipIcon aria-hidden className="size-3.5" />
            {attached.count === 1 ? "1 attached file" : `${attached.count} attached files`}
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 transition-transform group-data-[state=open]:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsibleContent className="min-w-0">
            <Markdown text={attached.body} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  );
}
