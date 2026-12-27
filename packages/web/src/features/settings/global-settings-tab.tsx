import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useModels } from "@/features/run-settings/queries";
import {
  GlobalSettingsViewSchema,
  type GlobalSettingsView,
} from "@pi-canopy/shared/settings/project-settings";
import { useId, useState } from "react";
import { ConfigEditor } from "./config-editor";
import { HarnessesSection } from "./harnesses-section";
import { RestartBanner } from "./installs/restart/restart-banner";
import { PaneKeysSection } from "./pane-keys-section";
import { INHERIT, modelKey } from "./project-general";
import { SaveRow, TabStatus } from "./settings-form-status";
import { useGlobalSettings, usePutGlobalSettings, useSetGlobalSwitch } from "./queries";
import { SettingsSection } from "./settings-section";
import { DevicesSection } from "./sessions/devices-section";
import { ExtensionsSection } from "./switches/extensions-section";
import { SkillsSection } from "./switches/skills-section";

interface GlobalDraft {
  buildCap: string;
  /** `provider/id`, or {@link INHERIT} for the pi CLI default. */
  defaultModel: string;
  defaultMode: "discuss" | "build";
  /** One absolute path per line; empty means the home directory. */
  browseRoots: string;
}

type GlobalErrors = Partial<Record<keyof GlobalDraft, string>>;

function draftFromGlobal(settings: GlobalSettingsView): GlobalDraft {
  return {
    buildCap: String(settings.buildCap),
    defaultModel: settings.defaultModel ? modelKey(settings.defaultModel) : INHERIT,
    defaultMode: settings.defaultMode,
    browseRoots: (settings.browseRoots ?? []).join("\n"),
  };
}

function applyGlobalDraft(
  settings: GlobalSettingsView,
  draft: GlobalDraft,
): { ok: true; settings: GlobalSettingsView } | { ok: false; errors: GlobalErrors } {
  const roots = draft.browseRoots
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const slash = draft.defaultModel.indexOf("/");
  const { defaultModel: _model, browseRoots: _roots, ...rest } = settings;
  const parsed = GlobalSettingsViewSchema.safeParse({
    ...rest,
    buildCap: draft.buildCap.trim() === "" ? Number.NaN : Number(draft.buildCap),
    defaultMode: draft.defaultMode,
    ...(draft.defaultModel === INHERIT
      ? {}
      : {
          defaultModel: {
            provider: draft.defaultModel.slice(0, slash),
            id: draft.defaultModel.slice(slash + 1),
          },
        }),
    ...(roots.length === 0 ? {} : { browseRoots: roots }),
  });
  if (parsed.success) return { ok: true, settings: parsed.data };
  const errors: GlobalErrors = {};
  for (const issue of parsed.error.issues) {
    if (issue.path[0] === "buildCap") errors.buildCap ??= "Enter a whole number, 1 or more.";
    if (issue.path[0] === "browseRoots") {
      errors.browseRoots ??= `Line ${Number(issue.path[1] ?? 0) + 1}: use an absolute path, like /Users/you/code.`;
    }
  }
  return { ok: false, errors };
}

/**
 * The Global tab (FR-P9, FR-U3): build cap, defaults, browse roots, harnesses, skill and extension
 * switches, paired devices (spec §8) and the raw config. `projectId` picks whose project skills and extensions the lists add.
 */
export function GlobalSettingsTab({
  projectId,
  focusConfig,
}: {
  projectId: string;
  focusConfig: boolean;
}) {
  const settings = useGlobalSettings();
  const saveConfig = usePutGlobalSettings();
  const setSwitch = useSetGlobalSwitch();
  if (settings.data === undefined) {
    return (
      <TabStatus
        error={settings.isError ? settings.error : null}
        onRetry={() => void settings.refetch()}
      />
    );
  }
  const current = settings.data.settings;
  const version = JSON.stringify(current);
  // A switch flip leaves the General form alone, so it keeps an unsaved draft.
  const { skills, extensions, ...general } = current;
  return (
    <div className="flex flex-col">
      <RestartBanner projectId={projectId} />
      <SettingsSection title="General">
        <GlobalGeneralForm key={JSON.stringify(general)} settings={current} />
      </SettingsSection>
      <PaneKeysSection />
      <HarnessesSection />
      <SkillsSection
        projectId={projectId}
        global={skills}
        onSet={setSwitch.set}
        error={setSwitch.error}
      />
      <ExtensionsSection
        projectId={projectId}
        global={extensions}
        onSet={setSwitch.set}
        error={setSwitch.error}
      />
      <DevicesSection />
      <SettingsSection
        id="config"
        title="Global config"
        description="The whole global settings file as JSON. It is checked before it is saved."
      >
        <ConfigEditor
          key={version}
          label="Global config JSON"
          schema={GlobalSettingsViewSchema}
          value={current}
          onSave={(value) => saveConfig.mutate(value)}
          saving={saveConfig.isPending}
          saveError={saveConfig.error}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the user followed a link to the config editor.
          autoFocus={focusConfig}
        />
      </SettingsSection>
    </div>
  );
}

