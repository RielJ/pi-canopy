import { cn } from "@/lib/utils";
import { useId, type ReactNode } from "react";

/** One titled section of a settings tab. Sections stack with a rule between them, not in cards. */
export function SettingsSection({
  title,
  description,
  id,
  tone = "default",
  children,
}: {
  title: string;
  description?: ReactNode;
  /** The section's anchor, so a link can scroll to it. */
  id?: string;
  tone?: "default" | "danger";
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="flex scroll-mt-4 flex-col gap-4 border-t py-6 first:border-t-0 first:pt-2"
    >
      <div className="flex flex-col gap-1">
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
      {children}
    </section>
  );
}

/** Skills and Extensions, until their pickers land (wave 2, `lf-skills-web`). */
export function PendingSection({ title, slot }: { title: string; slot: string }) {
  return (
    <SettingsSection title={title}>
      <div
        data-settings-slot={slot}
        className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground"
      >
        No {title.toLowerCase()} detected yet.
      </div>
    </SettingsSection>
  );
}
