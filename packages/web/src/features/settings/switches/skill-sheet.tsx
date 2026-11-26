import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { SkillView } from "@pi-canopy/shared/skills/skill-view";
import type { ReactNode } from "react";
import { MODE_HINTS, scopeLabel } from "./skill-row";
import type { SkillState } from "./switches";

const MODE_NAMES = { off: "Off", manual: "Manual", auto: "Auto" } as const;

/**
 * A skill's details, which its row leaves out: description, scope, mode, who installed it, its
 * package and path, and Update/Uninstall for a canopy install. `skill` undefined: closed.
 */
export function SkillSheet({
  skill,
  state,
  actions,
  onClose,
  returnTo,
}: {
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
        className="w-full gap-0 overflow-y-auto data-[side=right]:sm:max-w-xl"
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
