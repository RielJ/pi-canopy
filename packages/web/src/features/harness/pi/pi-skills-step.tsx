import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { usePanelState } from "@/components/ui/responsive-panel";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { pendingOn, ProposalCard } from "@/features/project-setup/agent/proposal-card";
import { useProjectSetup, usePutProjectSetup } from "@/features/project-setup/queries";
import { pastedSource, SOURCE_FORMS_TEXT } from "@/features/settings/installs/add/install-source";
import type { InstallChoices } from "@/features/settings/installs/add/preview-facts";
import {
  useInstall,
  usePreviewInstall,
  useSkillCatalog,
} from "@/features/settings/installs/add/queries";
import { SkillPreviewStep } from "@/features/settings/installs/add/skill-preview";
import { SEARCH_DEBOUNCE_MS, SkillHit } from "@/features/settings/installs/add/source-search";
import { useDebouncedValue } from "@/features/settings/installs/add/use-debounced-value";
import { rowTarget, skillRef } from "@/features/settings/installs/manage/install-ref";
import { RowActions } from "@/features/settings/installs/manage/row-actions";
import { UninstallButton } from "@/features/settings/installs/manage/uninstall-dialog";
import {
  useGlobalSettings,
  useProjectFit,
  useProjectSettings,
  useSetProjectSwitch,
} from "@/features/settings/queries";
import { TabStatus } from "@/features/settings/settings-form-status";
import { SettingsSection } from "@/features/settings/settings-section";
import { FitNote, FitProposals } from "@/features/settings/switches/fit";
import { ListPager, PAGE_SIZE } from "@/features/settings/switches/list-pager";
import { pageOf } from "@/features/settings/switches/paging";
import { SkillRow } from "@/features/settings/switches/skill-row";
import { SkillSheet } from "@/features/settings/switches/skill-sheet";
import { ListStatus, WriteError } from "@/features/settings/switches/skills-section";
import { SwitchList } from "@/features/settings/switches/switch-row";
import { skillState } from "@/features/settings/switches/switches";
import { useProjectSkills } from "@/features/skills/queries";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import {
  SKILL_SEARCH_MIN_LENGTH,
  type InstallTarget,
  type SkillPreview,
} from "@pi-canopy/shared/installs/install";
import type { SkillView } from "@pi-canopy/shared/installs/skills-extensions";
import type { SetupProposal } from "@pi-canopy/shared/project-setup/project-setup";
import { SkillModeSchema, type SkillModes } from "@pi-canopy/shared/settings/project-settings";
import { ArrowRightIcon, SearchIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

/** A skill added to this project here or in Settings. One inside a package goes with its package. */
const isAdded = (skill: SkillView) =>
  skill.scope === "project" && skill.installedBy === "canopy" && skill.fromPackage === undefined;

/** The step and fields pi's setup guide lets the agent propose on (core's `setup-guide.ts`). */
const STEP = "pi:skills";
const ADD_FIELD = "add";
const modeField = (name: string) => `skill:${name}`;

const rowKey = (skill: SkillView) => `${skill.scope}:${skill.name}`;

/** Added skills first, then the project's own, then global ones. */
const rank = (skill: SkillView) => (isAdded(skill) ? 0 : skill.scope === "project" ? 1 : 2);

/**
 * pi's Skills step (PS-2, PS-2a). One field filters the skills this project has and searches the
 * catalog; a pasted source skips the search. Add installs at once: a staged preview expires after
 * 15 minutes, so an install held until Finish could fail there.
 */
export function PiSkillsStep({ projectId }: { projectId: string }) {
  const [text, setText] = useState("");
  const target: InstallTarget = { scope: "project", projectId };
  const install = useInstall(target);
  const pasted = pastedSource(text);
  return (
    <SettingsSection
      title="Skills"
      description="Auto: the agent loads it when a task matches. Manual: only when you pick it with /. Off: never."
    >
      <SkillSearch
        text={text}
        onText={setText}
        target={target}
        install={install}
        projectId={projectId}
      >
        {install.isSuccess ? (
          <p role="status" className="text-sm text-muted-foreground">
            Added {install.data.installed.map((item) => item.name).join(", ")} to this project.
          </p>
        ) : null}
        <InstalledSkills projectId={projectId} filter={pasted === null ? text.trim() : ""} />
      </SkillSearch>
    </SettingsSection>
  );
}

/** Beside Skip: what skipping leaves in place. */
export function PiSkillsSkipNote({ projectId }: { projectId: string }) {
  const skills = useProjectSkills(projectId);
  const added = skills.data?.skills.filter(isAdded).length ?? 0;
  if (added === 0) return null;
  return ` · keeps ${added} added ${added === 1 ? "skill" : "skills"}`;
}

/** The field, a pasted source's preview, `children` (the skills it filters), then catalog hits. */
function SkillSearch({
  text,
  onText,
  target,
  install,
  projectId,
  children,
}: {
  text: string;
  onText: (text: string) => void;
  target: InstallTarget;
  install: ReturnType<typeof useInstall>;
  projectId: string;
  children: ReactNode;
}) {
  const inputId = useId();
  const requestId = useRequestId();
  const skills = useProjectSkills(projectId);
  const pasted = pastedSource(text);
  const typed = text.trim();
  const q = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);
  const searching = pasted === null && typed.length >= SKILL_SEARCH_MIN_LENGTH;
  const catalog = useSkillCatalog(q, searching && q.length >= SKILL_SEARCH_MIN_LENGTH);
  // The open preview is the staging request itself; `reset` closes it and drops a late reply.
  const staged = usePreviewInstall();
  const source = staged.isIdle ? undefined : staged.variables.source;
  const setup = useProjectSetup(projectId);
  const decide = usePutProjectSetup(projectId);
  const proposed = pendingOn(setup.data, STEP, ADD_FIELD);
  const openProposal = proposed.find((one) => one.to === source);

  const open = (next: string) => {
    install.reset();
    staged.mutate({ kind: "skill", source: next, target });
  };
  const add = (preview: SkillPreview, choices: InstallChoices) => {
    const body = {
      previewId: preview.previewId,
      picks: choices.picks,
      scriptsAllowed: false,
      globalConfirmed: false,
    };
    install.mutate(
      { body, requestId: requestId(body) },
      {
        onSuccess: () => {
          staged.reset();
          onText("");
          if (openProposal !== undefined) {
            decide.mutate({ proposals: [{ id: openProposal.id, decision: "accept" }] });
          }
        },
      },
    );
  };
  const preview =
    source === undefined ? null : (
      <PreviewFrame source={source} onClose={staged.reset}>
        {staged.data?.kind === "skill" ? (
          <>
            <SkillPreviewStep
              key={staged.data.previewId}
              preview={staged.data}
              labels={{ install: "Add to this project", back: "Close" }}
              busy={install.isPending}
              onBack={staged.reset}
              onInstall={(choices) => {
                if (staged.data?.kind === "skill") add(staged.data, choices);
              }}
            />
            <WriteError error={install.error} />
          </>
        ) : staged.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm wrap-break-word text-destructive">
              {errorMessage(staged.error)}
            </p>
            <Button type="button" variant="outline" onClick={staged.reset}>
              Close
            </Button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            <span className="min-w-0 break-all">Fetching {source}…</span>
          </p>
        )}
      </PreviewFrame>
    );

  const own = new Set(
    skills.data?.skills.filter((skill) => skill.scope === "project").map((skill) => skill.name),
  );
  const hits =
    catalog.data?.results.filter(
      (hit) => !own.has(hit.name) && !proposed.some((one) => one.to === hit.id),
    ) ?? [];
  return (
    <div className="flex flex-col gap-3">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (pasted !== null) open(pasted);
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          Filter skills, search the catalog, or paste a source
        </label>
        <InputGroup className="h-11 md:h-10">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            id={inputId}
            type="search"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint={pasted === null ? "search" : "go"}
            value={text}
            placeholder="Search skills or paste owner/repo"
            onChange={(event) => {
              onText(event.target.value);
              staged.reset();
            }}
          />
        </InputGroup>
      </form>
      {proposed.map((one) =>
        one.id === openProposal?.id ? (
          <div key={one.id}>{preview}</div>
        ) : (
          <ProposalCard
            key={one.id}
            projectId={projectId}
            proposal={one}
            title={one.title}
            review={{ label: "Preview", onPress: () => open(one.to) }}
          />
        ),
      )}
      <WriteError error={decide.error} />
      {pasted === null || openProposal !== undefined
        ? null
        : (preview ?? (
            <Button
              type="button"
              className="h-11 justify-between md:h-9"
              onClick={() => open(pasted)}
            >
              <span className="truncate">Preview {pasted}</span>
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          ))}
      {children}
      {!searching ? null : (
        <section aria-label="From the catalog" className="flex flex-col gap-1 pt-2">
          <h3 className="text-xs text-muted-foreground">
            From the catalog <span className="font-mono">skills.sh</span>
          </h3>
          {catalog.isError ? (
            <p role="alert" className="py-2 text-sm text-foreground/80">
              The catalog didn’t answer. Paste a source instead: {SOURCE_FORMS_TEXT}.
            </p>
          ) : catalog.data === undefined ? (
            <Skeleton aria-label="Searching" className="h-12" />
          ) : hits.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">Nothing new matches “{q}”.</p>
          ) : (
            <ul
              aria-label="Catalog skills"
              aria-busy={catalog.isFetching || q !== typed}
              // No overscroll-contain: a short list would keep the swipe from the page.
              className="flex max-h-80 flex-col overflow-y-auto has-[[data-preview]]:max-h-none"
            >
              {hits.map((hit) =>
                hit.id === source ? (
                  <li key={hit.id}>{preview}</li>
                ) : (
                  <SkillHit key={hit.id} hit={hit} onPick={() => open(hit.id)} />
                ),
              )}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/** The open preview: in the list on a wide screen, a bottom sheet on a phone. */
function PreviewFrame({
  source,
  onClose,
  children,
}: {
  source: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  if (!phone) {
    return (
      <section
        data-preview
        aria-label={`Preview of ${source}`}
        className="my-1 rounded-xl border border-primary/50 bg-primary/5 p-4"
      >
        {children}
      </section>
    );
  }
  return (
    <Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent
        side="bottom"
        className="max-h-[85dvh] gap-0 overflow-y-auto overscroll-contain rounded-t-xl pb-[env(safe-area-inset-bottom,0px)]"
      >
        <SheetHeader className="pr-14">
          <SheetTitle>Add a skill</SheetTitle>
          <SheetDescription className="break-all">{source}</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

function InstalledSkills({ projectId, filter }: { projectId: string; filter: string }) {
  const settings = useProjectSettings(projectId);
  const global = useGlobalSettings();
  const skills = useProjectSkills(projectId);
  const setup = useProjectSetup(projectId);
  if (settings.data === undefined) {
    return (
      <TabStatus
        error={settings.isError ? settings.error : null}
        onRetry={() => void settings.refetch()}
      />
    );
  }
  if (skills.data === undefined) {
    return (
      <ListStatus
        error={skills.isError ? skills.error : null}
        onRetry={() => void skills.refetch()}
      />
    );
  }
  const words = filter.toLowerCase();
  const proposals = pendingOn(setup.data, STEP);
  const isProposed = (skill: SkillView) =>
    proposals.some((one) => one.field === modeField(skill.name));
  const shown = skills.data.skills
    .filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(words))
    // One with a proposal comes first, so it is never on a later page.
    .toSorted(
      (a, b) =>
        Number(isProposed(b)) - Number(isProposed(a)) ||
        rank(a) - rank(b) ||
        a.name.localeCompare(b.name),
    );
  // For a skill the project has no row for, such as one proposed with its mode.
  const unlisted = proposals.filter(
    (one) =>
      one.field !== ADD_FIELD &&
      !skills.data.skills.some((skill) => one.field === modeField(skill.name)),
  );
  if (shown.length === 0 && unlisted.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {filter === ""
          ? "No skills yet. Search for one above."
          : `No skill you have matches “${filter}”.`}
      </p>
    );
  }
  return (
    <SkillList
      // A new filter starts on its first page.
      key={filter}
      projectId={projectId}
      skills={shown}
      global={global.data?.settings.skills ?? {}}
      project={settings.data.settings.skills}
      proposals={proposals}
      unlisted={unlisted}
    />
  );
}

function SkillList({
  projectId,
  skills,
  global,
  project,
  proposals,
  unlisted,
}: {
  projectId: string;
  skills: readonly SkillView[];
  global: SkillModes;
  project: SkillModes;
  proposals: readonly SetupProposal[];
  /** Those of `proposals` for a skill not in the project. */
  unlisted: readonly SetupProposal[];
}) {
  const setSwitch = useSetProjectSwitch(projectId);
  const fits = useProjectFit(projectId).data?.skills;
  const setMode = (name: string, to: string) => {
    const mode = SkillModeSchema.safeParse(to);
    if (mode.success) setSwitch.set({ kind: "skills", name, value: mode.data });
  };
  const [pageIndex, setPageIndex] = useState(0);
  const [openKey, setOpenKey] = useState<string>();
  const panel = usePanelState();
  const page = pageOf({ items: skills, page: pageIndex, size: PAGE_SIZE });
  const stateOf = (skill: SkillView) => skillState({ name: skill.name, global, project });
  const open = skills.find((skill) => rowKey(skill) === openKey);
  const isOn = (skill: SkillView) => stateOf(skill).mode !== "off";
  const unfit = skills.flatMap((skill) => {
    const fit = fits?.[skill.path];
    return fit?.verdict === "off" && isOn(skill)
      ? [{ key: skill.path, name: skill.name, reason: fit.reason }]
      : [];
  });
  return (
    <>
      <FitProposals
        kind="skill"
        proposals={unfit}
        onAccept={() =>
          setSwitch.set(
            ...unfit.map(({ name }) => ({ kind: "skills" as const, name, value: "off" as const })),
          )
        }
      />
      {unlisted.map((one) => (
        <ProposalCard
          key={one.id}
          projectId={projectId}
          proposal={one}
          title={one.title}
          onAccepted={() => setMode(one.field.slice(modeField("").length), one.to)}
        />
      ))}
      <SwitchList label="Skills">
        {page.items.map((skill) => {
          const ref = isAdded(skill) ? skillRef(skill) : undefined;
          const proposal = proposals.find((one) => one.field === modeField(skill.name));
          return (
            <SkillRow
              key={rowKey(skill)}
              skill={skill}
              state={stateOf(skill)}
              update={
                ref === undefined ? undefined : (
                  <UninstallButton item={ref} target={rowTarget(skill.scope, projectId)} />
                )
              }
              note={
                proposal === undefined ? (
                  <FitNote fit={fits?.[skill.path]} on={isOn(skill)} />
                ) : (
                  <ProposalCard
                    key={proposal.id}
                    projectId={projectId}
                    proposal={proposal}
                    onAccepted={() => setMode(skill.name, proposal.to)}
                  />
                )
              }
              onPreview={(opener) => {
                setOpenKey(rowKey(skill));
                panel.openFrom(opener);
              }}
              onChange={(value) => setSwitch.set({ kind: "skills", name: skill.name, value })}
              onReset={() => setSwitch.set({ kind: "skills", name: skill.name, value: undefined })}
            />
          );
        })}
      </SwitchList>
      <ListPager label="Skills" page={page} onPage={setPageIndex} />
      <WriteError error={setSwitch.error} />
      <SkillSheet
        projectId={projectId}
        skill={open}
        state={open === undefined ? undefined : stateOf(open)}
        actions={
          open === undefined ? null : (
            <RowActions item={skillRef(open)} target={rowTarget(open.scope, projectId)} />
          )
        }
        returnTo={panel.returnTo}
        onClose={() => setOpenKey(undefined)}
      />
    </>
  );
}
