import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useSectionUpdates } from "@/features/settings/installs/manage/check-updates";
import { rowTarget, skillRef } from "@/features/settings/installs/manage/install-ref";
import {
  FromPackage,
  InstalledByBadge,
  RowActions,
} from "@/features/settings/installs/manage/row-actions";
import { useProjectSkills } from "@/features/skills/queries";
import { errorMessage } from "@/lib/api/errors";
import type { Switches } from "@pi-canopy/shared/projects/settings";
import type { DuplicateSkill } from "@pi-canopy/shared/skills/skill-view";
import type { SwitchChange } from "../queries";
import { SettingsSection } from "../settings-section";
import { SectionToolbar, tabTarget } from "./section-toolbar";
import { SwitchList, SwitchRow } from "./switch-row";
import { switchState } from "./switches";

/**
 * Skills (FR-S1, FR-S2): each detected skill with its switch. On the Project tab (`project` set)
 * a switch writes the project file and overrides the global one; on the Global tab it writes the
 * global file.
 */
export function SkillsSection({
  projectId,
  global,
  project,
  onSet,
  error,
}: {
  projectId: string;
  global: Switches;
  project?: Switches;
  onSet: (change: SwitchChange) => void;
  error: unknown;
}) {
  const skills = useProjectSkills(projectId);
  const rows = (skills.data?.skills ?? []).map((skill) => ({
    skill,
    managed: { item: skillRef(skill), target: rowTarget(skill.scope, projectId) },
  }));
  const updates = useSectionUpdates(
    "skill",
    rows.map(({ managed }) => managed),
  );
  return (
    <SettingsSection
      id="skills"
      title="Skills"
      description={
        project === undefined
          ? "On or off for every project. A project can override each switch."
          : "Skills the agent can load in this project. A switch here overrides the global one."
      }
    >
      <SectionToolbar kind="skill" target={tabTarget(projectId, project)}>
        {updates.button}
      </SectionToolbar>
      {updates.summary}
      {skills.data === undefined ? (
        <ListStatus
          error={skills.isError ? skills.error : null}
          onRetry={() => void skills.refetch()}
        />
      ) : skills.data.skills.length === 0 ? (
        <NoneFound title="No skills found" where="~/.pi/agent/skills or .agents/skills" />
      ) : (
        <SwitchList label="Skills">
          {rows.map(({ skill, managed }) => {
            const state = switchState({ kind: "skills", name: skill.name, global, project });
            return (
              <SwitchRow
                key={`${skill.scope}:${skill.name}`}
                name={skill.name}
                kind="skills"
                description={skill.description}
                path={skill.path}
                badges={
                  <>
                    <Badge variant="outline">{skill.scope}</Badge>
                    <InstalledByBadge installedBy={skill.installedBy} />
                    {skill.missing ? <Badge variant="destructive">Missing</Badge> : null}
                  </>
                }
                details={<FromPackage source={skill.fromPackage} />}
                actions={<RowActions {...managed} update={updates.updateFor(managed)} />}
                state={state}
                onChange={(value) => onSet({ kind: "skills", name: skill.name, value })}
                onReset={
                  project === undefined
                    ? undefined
                    : () => onSet({ kind: "skills", name: skill.name, value: undefined })
                }
              />
            );
          })}
        </SwitchList>
      )}
      {skills.data && skills.data.duplicates.length > 0 ? (
        <Duplicates duplicates={skills.data.duplicates} />
      ) : null}
      <WriteError error={error} />
    </SettingsSection>
  );
}

function Duplicates({ duplicates }: { duplicates: DuplicateSkill[] }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-muted/50 p-3">
      <h3 className="text-sm font-medium">Ignored duplicates</h3>
      <p className="text-xs text-muted-foreground">
        A second skill with the same name in one scope. The first one found is used.
      </p>
      <ul aria-label="Ignored duplicates" className="flex flex-col gap-2">
        {duplicates.map((duplicate) => (
          <li key={duplicate.path} className="flex min-w-0 flex-col gap-0.5 text-xs">
            <span className="font-mono font-medium break-all">{duplicate.name}</span>
            <span className="truncate font-mono text-muted-foreground" title={duplicate.path}>
              Ignored: {duplicate.path}
            </span>
            <span className="truncate font-mono text-muted-foreground" title={duplicate.keptPath}>
              Used: {duplicate.keptPath}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A loading or failed list. A failed one offers Retry. */
export function ListStatus({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p role="alert" className="min-w-0 text-sm wrap-break-word text-destructive">
          {errorMessage(error)}
        </p>
        <Button type="button" variant="outline" size="sm" className="h-11 md:h-7" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
    </div>
  );
}

/** An empty list, naming where detection looked and pointing at Add above it. */
export function NoneFound({ title, where }: { title: string; where: string }) {
  return (
    <Empty className="border border-dashed p-6 md:p-6">
      <EmptyHeader>
        <EmptyTitle className="text-sm">{title}</EmptyTitle>
        <EmptyDescription className="text-xs">
          Looked in <span className="font-mono break-all">{where}</span>. Use Add to install one.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** A failed switch write. The switch itself goes back once the settings refetch. */
export function WriteError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {errorMessage(error)}
    </p>
  );
}
