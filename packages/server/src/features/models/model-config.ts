import { readFile } from "node:fs/promises";
import { MODEL_TIERS, type ModelTier, ModelTierSchema } from "@pi-canopy/shared/threads/model-tier";
import {
  type CompactionPolicy,
  type CompactionSettings,
  DEFAULT_COMPACTION_POLICY,
} from "@earendil-works/pi-durable";
import { z } from "zod";
import type { ModelsPaths } from "./paths";

/** Model limits that replace the provider catalog's values. */
export type ModelLimits = {
  readonly contextWindow?: number;
  readonly maxTokens?: number;
};

/** `"provider/modelId"`, the key pi-durable uses for `CompactionSettings.modelOverrides` (`harness/types.d.ts:620-627`). */
export type ModelKey = `${string}/${string}`;

export function modelKey({ provider, id }: { provider: string; id: string }): ModelKey {
  return `${provider}/${id}`;
}

/** What the models feature reads from the pi CLI files and the pi-canopy config, merged. */
export type ModelConfig = {
  /** Limit overrides by `"provider/modelId"`. */
  readonly modelLimits: Readonly<Record<ModelKey, ModelLimits>>;
  /** Compaction settings in pi-durable's shape, ready for `HarnessSettings.compaction`. */
  readonly compaction: CompactionSettings;
  /** `settings.json` `defaultProvider` / `defaultModel`, when both are set. */
  readonly defaultModel: { readonly provider: string; readonly id: string } | undefined;
  /** `config.json` `maxConcurrentBuilds`: the build queue cap (FR-21); unset means the default, 2. */
  readonly maxConcurrentBuilds?: number;
  /** `config.json` `splitterModel` (`"provider/modelId"`): the Split with AI model (W10.4); unset means the thread's. */
  readonly splitterModel?: { readonly provider: string; readonly id: string };
  /**
   * `config.json` `roleModels` (tree workflow K9): the model per size a feature tree picks from.
   * An unset size leaves those nodes on their usual settings.
   */
  readonly roleModels?: Partial<
    Record<ModelTier, { readonly provider: string; readonly id: string }>
  >;
  /** `config.json` `files.allowSecrets`: the file viewer opens secret files (spec §8); unset means false. */
  readonly allowSecretFiles?: boolean;
};

export type ConfigFileErrorKind = "unreadable" | "invalid_json" | "invalid_shape";

/** A config file exists but cannot be used. The message names the file and the bad keys, never their values. */
export class ConfigFileError extends Error {
  override readonly name = "ConfigFileError";
  readonly kind: ConfigFileErrorKind;
  readonly path: string;
  /** Dotted key paths of schema failures (`invalid_shape` only). */
  readonly issues: readonly string[];

  constructor({
    kind,
    path,
    issues = [],
    message,
  }: {
    kind: ConfigFileErrorKind;
    path: string;
    issues?: readonly string[];
    message: string;
  }) {
    super(message);
    this.kind = kind;
    this.path = path;
    this.issues = issues;
  }
}

const positiveInt = z.number().int().positive();
const tokenCount = z.number().int().nonnegative();

const LimitsSchema = z.looseObject({
  contextWindow: positiveInt.optional(),
  maxTokens: positiveInt.optional(),
});

const CompactionFieldsSchema = z.looseObject({
  enabled: z.boolean().optional(),
  reserveTokens: tokenCount.optional(),
  keepRecentTokens: tokenCount.optional(),
  backgroundTokens: tokenCount.optional(),
});

const CompactionSchema = CompactionFieldsSchema.extend({
  modelOverrides: z.record(z.string(), CompactionFieldsSchema).optional(),
});

/**
 * `~/.pi/agent/models.json`. Only `providers[p].modelOverrides[id].contextWindow/maxTokens` are read; every other key
 * (custom providers, `apiKey`, other override fields) is accepted and ignored. Shape per pi-coding-agent 1.6.0
 * `dist/core/model-config.d.ts:169,612`.
 */
const ModelsJsonSchema = z.looseObject({
  providers: z
    .record(
      z.string(),
      z.looseObject({ modelOverrides: z.record(z.string(), LimitsSchema).optional() }),
    )
    .optional(),
});

