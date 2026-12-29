import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Markdown } from "@/features/chat/content/markdown";
import type { SkillPick, SkillPreview, SkillPreviewItem } from "@pi-canopy/shared/installs/install";
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";
import { PreviewFacts, type InstallChoices } from "./preview-facts";

/** pi's skill naming rule: lowercase letters and digits in hyphen-separated words. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** SKILL.md without its YAML frontmatter, which the card already shows as name and description. */
export function skillMdBody(skillMd: string): string {
  return skillMd.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

/** Why `rename` cannot replace `item`'s name, or null when it can (FR-17). */
export function renameProblem(item: SkillPreviewItem, rename: string): string | null {
  const name = rename.trim();
  if (name.length === 0) return "Enter a new name.";
  if (name === item.name) return "Pick a name that is not already installed.";
  if (!SKILL_NAME.test(name)) return "Use lowercase letters, digits and hyphens.";
  return null;
}

/**
 * The skill preview (W1.3–W1.4, FR-8, FR-17, FR-18): every skill the source holds with its
 * rendered SKILL.md and files. A multi-skill source gets a checkbox per skill. A name taken in the
 * target needs a new name before install; a name in the other scope gets a shadow warning.
 */
export function SkillPreviewStep({
  preview,
  initial,
  labels,
  busy = false,
  onBack,
  onInstall,
}: {
  preview: SkillPreview;
  /** Picks to restore when the user steps back from the global confirmation. */
  initial?: InstallChoices;
  /** Button names where "Back" and "Install" do not fit. */
  labels?: { readonly install: string; readonly back: string };
  /** The install is running. */
  busy?: boolean;
  onBack: () => void;
  onInstall: (choices: InstallChoices) => void;
}) {
  const many = preview.items.length > 1;
  // A clash in the target needs a rename, so it starts unpicked when there are others to pick.
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        initial?.picks?.map((pick) => pick.name) ??
          preview.items.filter((item) => !many || item.clash !== "target").map((item) => item.name),
      ),
  );
  const [renames, setRenames] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      (initial?.picks ?? []).flatMap((pick) =>
        pick.rename === undefined ? [] : [[pick.name, pick.rename]],
      ),
    ),
  );
  const [triedInstall, setTriedInstall] = useState(false);

  const chosen = preview.items.filter((item) => picked.has(item.name));
  const problems = new Map(
    chosen
      .filter((item) => item.clash === "target")
      .map((item) => [item.name, renameProblem(item, renames[item.name] ?? "")] as const),
  );
  const blocked = chosen.length === 0 || [...problems.values()].some((p) => p !== null);

  const install = () => {
    setTriedInstall(true);
    if (blocked) return;
    const picks: SkillPick[] = chosen.map((item) =>
      item.clash === "target"
        ? { name: item.name, rename: (renames[item.name] ?? "").trim() }
        : { name: item.name },
    );
    onInstall({ picks, scriptsAllowed: false });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PreviewFacts
        facts={[
          { label: "Source", value: preview.source },
          { label: "Commit", value: preview.commit.slice(0, 12), title: preview.commit },
        ]}
      />
      {many ? (
        <p className="text-sm text-muted-foreground">
          This source holds {preview.items.length} skills. Pick the ones to install.
        </p>
      ) : null}
      <ul aria-label="Skills" className="flex min-w-0 flex-col gap-3">
        {preview.items.map((item) => (
          <SkillCard
            key={item.name}
            item={item}
            scope={preview.target.scope}
            many={many}
            picked={picked.has(item.name)}
            onPickedChange={(on) =>
              setPicked((current) => {
                const next = new Set(current);
                if (on) next.add(item.name);
                else next.delete(item.name);
                return next;
              })
            }
            rename={renames[item.name] ?? ""}
            onRenameChange={(value) =>
              setRenames((current) => ({ ...current, [item.name]: value }))
            }
            renameError={triedInstall ? (problems.get(item.name) ?? null) : null}
          />
        ))}
      </ul>
      {triedInstall && chosen.length === 0 ? (
        <p role="alert" className="text-sm text-destructive">
          Pick at least one skill.
        </p>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onBack}>
          {labels?.back ?? "Back"}
        </Button>
        <Button type="button" disabled={busy} onClick={install}>
          {labels?.install ?? (chosen.length > 1 ? `Install ${chosen.length} skills` : "Install")}
        </Button>
      </div>
    </div>
  );
}

function SkillCard({
  item,
  scope,
  many,
  picked,
  onPickedChange,
  rename,
  onRenameChange,
  renameError,
}: {
  item: SkillPreviewItem;
  scope: SkillPreview["target"]["scope"];
  many: boolean;
  picked: boolean;
  onPickedChange: (picked: boolean) => void;
  rename: string;
  onRenameChange: (value: string) => void;
  renameError: string | null;
}) {
  const checkboxId = useId();
  const renameId = useId();
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      <div className="flex min-w-0 items-start gap-3">
        {many ? (
          <Checkbox
            id={checkboxId}
            className="mt-0.5"
            checked={picked}
            onCheckedChange={(state) => onPickedChange(state === true)}
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={many ? checkboxId : undefined} className="font-medium break-all">
            {item.name}
          </label>
          {item.description.length > 0 ? (
            <p className="text-sm text-muted-foreground">{item.description}</p>
          ) : null}
          <p className="font-mono text-xs break-all text-muted-foreground">{item.targetPath}</p>
        </div>
        {item.clash === "target" ? <Badge variant="destructive">Name taken</Badge> : null}
      </div>

      {item.clash === "target" && picked ? (
        <Field data-invalid={renameError !== null || undefined}>
          <FieldLabel htmlFor={renameId}>New name</FieldLabel>
          <Input
            id={renameId}
            value={rename}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={`${item.name}-2`}
            aria-invalid={renameError !== null || undefined}
            onChange={(event) => onRenameChange(event.target.value)}
          />
          {renameError === null ? (
            <FieldDescription>
              A skill named {item.name} is already installed here. Install this one under a new
              name.
            </FieldDescription>
          ) : (
            <FieldError>{renameError}</FieldError>
          )}
        </Field>
      ) : null}

      {item.clash === "otherScope" ? (
        <Alert>
          <TriangleAlertIcon />
          <AlertDescription>
            {scope === "project"
              ? `A global skill named ${item.name} exists. In this project, this one replaces it.`
              : `A project skill named ${item.name} exists. In that project, it replaces this one.`}
          </AlertDescription>
        </Alert>
      ) : null}

      <Disclosure label="SKILL.md" defaultOpen={!many}>
        {/* No overscroll-contain: a short file would keep the swipe from the page around it. */}
        <div className="max-h-80 overflow-y-auto rounded-md bg-muted/40 p-3">
          <Markdown text={skillMdBody(item.skillMd)} />
        </div>
      </Disclosure>
      <Disclosure label={item.files.length === 1 ? "1 file" : `${item.files.length} files`}>
        <ul className="flex flex-col gap-0.5 font-mono text-xs break-all text-muted-foreground">
          {item.files.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </ul>
      </Disclosure>
    </li>
  );
}

function Disclosure({
  label,
  defaultOpen = false,
  children,
}: {
  label: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Collapsible defaultOpen={defaultOpen} className="flex min-w-0 flex-col gap-2">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="group -ml-2 self-start">
          <ChevronRightIcon
            data-icon="inline-start"
            className="transition-transform group-data-[state=open]:rotate-90"
          />
          {label}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}
