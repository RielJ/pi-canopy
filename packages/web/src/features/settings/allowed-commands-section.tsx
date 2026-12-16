import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type {
  ProjectSettingsView,
  RunCommand,
} from "@pi-canopy/shared/contract/settings/project-settings";
import { XIcon } from "lucide-react";
import { usePutProjectSettings } from "./queries";
import { SettingsSection } from "./settings-section";

/**
 * The commands `run` starts in this project without asking, saved with "Always allow" on an
 * approval card. Each also takes plain arguments after it, such as a test file, but never an
 * option. Remove takes one off the list; the next such call asks again.
 */
export function AllowedCommandsSection({
  projectId,
  settings,
}: {
  projectId: string;
  settings: ProjectSettingsView;
}) {
  const save = usePutProjectSettings(projectId);
  const commands = settings.runCommands;
  const remove = (command: RunCommand) => {
    const key = JSON.stringify(command);
    save.mutate({
      ...settings,
      runCommands: commands.filter((each) => JSON.stringify(each) !== key),
    });
  };
  return (
    <SettingsSection
      id="allowed-commands"
      title="Allowed commands"
      description="Commands agents run here without asking. Add one with Always allow on an approval card. A command may take a file after it, never an option."
    >
      {commands.length === 0 ? (
        <p className="text-sm text-muted-foreground">None yet.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {commands.map((command) => {
            const text = command.join(" ");
            return (
              <li
                key={JSON.stringify(command)}
                className="flex min-w-0 items-center gap-2 py-1 pr-1 pl-3"
              >
                <code className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">{text}</code>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={save.isPending}
                  aria-label={`Remove ${text}`}
                  className="size-9 shrink-0 pointer-coarse:size-11"
                  onClick={() => remove(command)}
                >
                  {save.isPending ? <Spinner /> : <XIcon aria-hidden />}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {save.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(save.error)}
        </p>
      ) : null}
    </SettingsSection>
  );
}
