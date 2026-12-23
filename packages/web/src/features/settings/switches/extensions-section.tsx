import { Badge } from "@/components/ui/badge";
import { useSectionUpdates } from "@/features/settings/installs/manage/check-updates";
import { extensionRef, rowTarget } from "@/features/settings/installs/manage/install-ref";
import { InstalledByBadge, RowActions } from "@/features/settings/installs/manage/row-actions";
import type { ExtensionLevel, ExtensionView } from "@pi-canopy/shared/installs/skills-extensions";
import type { Switches } from "@pi-canopy/shared/settings/project-settings";
import { useState, type ComponentProps } from "react";
import { useProjectExtensions, useProjectFit, type SwitchChange } from "../queries";
import { SettingsSection } from "../settings-section";
import { FitNote, FitProposals } from "./fit";
import { SectionToolbar, tabTarget } from "./section-toolbar";
import { ListPager, PAGE_SIZE } from "./list-pager";
import { pageOf } from "./paging";
import { ListStatus, NoneFound, WriteError } from "./skills-section";
import { SwitchList, SwitchRow } from "./switch-row";
import { switchState } from "./switches";

const LEVELS = {
  supported: { label: "Supported", variant: "secondary" },
  partial: { label: "Partial", variant: "outline" },
  unsupported: { label: "Unsupported", variant: "destructive" },
  unknown: { label: "Not checked yet", variant: "ghost" },
} as const satisfies Record<
  ExtensionLevel,
  { label: string; variant: ComponentProps<typeof Badge>["variant"] }
>;

/**
 * Extensions (FR-E1–E3, FR-E8): each detected extension with its switch (on by default), its
 * support level and the calls the recorder skipped. One on the deny list says why it never loads
 * instead. On a project, one that may not fit canopy says so (EX-6); with `propose`, a card on top
 * offers to switch those off together (EX-3). An enabled extension whose tools the server did
 * not load at start says a restart loads them (F19).
 */
export function ExtensionsSection({
  projectId,
  global,
  project,
  onSet,
  error,
  propose = false,
}: {
  projectId: string;
  global: Switches;
  project?: Switches;
  onSet: (...changes: readonly SwitchChange[]) => void;
  error: unknown;
  /** Project setup: offer to switch off what does not fit. */
  propose?: boolean;
}) {
  const extensions = useProjectExtensions(projectId);
  const fits = useProjectFit(projectId, { enabled: project !== undefined }).data?.extensions;
  const stateOf = (extension: ExtensionView) =>
    switchState({ name: extension.id, global, project });
  const proposals = !propose
    ? []
    : (extensions.data?.extensions ?? []).flatMap((extension) => {
        const fit = fits?.[extension.id];
        return fit?.verdict === "off" &&
          extension.denied === undefined &&
          stateOf(extension).enabled
          ? [{ key: extension.id, name: extension.id, reason: fit.reason }]
          : [];
      });
  const rows = (extensions.data?.extensions ?? []).map((extension) => ({
    extension,
    managed: { item: extensionRef(extension), target: rowTarget(extension.scope, projectId) },
  }));
  const updates = useSectionUpdates(
    "package",
    rows.map(({ managed }) => managed),
  );
  const [pageIndex, setPageIndex] = useState(0);
  const page = pageOf({ items: rows, page: pageIndex, size: PAGE_SIZE });
  return (
    <SettingsSection
      id="extensions"
      title="Extensions"
      description={
        <>
          pi CLI extensions, on until you switch them off.
          {project === undefined ? " A project can override each switch." : null} Changes apply to
          new threads.
        </>
      }
    >
      <SectionToolbar kind="package" target={tabTarget(projectId, project)}>
        {updates.button}
      </SectionToolbar>
      {updates.summary}
      {extensions.data === undefined ? (
        <ListStatus
          error={extensions.isError ? extensions.error : null}
          onRetry={() => void extensions.refetch()}
        />
      ) : extensions.data.extensions.length === 0 ? (
        <NoneFound
          title="No extensions found"
          where="~/.pi/agent/extensions, .pi/extensions or pi packages"
        />
      ) : (
        <>
          <FitProposals
            kind="extension"
            proposals={proposals}
            onAccept={() =>
              onSet(
                ...proposals.map(({ key }) => ({
                  kind: "extensions" as const,
                  name: key,
                  value: false,
                })),
              )
            }
          />
          <SwitchList label="Extensions">
            {page.items.map(({ extension, managed }) => (
              <SwitchRow
                key={extension.id}
                name={extension.id}
                path={extension.path}
                badges={
                  <>
                    <Badge variant="outline">{extension.scope}</Badge>
                    {extension.source === "package" ? (
                      <Badge variant="outline">package</Badge>
                    ) : null}
                    <InstalledByBadge installedBy={extension.installedBy} />
                    <Badge variant={LEVELS[extension.level].variant}>
                      {LEVELS[extension.level].label}
                    </Badge>
                  </>
                }
                details={
                  <>
                    <Skipped extension={extension} />
                    {extension.denied === undefined ? (
                      <FitNote fit={fits?.[extension.id]} on={stateOf(extension).enabled} />
                    ) : null}
                    {extension.agentsWithout === undefined ? null : (
                      <p className="text-xs text-muted-foreground">
                        Only your session loads it, not its agents: {extension.agentsWithout}.
                      </p>
                    )}
                    {extension.toolsNeedRestart ? (
                      <p className="text-xs text-foreground">
                        Restart the server to load its tools.
                      </p>
                    ) : null}
                  </>
                }
                actions={<RowActions {...managed} update={updates.updateFor(managed)} />}
                blocked={blockedLabel(extension)}
                state={stateOf(extension)}
                onChange={(value) => onSet({ kind: "extensions", name: extension.id, value })}
                onReset={
                  project === undefined
                    ? undefined
                    : () => onSet({ kind: "extensions", name: extension.id, value: undefined })
                }
              />
            ))}
          </SwitchList>
          <ListPager label="Extensions" page={page} onPage={setPageIndex} />
        </>
      )}
      <WriteError error={error} />
    </SettingsSection>
  );
}

/** Why the extension never loads in a thread, and what runs instead when something does. */
function blockedLabel({ denied, builtIn }: ExtensionView): string | undefined {
  if (denied === undefined) return undefined;
  return builtIn === undefined
    ? `Never loads in threads: ${denied}.`
    : `Built in: threads run ${builtIn} instead.`;
}

/**
 * The API calls pi-canopy skips for this extension (FR-E6). Lines wrap after the comma between
 * names; a name breaks only when it is wider than the row by itself (F33).
 */
function Skipped({ extension }: { extension: ExtensionView }) {
  if (extension.skipped.length === 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Skipped:{" "}
      {extension.skipped.map((call, index) => (
        <span key={call}>
          {index > 0 ? ", " : null}
          <code className="font-mono wrap-break-word text-foreground">{call}</code>
        </span>
      ))}
    </p>
  );
}
