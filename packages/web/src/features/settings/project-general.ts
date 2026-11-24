import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { ProjectSettingsSchema, type ProjectSettings } from "@pi-canopy/shared/projects/settings";

/** The select value for "use the global default". Radix Select can't hold an empty string. */
export const INHERIT = "inherit";

/** The General fields as the form holds them: strings, with {@link INHERIT} for "not set". */
export interface GeneralDraft {
  name: string;
  baseBranch: string;
  /** `provider/id`, or {@link INHERIT}. */
  defaultModel: string;
  defaultMode: "discuss" | "build" | typeof INHERIT;
  /** Digits, or empty for "no project limit". */
  buildLimit: string;
}

export function modelKey(model: ModelRef): string {
  return `${model.provider}/${model.id}`;
}

function modelFromKey(key: string): ModelRef | undefined {
  if (key === INHERIT) return undefined;
  const slash = key.indexOf("/");
  return { provider: key.slice(0, slash), id: key.slice(slash + 1) };
}

export function draftFromSettings(settings: ProjectSettings): GeneralDraft {
  return {
    name: settings.name,
    baseBranch: settings.baseBranch,
    defaultModel: settings.defaultModel ? modelKey(settings.defaultModel) : INHERIT,
    defaultMode: settings.defaultMode ?? INHERIT,
    buildLimit: settings.buildLimit === undefined ? "" : String(settings.buildLimit),
  };
}

export type DraftResult =
  | { ok: true; settings: ProjectSettings }
  /** Messages keyed by draft field. */
  | { ok: false; errors: Partial<Record<keyof GeneralDraft, string>> };

/**
 * `settings` with the General fields replaced by `draft`, checked with the settings schema. Skills,
 * extensions and the wave cap are kept. `buildCap` is the global cap the limit may not pass.
 */
export function applyDraft(
  settings: ProjectSettings,
  draft: GeneralDraft,
  buildCap: number,
): DraftResult {
  const errors: Partial<Record<keyof GeneralDraft, string>> = {};
  const limitText = draft.buildLimit.trim();
  const buildLimit = limitText === "" ? undefined : Number(limitText);
  if (buildLimit !== undefined && buildLimit > buildCap) {
    errors.buildLimit = `At most ${buildCap}, the global build cap.`;
  }
  const { defaultModel: _model, defaultMode: _mode, buildLimit: _limit, ...rest } = settings;
  const defaultModel = modelFromKey(draft.defaultModel);
  const candidate = {
    ...rest,
    name: draft.name,
    baseBranch: draft.baseBranch,
    ...(defaultModel ? { defaultModel } : {}),
    ...(draft.defaultMode === INHERIT ? {} : { defaultMode: draft.defaultMode }),
    ...(buildLimit === undefined ? {} : { buildLimit }),
  };
  const parsed = ProjectSettingsSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === "name") errors.name ??= "Enter a name.";
      else if (field === "baseBranch") errors.baseBranch ??= "Enter a branch.";
      else if (field === "buildLimit") errors.buildLimit ??= "Enter a whole number, 1 or more.";
    }
  }
  if (Object.keys(errors).length > 0 || !parsed.success) {
    return { ok: false, errors: Object.keys(errors).length > 0 ? errors : { name: "Invalid." } };
  }
  return { ok: true, settings: parsed.data };
}
