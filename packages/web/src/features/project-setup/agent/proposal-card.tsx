import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/errors";
import type {
  ProjectSetupView,
  SetupProposal,
} from "@pi-canopy/shared/project-setup/project-setup";
import { ArrowRightIcon, CheckIcon } from "lucide-react";
import { usePutProjectSetup } from "../queries";

/** The agent's open proposals on a step, or on one of its fields. */
export const pendingOn = (
  view: Pick<ProjectSetupView, "proposals"> | undefined,
  step: string,
  field?: string,
): readonly SetupProposal[] =>
  view?.proposals.filter(
    (one) =>
      one.status === "pending" && one.step === step && (field === undefined || one.field === field),
  ) ?? [];

/**
 * One change the setup agent proposes, on the field it changes (PS-1a). Accept saves the decision;
 * the server applies one on a core step, and `onAccepted` carries it into what the page shows.
 */
export function ProposalCard({
  projectId,
  proposal,
  title,
  review,
  onAccepted,
}: {
  projectId: string;
  proposal: SetupProposal;
  /** Names the field, where the card is not under it. */
  title?: string;
  /** In place of Accept, for a change the user looks at first. */
  review?: { readonly label: string; readonly onPress: () => void };
  onAccepted?: () => void;
}) {
  const put = usePutProjectSetup(projectId);
  const decide = (decision: "accept" | "reject") =>
    put
      .mutateAsync({ proposals: [{ id: proposal.id, decision }] })
      // Not `mutate`'s own callback: the save takes this card off the page, which drops it.
      .then(() => (decision === "accept" ? onAccepted?.() : undefined))
      // Shown below, from `put.error`.
      .catch(() => undefined);
  const name = title ?? proposal.title;
  return (
    <div
      role="group"
      aria-label={`Setup agent: ${name}, ${proposal.to}`}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-primary/50 bg-primary/5 p-3 text-sm"
    >
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant="secondary">Setup agent</Badge>
        {title === undefined ? null : <span className="font-medium">{title}</span>}
        {proposal.from === "" ? null : (
          <>
            <del className="min-w-0 font-mono text-xs wrap-anywhere text-muted-foreground">
              {proposal.from}
            </del>
            <ArrowRightIcon aria-label="to" className="size-3.5 shrink-0" />
          </>
        )}
        <ins className="min-w-0 font-mono text-xs wrap-anywhere text-primary no-underline">
          {proposal.to}
        </ins>
      </p>
      <p className="text-pretty wrap-anywhere text-muted-foreground">
        {/* Models quote commands in backticks. The capture group puts those at the odd places. */}
        {proposal.why.split(/`([^`]+)`/).map((text, index) =>
          index % 2 === 1 ? (
            <code key={index} className="font-mono text-[0.9em] text-foreground">
              {text}
            </code>
          ) : (
            text
          ),
        )}
      </p>
      {put.isError ? (
        <p role="alert" className="text-destructive">
          {errorMessage(put.error)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          className="h-11 md:h-8"
          disabled={put.isPending}
          onClick={review === undefined ? () => void decide("accept") : review.onPress}
        >
          {review === undefined ? <CheckIcon data-icon="inline-start" /> : null}
          {review?.label ?? "Accept"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-11 md:h-8"
          disabled={put.isPending}
          onClick={() => void decide("reject")}
        >
          Reject
        </Button>
      </div>
    </div>
  );
}
