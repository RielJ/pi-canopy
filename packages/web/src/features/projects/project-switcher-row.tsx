import { cn } from "@/lib/utils";
import type { ComponentProps } from "react";

/** A menu row: icon, title over subtitle, trailing marks. Shared by links and buttons. */
export const menuRowClassName =
  "flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-accent aria-disabled:pointer-events-none aria-disabled:opacity-50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0 [&>svg]:size-4 [&>svg]:text-muted-foreground";

export function MenuRow({ className, ...props }: ComponentProps<"button">) {
  return <button type="button" className={cn(menuRowClassName, className)} {...props} />;
}

/** Title over a one-line muted subtitle, both truncated. */
export function MenuRowText({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{title}</span>
      {subtitle === undefined ? null : (
        <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
      )}
    </span>
  );
}
