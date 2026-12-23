/**
 * What canopy's checks found about the user's extensions and skills (sessions spec EX-3 to EX-6):
 * a note on a row, and in project setup one card that switches off everything they suggest.
 */
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Fit } from "@pi-canopy/shared/installs/skills-extensions";

/** Beside a row that is on: why canopy suggests switching it off, or what it could not tell. */
export function FitNote({ fit, on }: { fit: Fit | undefined; on: boolean }) {
  if (fit === undefined || !on) return null;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <Badge variant={fit.verdict === "off" ? "secondary" : "outline"}>
        {fit.verdict === "off" ? "Suggested: off" : "Not sure"}
      </Badge>
      <span className="min-w-0 wrap-anywhere">{fit.reason}.</span>
    </p>
  );
}

export type FitProposal = {
  readonly key: string;
  readonly name: string;
  readonly reason: string;
};

/**
 * Project setup's proposal: everything that is on and does not fit canopy, with the reasons. Nothing
 * changes until the user presses the button, and it writes this project's switches only.
 */
export function FitProposals({
  kind,
  proposals,
  onAccept,
}: {
  kind: "extension" | "skill";
  proposals: readonly FitProposal[];
  onAccept: () => void;
}) {
  if (proposals.length === 0) return null;
  const one = proposals.length === 1;
  const title = one
    ? `1 ${kind} doesn’t fit canopy`
    : `${proposals.length} ${kind}s don’t fit canopy`;
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-primary/50 bg-primary/5 p-3 text-sm"
    >
      <h3 className="font-medium">{title}</h3>
      <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto">
        {proposals.map(({ key, name, reason }) => (
          <li key={key} className="flex min-w-0 flex-col gap-0.5">
            <span className="font-mono text-xs wrap-anywhere">{name}</span>
            <span className="text-xs text-pretty wrap-anywhere text-muted-foreground">
              {reason}.
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="button" size="sm" className="h-11 md:h-8" onClick={onAccept}>
          {one ? "Switch it off" : `Switch off all ${proposals.length}`}
        </Button>
        <span className="text-xs text-muted-foreground">
          For this project only. Your pi setup stays as it is.
        </span>
      </div>
    </section>
  );
}
