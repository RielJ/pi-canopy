import { useActiveProject } from "@/features/projects/active-project";
import { PaneControls } from "@/features/panes/pane-controls";
import { NewChatForm } from "@/features/threads/new-thread/new-chat-form";

/** A session before its first message (SE-1): Send creates it and opens it. */
export function NewSession() {
  const { project } = useActiveProject();
  return (
    <section
      aria-labelledby="new-session-title"
      className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-between gap-6 px-4 pt-6 pb-3 lg:min-h-0 lg:overflow-y-auto"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h1 id="new-session-title" className="text-base font-semibold">
            New session
          </h1>
          <div className="-my-1 flex items-center">
            <PaneControls />
          </div>
        </div>
        <p className="text-small text-pretty text-muted-foreground">
          {project === undefined ? null : `In ${project.name}. `}
          It starts in Discuss: pi reads the project and talks, and changes no files.
        </p>
      </div>
      <NewChatForm
        label="New session"
        placeholder="Message a new session…"
        hint="The first line becomes its title."
      />
    </section>
  );
}
