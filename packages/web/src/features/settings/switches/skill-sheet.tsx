import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Markdown } from "@/features/chat/content/markdown";
import { useSkillFile } from "@/features/skills/queries";
import { errorMessage } from "@/lib/api/errors";
import type { SkillView } from "@pi-canopy/shared/contract/installs/skills-extensions";
import type { ReactNode } from "react";
import { skillMdBody } from "../installs/add/skill-preview";
import { MODE_HINTS, scopeLabel } from "./skill-row";
import type { SkillState } from "./switches";

const MODE_NAMES = { off: "Off", manual: "Manual", auto: "Auto" } as const;

/**
 * A skill's details, which its row leaves out: description, scope, mode, who installed it, its
 * package and path, Update/Uninstall for a canopy install, and the whole SKILL.md rendered.
 * `skill` undefined: closed.
 */
export function SkillSheet({
  projectId,
  skill,
  state,
  actions,
  onClose,
  returnTo,
}: {
  projectId: string;
  skill: SkillView | undefined;
  state: SkillState | undefined;
  actions?: ReactNode;
  onClose: () => void;
  /** The Preview button that opened the sheet; it gets focus back on close. */
  returnTo: { readonly current: HTMLElement | null };
}) {
  return (
    <Sheet open={skill !== undefined} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto data-[side=right]:sm:max-w-2xl"
        onCloseAutoFocus={(event) => {
          if (returnTo.current === null) return;
          event.preventDefault();
          returnTo.current.focus();
        }}
      >
        {skill === undefined ? null : (
          <>
            <SheetHeader className="gap-2 border-b pr-12">
              <SheetTitle className="font-mono break-all">{skill.name}</SheetTitle>
              <SheetDescription className="text-foreground/80">
                {skill.description}
              </SheetDescription>
            </SheetHeader>
            <div className="flex flex-col gap-4 p-4">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <Fact term="Scope">{scopeLabel(skill.scope)}</Fact>
                {state ? (
                  <Fact term="Mode">
                    {MODE_NAMES[state.mode]}. {MODE_HINTS[state.mode]}
                  </Fact>
                ) : null}
                <Fact term="Installed">
                  {skill.installedBy === "canopy" ? "By pi-canopy" : "By hand"}
                </Fact>
                {skill.fromPackage === undefined ? null : (
                  <Fact term="Package">
                    <code className="font-mono break-all">{skill.fromPackage}</code>
                  </Fact>
                )}
                <Fact term="Path">
                  <code className="font-mono text-xs break-all select-all">{skill.path}</code>
                </Fact>
              </dl>
              {skill.missing ? (
                <p role="alert" className="text-sm text-destructive">
                  SKILL.md is gone from this path. The mode stays saved in case it comes back.
                </p>
              ) : null}
              {actions}
            </div>
            {skill.missing ? null : <SkillBody projectId={projectId} skill={skill} />}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-foreground/80">{term}</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
    </>
  );
}

/** The SKILL.md body, frontmatter stripped (the header above already shows name and description). */
function SkillBody({ projectId, skill }: { projectId: string; skill: SkillView }) {
  const file = useSkillFile({ projectId, skill });
  return (
    <section aria-label="SKILL.md" className="border-t p-4">
      {file.data !== undefined ? (
        <Markdown text={skillMdBody(file.data.text)} />
      ) : file.isError ? (
        <div role="alert" className="flex flex-col items-start gap-2 text-sm">
          <p className="text-destructive">Could not read SKILL.md: {errorMessage(file.error)}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void file.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <div aria-label="Loading SKILL.md" className="flex flex-col gap-2">
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      )}
    </section>
  );
}
