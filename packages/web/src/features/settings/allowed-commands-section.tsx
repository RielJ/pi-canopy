import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { ProjectSettingsView } from "@pi-canopy/shared/settings/project-settings";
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
  return (
    <SettingsSection
      id="allowed-commands"
      title="Allowed commands"
      description="Commands agents run here without asking. Add one with Always allow on an approval card. A command may take a file after it, never an option."
    >
      <AllowedList
        items={commands.map((command) => command.join(" "))}
        busy={save.isPending}
        error={save.error}
        onRemove={(index) =>
          save.mutate({ ...settings, runCommands: commands.filter((_, at) => at !== index) })
        }
      />
    </SettingsSection>
  );
}

/**
 * The folders and files outside the worktree that agents in this project read without asking,
 * saved with "Always allow" on an approval card.
 */
export function AllowedFoldersSection({
  projectId,
  settings,
}: {
  projectId: string;
  settings: ProjectSettingsView;
}) {
  const save = usePutProjectSettings(projectId);
  const folders = settings.readFolders;
  return (
    <SettingsSection
      id="allowed-folders"
      title="Allowed folders"
      description="Folders outside the worktree that agents read here without asking. Add one with Always allow on an approval card. Writing there still asks."
    >
      <AllowedList
        items={folders}
        busy={save.isPending}
        error={save.error}
        onRemove={(index) =>
          save.mutate({ ...settings, readFolders: folders.filter((_, at) => at !== index) })
        }
      />
    </SettingsSection>
  );
}

function AllowedList({
  items,
  busy,
  error,
  onRemove,
}: {
  items: readonly string[];
  busy: boolean;
  error: Error | null;
  onRemove: (index: number) => void;
}) {
  return (
    <>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None yet.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border">
          {items.map((text, index) => (
            <li key={text} className="flex min-w-0 items-center gap-2 py-1 pr-1 pl-3">
              <code className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">{text}</code>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled={busy}
                aria-label={`Remove ${text}`}
                className="size-9 shrink-0 pointer-coarse:size-11"
                onClick={() => onRemove(index)}
              >
                {busy ? <Spinner /> : <XIcon aria-hidden />}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(error)}
        </p>
      )}
    </>
  );
}
