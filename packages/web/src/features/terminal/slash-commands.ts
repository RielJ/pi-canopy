import type { SlashCommand, SlashCommands } from "@/features/chat/composer/skill-picker";
import type {
  TerminalCommand,
  TerminalControl,
} from "@pi-canopy/shared/contract/terminal/terminal-requests";
import { useCallback, useState } from "react";
import { useTerminalCommands } from "./queries";

/** What runs a TUI built-in. A control with no handler is left out of the list. */
export type TerminalControls = Partial<Record<TerminalControl, () => void>>;

const TAG: Record<TerminalCommand["source"], string> = {
  harness: "extension",
  prompt: "prompt",
  skill: "skill",
  builtin: "built-in",
};

/**
 * The `/` rows for a tab: pi's commands insert `/name ` and pi expands them when the message
 * runs; a built-in runs its control instead (`/model` opens the picker), and one the page can't
 * run yet is left out.
 */
export function slashCommands(
  commands: readonly TerminalCommand[],
  controls: TerminalControls,
): SlashCommand[] {
  return commands.flatMap((command): SlashCommand[] => {
    const base = {
      name: command.name,
      tag: TAG[command.source],
      ...(command.description === undefined ? {} : { description: command.description }),
    };
    if (command.source !== "builtin") return [base];
    const run = controls[command.control];
    return run === undefined ? [] : [{ ...base, run }];
  });
}

/** The composer's `/` list for a tab; the list loads the first time `/` is typed. */
export function useTerminalSlashCommands(tabId: string, controls: TerminalControls): SlashCommands {
  const [wanted, setWanted] = useState(false);
  const { data, error } = useTerminalCommands(tabId, { enabled: wanted });
  const load = useCallback(() => setWanted(true), []);
  return {
    items: data === undefined ? undefined : slashCommands(data, controls),
    error,
    load,
  };
}