function GlobalGeneralForm({ settings }: { settings: GlobalSettingsView }) {
  const id = useId();
  const save = usePutGlobalSettings();
  const models = useModels({ enabled: true });
  const initial = draftFromGlobal(settings);
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<GlobalErrors>({});
  const set = <K extends keyof GlobalDraft>(key: K, value: GlobalDraft[K]) =>
    setDraft({ ...draft, [key]: value });
  const known = models.data?.models ?? [];
  const missing =
    draft.defaultModel !== INHERIT &&
    !known.some((model) => modelKey(model) === draft.defaultModel);
  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const result = applyGlobalDraft(settings, draft);
        if (!result.ok) {
          setErrors(result.errors);
          return;
        }
        setErrors({});
        save.mutate(result.settings);
      }}
    >
      <FieldGroup className="gap-5">
        <Field data-invalid={errors.buildCap !== undefined}>
          <FieldLabel htmlFor={`${id}-cap`}>Default build limit</FieldLabel>
          <Input
            id={`${id}-cap`}
            inputMode="numeric"
            pattern="[0-9]*"
            value={draft.buildCap}
            onChange={(event) => set("buildCap", event.target.value)}
            aria-invalid={errors.buildCap !== undefined}
            // The vertical Field stretches every child (`*:w-full`); max-width still applies.
            className="max-w-28 text-base tabular-nums md:text-sm"
          />
          <FieldDescription>
            Agents each tree runs at once when its project sets no limit of its own. The rest wait.
          </FieldDescription>
          <FieldError>{errors.buildCap}</FieldError>
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${id}-model`}>Default model</FieldLabel>
            <Select
              value={draft.defaultModel}
              onValueChange={(value) => set("defaultModel", value)}
            >
              <SelectTrigger id={`${id}-model`} className="w-full text-base md:text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={INHERIT}>pi default</SelectItem>
                {known.map((model) => (
                  <SelectItem key={modelKey(model)} value={modelKey(model)}>
                    {model.name}
                  </SelectItem>
                ))}
                {missing ? (
                  <SelectItem value={draft.defaultModel}>{draft.defaultModel}</SelectItem>
                ) : null}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-mode`}>Default mode</FieldLabel>
            <Select
              value={draft.defaultMode}
              onValueChange={(value) => set("defaultMode", value === "build" ? "build" : "discuss")}
            >
              <SelectTrigger id={`${id}-mode`} className="w-full text-base md:text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="discuss">Discuss</SelectItem>
                <SelectItem value="build">Build</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field data-invalid={errors.browseRoots !== undefined}>
          <FieldLabel htmlFor={`${id}-roots`}>Browse roots</FieldLabel>
          <Textarea
            id={`${id}-roots`}
            value={draft.browseRoots}
            onChange={(event) => set("browseRoots", event.target.value)}
            aria-invalid={errors.browseRoots !== undefined}
            placeholder="Your home folder"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            rows={3}
            className="font-mono text-base md:text-sm"
          />
          <FieldDescription>
            Folders Add project may list, one per line. Empty uses your home folder.
          </FieldDescription>
          <FieldError>{errors.browseRoots}</FieldError>
        </Field>
      </FieldGroup>
      <SaveRow
        dirty={JSON.stringify(draft) !== JSON.stringify(initial)}
        saving={save.isPending}
        error={save.error}
        label="Save"
      />
    </form>
  );
}
