/** What an extension's source shows it does, as far as the checks in `extension-fit.ts` need. */
import { isBuiltin } from "node:module";
import * as t from "@babel/types";
import { type ExtensionSources, specifiers } from "./source-files";
import { registeredTools, type ToolNames } from "./tool-names";

/** Events that change what the agent does. The others only tell the extension something happened. */
const AGENT_EVENTS: ReadonlySet<string> = new Set([
  "agent_before_settle",
  "before_agent_start",
  "before_provider_headers",
  "before_provider_request",
  "cache_warming_decision",
  "context",
  "context_with_system",
  "input",
  "project_trust",
  "resources_discover",
  "session_before_compact",
  "session_before_fork",
  "session_before_switch",
  "session_before_tree",
  "tool_call",
  "tool_result",
  "user_bash",
]);
/** Calls that reach the agent or the model. */
const AGENT_CALLS: ReadonlySet<string> = new Set([
  "registerProvider",
  "registerTool",
  "sendMessage",
  "sendUserMessage",
  "setActiveTools",
  "setModel",
  "setThinkingLevel",
]);
/** Calls that exist only in pi's own screen; a canopy session shows none of them. */
const SCREEN_CALLS: ReadonlySet<string> = new Set([
  "addAutocompleteProvider",
  "onTerminalInput",
  "registerEntryRenderer",
  "registerMessageRenderer",
  "registerShortcut",
  "setEditorComponent",
  "setFooter",
  "setHeader",
  "setHiddenThinkingLabel",
  "setTheme",
  "setToolsExpanded",
  "setWorkingIndicator",
  "setWorkingMessage",
  "setWorkingVisible",
]);
/** More of them, whose names are common: they count only when called on `ctx.ui`. */
const SCREEN_UI_CALLS: ReadonlySet<string> = new Set([
  "custom",
  "setStatus",
  "setTitle",
  "setWidget",
]);
/** Calls that do something else a session keeps. `notify` is in no list: it proves nothing. */
const OTHER_CALLS: ReadonlySet<string> = new Set([
  "appendEntry",
  "confirm",
  "registerCommand",
  "select",
  "setSessionName",
]);
const FILE_WRITES =
  /^(?:appendFile|copyFile|createWriteStream|rename|rm|unlink|writeFile)(?:Sync)?$/;
const RUN_CALLS: ReadonlySet<string> = new Set([
  "exec",
  "execFile",
  "execFileSync",
  "execSync",
  "spawn",
  "spawnSync",
]);

/** Node modules that reach outside pi. Files and programs are judged by the calls instead. */
const NETWORK_MODULE = /^(?:node:)?(?:dgram|http|http2|https|net|tls)$/;
const PROGRAM_MODULE = /^(?:node:)?child_process$/;
/** Packages every extension may import: pi's own and its schema library. */
const PI_PACKAGE = /^(?:@earendil-works\/|@mariozechner\/|@sinclair\/typebox|typebox)/;

export type SourceFacts = {
  readonly tools: ToolNames;
  /** It gives the agent something: a tool, a message, a model. */
  readonly agent: boolean;
  /** It handles an event it could answer. Whether it does is only known when it runs. */
  readonly answers: boolean;
  /** It draws on or reads keys from pi's terminal screen. */
  readonly screen: boolean;
  /** It does something else that may be useful: a command, a file, a program, a request. */
  readonly other: boolean;
  readonly runsTmux: boolean;
  /** Every file was read, so what is missing from these facts is not there. */
  readonly complete: boolean;
};

type Call = t.CallExpression | t.OptionalCallExpression;

function isMember(node: t.Node): node is t.MemberExpression | t.OptionalMemberExpression {
  return t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
}

/** The last name of an expression: `ctx.ui` → `ui`, `spawn` → `spawn`. */
function lastName(node: t.Node): string | undefined {
  if (t.isIdentifier(node)) return node.name;
  return isMember(node) && t.isIdentifier(node.property) ? node.property.name : undefined;
}

/** What a method is called on: `ctx.ui.custom(…)` → `ui`. */
function receiver({ callee }: Call): string | undefined {
  return isMember(callee) ? lastName(callee.object) : undefined;
}

/** The first word of a command written in the source, or undefined when it is built at run time. */
function program(argument: t.Node | undefined): string | undefined {
  if (t.isArrayExpression(argument)) return program(argument.elements[0] ?? undefined);
  const text = t.isStringLiteral(argument)
    ? argument.value
    : t.isTemplateLiteral(argument)
      ? argument.quasis[0]?.value.cooked
      : undefined;
  return text?.trim().split(/\s/)[0];
}

export function sourceFacts(sources: ExtensionSources): SourceFacts {
  let agent = false;
  let answers = false;
  let screen = false;
  let other = false;
  let runsTmux = false;
  for (const { ast } of sources.files.values()) {
    const modules = specifiers(ast).filter((name) => !name.startsWith("."));
    const importsPrograms = modules.some((name) => PROGRAM_MODULE.test(name));
    // Another package can do anything, and its source is not read.
    if (
      modules.some(
        (name) => NETWORK_MODULE.test(name) || !(isBuiltin(name) || PI_PACKAGE.test(name)),
      )
    ) {
      other = true;
    }
    let fileRunsTmux = false;
    t.traverseFast(ast, (node) => {
      if (!t.isCallExpression(node) && !t.isOptionalCallExpression(node)) return;
      const name = lastName(node.callee);
      if (name === undefined) return;
      const [first, second] = node.arguments;
      if (AGENT_CALLS.has(name)) agent = true;
      else if (SCREEN_CALLS.has(name)) screen = true;
      else if (OTHER_CALLS.has(name) || FILE_WRITES.test(name) || name === "fetch") other = true;
      else if (SCREEN_UI_CALLS.has(name) && receiver(node) === "ui") screen = true;
      else if (name === "write" && receiver(node) === "stdout") screen = true;
      else if (t.isStringLiteral(first) && AGENT_EVENTS.has(first.value)) {
        // `pi.on(…)`, or a copy of it under another name.
        if (name === "on" || t.isFunction(second)) answers = true;
      } else if (RUN_CALLS.has(name)) {
        const runs = program(first);
        if (runs === "tmux") fileRunsTmux = true;
        // `.exec(…)` is also how a regular expression is matched.
        else if (importsPrograms || receiver(node) === "pi") other = true;
      } else if (second !== undefined && t.isStringLiteral(first, { value: "tmux" })) {
        // A helper of its own around one of the calls above: `run("tmux", args)`.
        fileRunsTmux = true;
      } else if (name === "on" && receiver(node) === "pi" && !t.isStringLiteral(first)) {
        // The event's name is only known when it runs.
        answers = true;
      }
    });
    if (fileRunsTmux) runsTmux = true;
    // It runs something through a wrapper, such as `promisify(execFile)`.
    else if (importsPrograms) other = true;
  }
  return {
    tools: registeredTools(sources),
    agent,
    answers,
    screen,
    other,
    runsTmux,
    complete: sources.complete,
  };
}
