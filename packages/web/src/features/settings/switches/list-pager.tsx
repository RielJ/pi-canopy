import { Button } from "@/components/ui/button";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useRef } from "react";
import type { Page } from "./paging";

/** Rows per page in the Skills and Extensions lists. */
export const PAGE_SIZE = 10;

/**
 * "11–20 of 72" with Previous and Next under a paged list. Renders nothing when everything fits on
 * one page. Turning the page scrolls the enclosing section's top into view: a short last page would
 * otherwise leave the reader below the list, in the next section.
 */
export function ListPager({
  label,
  page,
  onPage,
}: {
  /** The list's name, for the buttons' accessible names ("Next page of skills"). */
  label: string;
  page: Page<unknown>;
  onPage: (page: number) => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  if (page.pageCount <= 1) return null;
  const noun = label.toLowerCase();
  const turnTo = (next: number) => {
    onPage(next);
    // After React paints the new page, so the scroll lands on the new layout. An instant jump, like
    // loading a new page, so reduced motion needs no special case.
    requestAnimationFrame(() => {
      navRef.current?.closest("section")?.scrollIntoView({ block: "start" });
    });
  };
  return (
    <nav
      ref={navRef}
      aria-label={`${label} pages`}
      className="flex items-center justify-between gap-3 text-sm"
    >
      <p aria-live="polite" className="text-foreground/80 tabular-nums">
        {page.first}–{page.last} of {page.total}
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 md:h-8"
          disabled={page.page === 0}
          aria-label={`Previous page of ${noun}`}
          onClick={() => turnTo(page.page - 1)}
        >
          <ChevronLeftIcon aria-hidden data-icon="inline-start" />
          Previous
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 md:h-8"
          disabled={page.page >= page.pageCount - 1}
          aria-label={`Next page of ${noun}`}
          onClick={() => turnTo(page.page + 1)}
        >
          Next
          <ChevronRightIcon aria-hidden data-icon="inline-end" />
        </Button>
      </div>
    </nav>
  );
}
