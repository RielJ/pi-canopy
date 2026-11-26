import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { usePanelState } from "@/components/ui/responsive-panel";
import { useSectionUpdates } from "@/features/settings/installs/manage/check-updates";
import { rowTarget, skillRef } from "@/features/settings/installs/manage/install-ref";
import { RowActions } from "@/features/settings/installs/manage/row-actions";
import { useProjectSkills } from "@/features/skills/queries";
import { errorMessage } from "@/lib/api/errors";
import type { SkillModes } from "@pi-canopy/shared/projects/settings";
import type { DuplicateSkill, SkillView } from "@pi-canopy/shared/skills/skill-view";
import { useState } from "react";
import { SettingsSection } from "../settings-section";
import { SectionToolbar, tabTarget } from "./section-toolbar";
import { ListPager, PAGE_SIZE } from "./list-pager";
import { pageOf } from "./paging";
import { SkillRow } from "./skill-row";
import { SkillSheet } from "./skill-sheet";
import { SwitchList } from "./switch-row";
import { skillState, type SwitchChange } from "./switches";

type ScopeFilter = "all" | SkillView["scope"];

const FILTERS: readonly { readonly value: ScopeFilter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "global", label: "Global" },
  { value: "project", label: "Local" },
];

const rowKey = (skill: SkillView) => `${skill.scope}:${skill.name}`;

/**
 * Skills (FR-S1, FR-S2): each detected skill with its mode. Auto lists it for the agent; Manual
 * loads it only when the user picks it; Off never loads it. On the Project tab (`project` set) a
 * mode writes the project file and overrides the global one; on the Global tab it writes the
 * global file. Preview opens the skill's details.
 */
export function SkillsSection({
  projectId,
  global,
  project,
  onSet,
  error,
}: {
  projectId: string;
  global: SkillModes;
  project?: SkillModes;
  onSet: (change: SwitchChange) => void;
  error: unknown;
}) {
  const skills = useProjectSkills(projectId);
  const [filter, setFilter] = useState<ScopeFilter>("all");
  const [openKey, setOpenKey] = useState<string | undefined>(undefined);
  const panel = usePanelState();
  const all = skills.data?.skills ?? [];
  const rows = all.map((skill) => ({
    skill,
    managed: { item: skillRef(skill), target: rowTarget(skill.scope, projectId) },
  }));
  const updates = useSectionUpdates(
    "skill",
    rows.map(({ managed }) => managed),
  );
  const shown = rows.filter(({ skill }) => filter === "all" || skill.scope === filter);
  const [pageIndex, setPageIndex] = useState(0);
  const page = pageOf({ items: shown, page: pageIndex, size: PAGE_SIZE });
  const counts: Readonly<Record<ScopeFilter, number>> = {
    all: all.length,
    global: all.filter((skill) => skill.scope === "global").length,
    project: all.filter((skill) => skill.scope === "project").length,
  };
  // Derived, so an uninstalled skill closes its sheet.
  const open = rows.find(({ skill }) => rowKey(skill) === openKey);
  const stateOf = (skill: SkillView) => skillState({ name: skill.name, global, project });
  return (
    <SettingsSection
      id="skills"
      title="Skills"
      description={
        project === undefined
          ? "Auto: the agent loads it when a task matches. Manual: only when you pick it with /. Off: never. A project can override each one."
          : "Auto: the agent loads it when a task matches. Manual: only when you pick it with /. Off: never. A mode here overrides the global one."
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
      ) : all.length === 0 ? (
        <NoneFound title="No skills found" where="~/.pi/agent/skills or .agents/skills" />
      ) : (
        <>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={filter}
            aria-label="Show skills"
            onValueChange={(value) => {
              const next = FILTERS.find((option) => option.value === value);
              if (next === undefined) return;
              setFilter(next.value);
              setPageIndex(0);
            }}
          >
            {FILTERS.map(({ value, label }) => (
              <ToggleGroupItem key={value} value={value} className="h-11 px-3 md:h-8">
                {label} <span className="tabular-nums">{counts[value]}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {shown.length === 0 ? (
            <p className="text-sm text-foreground/80">
              No {filter === "global" ? "global" : "local"} skills.
            </p>
          ) : (
            <>
              <SwitchList label="Skills">
                {page.items.map(({ skill, managed }) => (
                  <SkillRow
                    key={rowKey(skill)}
                    skill={skill}
                    state={stateOf(skill)}
                    update={updates.updateFor(managed)}
                    onPreview={(opener) => {
                      setOpenKey(rowKey(skill));
                      panel.openFrom(opener);
                    }}
                    onChange={(value) => onSet({ kind: "skills", name: skill.name, value })}
                    onReset={
                      project === undefined
                        ? undefined
                        : () => onSet({ kind: "skills", name: skill.name, value: undefined })
                    }
                  />
                ))}
              </SwitchList>
              <ListPager label="Skills" page={page} onPage={setPageIndex} />
            </>
          )}
        </>
      )}
      <SkillSheet
        projectId={projectId}
        skill={open?.skill}
        state={open === undefined ? undefined : stateOf(open.skill)}
        actions={
          open === undefined ? null : (
            <RowActions {...open.managed} update={updates.updateFor(open.managed)} />
          )
        }
        returnTo={panel.returnTo}
        onClose={() => setOpenKey(undefined)}
      />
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
