import { cn } from "@/lib/utils";
import { useId, type ReactNode } from "react";

/**
 * One titled section of a settings tab. Sections stack with a rule between them, not in cards. The
 * scroll margin clears the sticky app header (h-14 plus the safe area), so a section scrolled into
 * view, by an anchor link or a page turn, keeps its heading visible.
 */
export function SettingsSection({
  title,
  description,
  id,
  tone = "default",
  action,
  children,
}: {
  title: string;
  description?: ReactNode;
  /** The section's anchor, so a link can scroll to it. */
  id?: string;
  tone?: "default" | "danger";
  /** A control beside the title, such as the section's main button. */
  action?: ReactNode;
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="flex scroll-mt-[calc(var(--app-header-h)+env(safe-area-inset-top)+1rem)] flex-col gap-4 border-t py-6 first-of-type:border-t-0 first-of-type:pt-2"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h2
            id={headingId}
            className={cn("text-base font-semibold", tone === "danger" && "text-destructive")}
          >
            {title}
          </h2>
          {description === undefined ? null : (
            <p className="text-sm text-pretty text-muted-foreground">{description}</p>
          )}
        </div>
        {action === undefined ? null : <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}
