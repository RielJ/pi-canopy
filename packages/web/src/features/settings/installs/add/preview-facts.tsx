import type { SkillPick } from "@pi-canopy/shared/contract/installs/install";

/** What the user chose in a preview; the install request carries it (FR-14, FR-18). */
export interface InstallChoices {
  /** Skills only: the picked skills, each optionally renamed. */
  picks?: SkillPick[];
  /** Packages only: run npm lifecycle scripts. Off by default. */
  scriptsAllowed: boolean;
}

export interface PreviewFact {
  label: string;
  value: string;
  /** Full value on hover when `value` is shortened, such as a commit hash. */
  title?: string;
}

/** Label and value pairs at the top of a preview. Values are untrusted text and wrap anywhere. */
export function PreviewFacts({ facts }: { facts: readonly PreviewFact[] }) {
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
      {facts.map((fact) => (
        <div key={fact.label} className="contents">
          <dt className="text-muted-foreground">{fact.label}</dt>
          <dd className="min-w-0 font-mono text-xs leading-5 break-all" title={fact.title}>
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