/**
 * `~/.pi/agent/settings.json`. Compaction shape per pi-coding-agent 1.6.0 `dist/core/settings-schema.d.ts:2-14`
 * (it has no `backgroundTokens`; accepting it costs nothing and matches pi-durable).
 */
const SettingsJsonSchema = z.looseObject({
  defaultProvider: z.string().optional(),
  defaultModel: z.string().optional(),
  compaction: CompactionSchema.optional(),
});

/**
 * `~/.config/pi-canopy/config.json`, models part. Other features add their own top-level keys.
 * `modelOverrides` is keyed by `"provider/modelId"`, like `compaction.modelOverrides`.
 */
const CanopyConfigSchema = z.looseObject({
  modelOverrides: z.record(z.string(), LimitsSchema).optional(),
  compaction: CompactionSchema.optional(),
  maxConcurrentBuilds: z.int().min(1).max(64).optional(),
  splitterModel: z.string().refine(isModelKey, "must be provider/modelId").optional(),
  roleModels: z
    .partialRecord(ModelTierSchema, z.string().refine(isModelKey, "must be provider/modelId"))
    .optional(),
  files: z.looseObject({ allowSecrets: z.boolean().optional() }).optional(),
});

type CompactionInput = z.infer<typeof CompactionSchema>;
type CompactionFields = z.infer<typeof CompactionFieldsSchema>;

/**
 * Read and merge the model config: `models.json` and `settings.json` first, then `config.json` field by field.
 * A missing file contributes nothing. A file that exists but is unreadable, not JSON, or the wrong shape throws
 * {@link ConfigFileError} naming it.
 */
export async function loadModelConfig({
  paths,
}: {
  paths: Pick<ModelsPaths, "modelsJson" | "settingsJson" | "canopyConfigJson">;
}): Promise<ModelConfig> {
  const [models, settings, canopy] = await Promise.all([
    readJsonFile({ path: paths.modelsJson, schema: ModelsJsonSchema }),
    readJsonFile({ path: paths.settingsJson, schema: SettingsJsonSchema }),
    readJsonFile({ path: paths.canopyConfigJson, schema: CanopyConfigSchema }),
  ]);

  const modelLimits: Record<ModelKey, ModelLimits> = {};
  for (const [provider, entry] of Object.entries(models?.providers ?? {})) {
    for (const [id, limits] of Object.entries(entry.modelOverrides ?? {})) {
      addLimits({ into: modelLimits, key: modelKey({ provider, id }), limits });
    }
  }
  for (const [key, limits] of Object.entries(canopy?.modelOverrides ?? {})) {
    if (!isModelKey(key)) {
      throw new ConfigFileError({
        kind: "invalid_shape",
        path: paths.canopyConfigJson,
        issues: [`modelOverrides.${key}`],
        message: `${paths.canopyConfigJson}: modelOverrides key "${key}" must be "provider/modelId"`,
      });
    }
    addLimits({ into: modelLimits, key, limits });
  }

  const defaultModel =
    settings?.defaultProvider !== undefined && settings.defaultModel !== undefined
      ? { provider: settings.defaultProvider, id: settings.defaultModel }
      : undefined;

  return {
    modelLimits,
    compaction: mergeCompaction(settings?.compaction, canopy?.compaction),
    defaultModel,
    ...(canopy?.maxConcurrentBuilds === undefined
      ? {}
      : { maxConcurrentBuilds: canopy.maxConcurrentBuilds }),
    ...(canopy?.splitterModel === undefined
      ? {}
      : { splitterModel: splitModelKey(canopy.splitterModel) }),
    ...(canopy?.roleModels === undefined ? {} : { roleModels: roleModelsOf(canopy.roleModels) }),
    ...(canopy?.files?.allowSecrets === undefined
      ? {}
      : { allowSecretFiles: canopy.files.allowSecrets }),
  };
}

/** Durable's defaults (pi-durable 1.6.0 `dist/harness/agent.d.ts:4`; values in `agent.js:11-16`). */
const DEFAULT_COMPACTION: CompactionPolicy = DEFAULT_COMPACTION_POLICY;

/**
 * The compaction policy Durable will apply for `model` with these harness settings and no per-conversation override:
 * per field, the model's override, then the general setting, then Durable's default. Same precedence as pi-durable's
 * `compactionPolicy` (`dist/harness/compaction.js:203-222`) and the pi CLI's `getCompactionTokenSetting`.
 */
