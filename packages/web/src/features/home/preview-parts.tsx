import { relativeDate } from "@/features/tracker/card/relative-date";
import type { FolderFacts } from "@pi-canopy/shared/projects/project";
import type { ReactNode } from "react";
import { plural } from "./home-rows";

/** The right side of Home: a name, its place, what is in it, and what you can do with it. */
export function PreviewFrame({
  title,
  place,
  drawing,
  children,
  actions,
}: {
  title: string;
  place: string;
  drawing?: ReactNode;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 p-6 max-md:p-4"
    >
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold tracking-tight" title={title}>
            {title}
          </h2>
          <p className="text-[13px] wrap-anywhere text-muted-foreground">{place}</p>
        </div>
        {drawing}
      </div>
      {/* Below md this is in a sheet that scrolls, and would keep the swipe from it. */}
      <div className="flex min-h-0 flex-1 flex-col gap-5 md:overflow-y-auto md:overscroll-contain">
        {children}
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-[13px] leading-5">
      <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

/** The folder's git state. `withSetup` adds what a folder that is no project yet brings along. */
export function FolderFactList({
  facts,
  now,
  withSetup = false,
}: {
  facts: FolderFacts;
  now: number;
  withSetup?: boolean;
}) {
  const { git, setup } = facts;
  return (
    <dl className="flex flex-col gap-4">
      {git === null ? null : (
        <>
          <Fact label="Branch">{branchText(git)}</Fact>
          <Fact label="Uncommitted">
            {git.uncommitted === 0 ? "Nothing" : plural(git.uncommitted, "file")}
          </Fact>
          <Fact label="Last commit">
            {git.lastCommit === null
              ? "None yet"
              : `${git.lastCommit.subject}, ${relativeDate(git.lastCommit.at, now)}`}
          </Fact>
        </>
      )}
      {withSetup ? (
        <>
          {git === null || git.remote === null ? null : <Fact label="Remote">{git.remote}</Fact>}
          <Fact label="Pi setup">
            {[
              setup.guide ?? "No AGENTS.md",
              setup.skills === 0 ? "no skills" : plural(setup.skills, "skill"),
              setup.extensions === 0 ? "no extensions" : plural(setup.extensions, "extension"),
            ].join(", ")}
          </Fact>
          {git === null ? null : <Fact label="Contents">{plural(git.files, "file")}</Fact>}
        </>
      ) : null}
    </dl>
  );
}

function branchText({ branch, ahead, behind }: NonNullable<FolderFacts["git"]>): string {
  return [
    branch ?? "No branch checked out",
    ...(ahead === null || ahead === 0 ? [] : [`${plural(ahead, "commit")} not pushed`]),
    ...(behind === null || behind === 0 ? [] : [`${plural(behind, "commit")} to pull`]),
  ].join(", ");
}
