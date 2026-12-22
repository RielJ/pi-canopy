/**
 * The Terminal header's controls on an open pi session: the `/` command list, the model list, and
 * the model and thinking pickers. Each reads or calls the session the way pi's RPC mode does, so a
 * tab and `pi --mode rpc` agree.
 */
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { ProtocolError } from "@/features/protocol/connection";
import {
  HOST_ERROR,
  type ModelRef,
  type ResultIn,
  type ServerToHost,
  type ThinkingLevel,
} from "@/features/protocol/messages";
import { defaultSettings } from "./opening/default-settings";

/** Reads pi's defaults for a session's folder; `defaultSettings` with the host's options. */
type DefaultsFactory = Parameters<typeof defaultSettings>[0];

type Result<M extends keyof typeof ServerToHost> = ResultIn<typeof ServerToHost, M>;
type Command = Result<"session.commands">["commands"][number];

function command(
  name: string,
  description: string | undefined,
  source: Command["source"],
): Command {
  return description ? { name, description, source } : { name, source };
}

/** pi's RPC `get_commands`, in its order: extension commands, prompt templates, skills. */
export function listCommands(session: AgentSession): Command[] {
  return [
    ...session.extensionRunner
      .getRegisteredCommands()
      .map((entry) => command(entry.invocationName, entry.description, "extension")),
    ...session.promptTemplates.map((template) =>
      command(template.name, template.description, "prompt"),
    ),
    ...session.resourceLoader
      .getSkills()
      .skills.map((skill) => command(`skill:${skill.name}`, skill.description, "skill")),
  ];
}

/** The session's model and thinking level now. */
export function currentSettings(session: AgentSession): {
  model?: ModelRef;
  thinking: ThinkingLevel;
} {
  const { model } = session;
  return {
    ...(model ? { model: { provider: model.provider, modelId: model.id } } : {}),
    thinking: session.thinkingLevel,
  };
}

/** Models with auth configured, as pi's `/model` picker lists them. */
export async function listModels(session: AgentSession): Promise<Result<"models.list">> {
  const models = await session.modelRuntime.getAvailable();
  return {
    models: models.map((model) => describeModel(model)),
    current: currentSettings(session),
  };
}

function describeModel(model: Model<Api>): Result<"models.list">["models"][number] {
  return {
    provider: model.provider,
    modelId: model.id,
    ...(model.name && model.name !== model.id ? { name: model.name } : {}),
    reasoning: model.reasoning,
    ...(Number.isInteger(model.contextWindow) && model.contextWindow > 0
      ? { contextWindow: model.contextWindow }
      : {}),
    thinkingLevels: getSupportedThinkingLevels(model),
  };
}

/**
 * Switches the model for this session only (pi records a `model_change` entry; settings stay
 * untouched). pi clamps the thinking level to the new model. `null` is pi's default model.
 */
export async function setModel(
  session: AgentSession,
  ref: ModelRef | null,
  factory: DefaultsFactory,
): Promise<Result<"session.setModel">> {
  if (ref === null) {
    const defaults = await defaultSettings(factory, { cwd: session.sessionManager.getCwd() });
    if (!defaults.model) {
      throw new ProtocolError(HOST_ERROR.unknownModel, "unknownModel: pi has no default model");
    }
    await session.setModel(defaults.model);
    return { thinking: session.thinkingLevel };
  }
  const model = session.modelRuntime.getModel(ref.provider, ref.modelId);
  if (!model) {
    throw new ProtocolError(
      HOST_ERROR.unknownModel,
      `unknownModel: ${ref.provider}/${ref.modelId}`,
    );
  }
  await session.setModel(model);
  return { thinking: session.thinkingLevel };
}

/**
 * Sets the level, clamped to the model; returns the level in effect. `null` is pi's default for the
 * session's model.
 */
export async function setThinking(
  session: AgentSession,
  level: ThinkingLevel | null,
  factory: DefaultsFactory,
): Promise<Result<"session.setThinking">> {
  const { model } = session;
  const wanted =
    level ??
    (
      await defaultSettings(factory, {
        cwd: session.sessionManager.getCwd(),
        ...(model ? { model } : {}),
      })
    ).thinkingLevel;
  session.setThinkingLevel(wanted);
  return { level: session.thinkingLevel };
}