export function compactionPolicyFor({
  config,
  model,
}: {
  config: Pick<ModelConfig, "compaction">;
  model: { provider: string; id: string };
}): CompactionPolicy {
  const { modelOverrides, ...general } = config.compaction;
  const override = modelOverrides?.[modelKey(model)];
  return {
    enabled: override?.enabled ?? general.enabled ?? DEFAULT_COMPACTION.enabled,
    reserveTokens:
      override?.reserveTokens ?? general.reserveTokens ?? DEFAULT_COMPACTION.reserveTokens,
    keepRecentTokens:
      override?.keepRecentTokens ?? general.keepRecentTokens ?? DEFAULT_COMPACTION.keepRecentTokens,
    backgroundTokens:
      override?.backgroundTokens ?? general.backgroundTokens ?? DEFAULT_COMPACTION.backgroundTokens,
  };
}

function addLimits({
  into,
  key,
  limits,
}: {
  into: Record<ModelKey, ModelLimits>;
  key: ModelKey;
  limits: ModelLimits;
}) {
  const merged = { ...into[key], ...definedLimits(limits) };
  if (merged.contextWindow !== undefined || merged.maxTokens !== undefined) into[key] = merged;
}

function definedLimits({ contextWindow, maxTokens }: ModelLimits): ModelLimits {
  return {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

function mergeCompaction(
  base: CompactionInput | undefined,
  over: CompactionInput | undefined,
): CompactionSettings {
  const keys = new Set([
    ...Object.keys(base?.modelOverrides ?? {}),
    ...Object.keys(over?.modelOverrides ?? {}),
  ]);
  const general = { ...compactionFields(base), ...compactionFields(over) };
  if (keys.size === 0) return general;
  const modelOverrides: Record<string, Partial<CompactionPolicy>> = {};
  for (const key of keys) {
    modelOverrides[key] = {
      ...compactionFields(base?.modelOverrides?.[key]),
      ...compactionFields(over?.modelOverrides?.[key]),
    };
  }
  return { ...general, modelOverrides };
}

/** The set policy fields only, so a later layer's absent field never erases an earlier one. */
function compactionFields(fields: CompactionFields | undefined): Partial<CompactionPolicy> {
  if (fields === undefined) return {};
  const { enabled, reserveTokens, keepRecentTokens, backgroundTokens } = fields;
  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(reserveTokens === undefined ? {} : { reserveTokens }),
    ...(keepRecentTokens === undefined ? {} : { keepRecentTokens }),
    ...(backgroundTokens === undefined ? {} : { backgroundTokens }),
  };
}

/** `"provider/modelId"` split at the first slash (model ids may contain slashes). */
function splitModelKey(key: string): { provider: string; id: string } {
  const slash = key.indexOf("/");
  return { provider: key.slice(0, slash), id: key.slice(slash + 1) };
}

function roleModelsOf(
  keys: Partial<Record<ModelTier, string>>,
): NonNullable<ModelConfig["roleModels"]> {
  const out: Partial<Record<ModelTier, { provider: string; id: string }>> = {};
  for (const tier of MODEL_TIERS) {
    const key = keys[tier];
    if (key !== undefined) out[tier] = splitModelKey(key);
  }
  return out;
}

function isModelKey(key: string): key is ModelKey {
  const slash = key.indexOf("/");
  return slash > 0 && slash < key.length - 1;
}

async function readJsonFile<S extends z.ZodType>({
  path,
  schema,
}: {
  path: string;
  schema: S;
}): Promise<z.infer<S> | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : undefined;
    if (code === "ENOENT") return undefined;
    throw new ConfigFileError({
      kind: "unreadable",
      path,
      message: `Cannot read ${path} (${code ?? "unknown error"})`,
    });
  }
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    // The SyntaxError message quotes file content (models.json can hold an apiKey); it is not passed on.
    throw new ConfigFileError({ kind: "invalid_json", path, message: `${path} is not valid JSON` });
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) =>
      issue.path.length === 0 ? "(root)" : issue.path.map(String).join("."),
    );
    throw new ConfigFileError({
      kind: "invalid_shape",
      path,
      issues,
      message: `${path} has invalid values at: ${issues.join(", ")}`,
    });
  }
  return parsed.data;
}
