import type { PatchThreadRequest, RunSettingsPatch } from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem, ModelInfo } from "@pi-canopy/shared/api/views";
import type {
  BuildExecution,
  ModelRef,
  NeedsYouMode,
  ThinkingLevel,
} from "@pi-canopy/shared/threads/run-settings";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";

/** What the Run settings panel edits (W10.3): the thread's mode plus its run settings. */
export type RunSettingsDraft = {
  readonly mode: ThreadMode;
  readonly buildExecution: BuildExecution;
  readonly autoComplete: boolean;
  readonly model: ModelRef | null;
  /** Null: the model's default. */
  readonly thinkingLevel: ThinkingLevel | null;
  readonly needsYouMode: NeedsYouMode;
  /** Empty: none. */
  readonly extraInstructions: string;
};

export type RunSettingsThread = Pick<ChatListItem, "mode" | "settings">;

/** The panel's starting values: the thread as it is now. */
export function draftOf({ mode, settings }: RunSettingsThread): RunSettingsDraft {
  return {
    mode,
    buildExecution: settings.buildExecution,
    autoComplete: settings.autoComplete,
    model: settings.model,
    thinkingLevel: settings.thinkingLevel,
    needsYouMode: settings.needsYouMode,
    extraInstructions: settings.extraInstructions ?? "",
  };
}

export type RunSettingsBody = Omit<PatchThreadRequest, "requestId">;

function sameModel(a: ModelRef | null, b: ModelRef | null): boolean {
  return a === b || (a !== null && b !== null && a.provider === b.provider && a.id === b.id);
}

/**
 * The PATCH body for what `draft` changes on `thread`, or undefined when nothing changed. Only the
 * changed fields go out, so a Save never pins a value the thread inherits (root → global).
 */
export function settingsPatch(
  thread: RunSettingsThread,
  draft: RunSettingsDraft,
): RunSettingsBody | undefined {
  const current = draftOf(thread);
  const settings: RunSettingsPatch = {};
  if (draft.buildExecution !== current.buildExecution) {
    settings.buildExecution = draft.buildExecution;
  }
  if (draft.autoComplete !== current.autoComplete) settings.autoComplete = draft.autoComplete;
  if (!sameModel(draft.model, current.model)) settings.model = draft.model;
  if (draft.thinkingLevel !== current.thinkingLevel) settings.thinkingLevel = draft.thinkingLevel;
  if (draft.needsYouMode !== current.needsYouMode) settings.needsYouMode = draft.needsYouMode;
  const instructions = draft.extraInstructions.trim();
  if (instructions !== current.extraInstructions.trim()) {
    settings.extraInstructions = instructions === "" ? null : instructions;
  }

  const body: { mode?: ThreadMode; settings?: RunSettingsPatch } = {};
  if (draft.mode !== current.mode) body.mode = draft.mode;
  if (Object.keys(settings).length > 0) body.settings = settings;
  return body.mode === undefined && body.settings === undefined ? undefined : body;
}

/**
 * What the panel's primary button does (spec W10.3):
 * - `none`: nothing changed; Save is disabled.
 * - `save`: PATCH the changes.
 * - `startBuild`: Build is selected on an idle thread. PATCH the settings that changed (`body`,
 *   without `mode`: the send switches it), then send `Start.` in build mode.
 */
export type SubmitPlan =
  | { readonly kind: "none" }
  | { readonly kind: "save"; readonly body: RunSettingsBody }
  | { readonly kind: "startBuild"; readonly body: RunSettingsBody | undefined };

export function submitPlan(
  thread: RunSettingsThread & { readonly status: ThreadStatus },
  draft: RunSettingsDraft,
): SubmitPlan {
  const body = settingsPatch(thread, draft);
  if (draft.mode === "build" && thread.status.kind === "idle") {
    const settings = body?.settings;
    return { kind: "startBuild", body: settings === undefined ? undefined : { settings } };
  }
  return body === undefined ? { kind: "none" } : { kind: "save", body };
}

/** The message Start build sends (spec W10.3). */
export const START_BUILD_TEXT = "Start.";

/** Extra instructions go into the system context; the server caps them at 8,000 characters. */
export const MAX_EXTRA_INSTRUCTIONS = 8000;

/** A model's form value, `provider/id`. Ids may contain `/`, so the provider is split off first. */
export function modelKey(model: ModelRef): string {
  return `${model.provider}/${model.id}`;
}

/**
 * The short name the header and graph cards show: the listed model's `shortName`, else the
 * server's rule (`shortNameOf` in `server/src/app/models-feature.ts`): `claude-` dropped.
 */
export function modelShortName(model: ModelRef, listed: readonly ModelInfo[]): string {
  const info = listed.find((m) => m.provider === model.provider && m.id === model.id);
  if (info !== undefined) return info.shortName;
  return model.id.startsWith("claude-") ? model.id.slice("claude-".length) : model.id;
}

/** One model the picker offers. */
export type ModelOption = {
  readonly key: string;
  readonly ref: ModelRef;
  readonly label: string;
  readonly provider: string;
};

/**
 * The picker's models: the listed ones, plus the current model first when the list lacks it (a
 * model whose credentials went away must stay visible as the checked one).
 */
export function modelOptions(
  current: ModelRef | null,
  listed: readonly ModelInfo[],
): readonly ModelOption[] {
  const options: ModelOption[] = listed.map((model) => ({
    key: modelKey(model),
    ref: { provider: model.provider, id: model.id },
    label: model.name,
    provider: model.provider,
  }));
  if (current !== null && !options.some((option) => option.key === modelKey(current))) {
    options.unshift({
      key: modelKey(current),
      ref: current,
      label: current.id,
      provider: current.provider,
    });
  }
  return options;
}

/** Statuses with a turn running now: a model change applies from the next message. */
export function hasRunningTurn(status: ThreadStatus): boolean {
  switch (status.kind) {
    case "discussing":
    case "building":
    case "completing":
    case "splitting":
      return true;
    default:
      return false;
  }
}
