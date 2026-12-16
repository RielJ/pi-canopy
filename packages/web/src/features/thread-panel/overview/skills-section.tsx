import { SkillSheet } from "@/features/settings/switches/skill-sheet";
import { useProjectSkills } from "@/features/skills/queries";
import { cn } from "@/lib/utils";
import type { ThreadSkillsView } from "@pi-canopy/shared/contract/side-panel/side-panel";
import { BookOpenIcon, ChevronRightIcon, CircleOffIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Attention, Fold } from "./fold";

const MISSING_LABEL = {
  missing: "Not on disk",
  switched_off: "Switched off",
} as const satisfies Record<ThreadSkillsView["missing"][number]["reason"], string>;

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/** A small grey label on a row ("Run first", "Read"). */
export function Tag({ children, primary = false }: { children: ReactNode; primary?: boolean }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-sm px-1.5 text-[10.5px] leading-4 whitespace-nowrap",
        primary ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** A full-width row button with the panel's hover; the trailing chevron shows on hover or focus. */
export const ROW_BUTTON =
  "group -mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none pointer-coarse:py-2";

function SkillRow({
  name,
  aside,
  onOpen,
}: {
  name: string;
  aside: ReactNode;
  onOpen: (name: string, button: HTMLButtonElement) => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-label={`View ${name}`}
        className={ROW_BUTTON}
        onClick={(event) => onOpen(name, event.currentTarget)}
      >
        <BookOpenIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {aside}
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground/60 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100"
        />
      </button>
    </li>
  );
}

/** The fold's rows. Rendered only while open, so the project's skills load on first open. */
function SkillsList({ projectId, skills }: { projectId: string; skills: ThreadSkillsView }) {
  const catalog = useProjectSkills(projectId);
  const [viewing, setViewing] = useState<string>();
  const opener = useRef<HTMLElement | null>(null);
  const open = (name: string, button: HTMLButtonElement) => {
    opener.current = button;
    setViewing(name);
  };
  const skill = catalog.data?.skills.find((each) => each.name === viewing);
  return (
    <>
      <ul className="flex flex-col">
        {skills.picked.map((each) => (
          <SkillRow
            key={each.name}
            name={each.name}
            onOpen={open}
            aside={
              <>
                {each.runFirst ? <Tag primary>Run first</Tag> : null}
                <span className="shrink-0 text-xs text-muted-foreground/70 tabular-nums">
                  {kb(each.bytes)}
                </span>
              </>
            }
          />
        ))}
        {skills.read.map((name) => (
          <SkillRow key={name} name={name} onOpen={open} aside={<Tag>Read</Tag>} />
        ))}
        {skills.missing.map((each) => (
          <li
            key={each.name}
            className="flex min-w-0 items-center gap-2 py-1 text-amber-600 dark:text-amber-400"
          >
            <CircleOffIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{each.name}</span>
            <span className="shrink-0 text-xs">{MISSING_LABEL[each.reason]}</span>
          </li>
        ))}
      </ul>
      {viewing !== undefined && catalog.data !== undefined && skill === undefined ? (
        <p role="alert" className="mt-1 text-xs text-muted-foreground">
          {viewing} is no longer in this project's skills.
        </p>
      ) : null}
      <SkillSheet
        projectId={projectId}
        skill={skill}
        state={undefined}
        onClose={() => setViewing(undefined)}
        returnTo={opener}
      />
    </>
  );
}

/** The skills picked for the thread, those it read during runs, and picked ones it could not load (SP-11). */
export function SkillsSection({
  projectId,
  threadId,
  skills,
}: {
  projectId: string;
  threadId: string;
  skills: ThreadSkillsView;
}) {
  const { picked, read, missing } = skills;
  if (picked.length + read.length + missing.length === 0) return null;
  const parts = [
    picked.length === 0 ? null : `${picked.length} picked`,
    read.length === 0 ? null : `${read.length} read`,
  ].filter((part) => part !== null);
  return (
    <Fold
      fold="skills"
      threadId={threadId}
      icon={BookOpenIcon}
      title="Skills"
      summary={
        <>
          {parts.join(" · ")}
          {missing.length === 0 ? null : (
            <>
              {parts.length === 0 ? null : " · "}
              <Attention>{missing.length} off</Attention>
            </>
          )}
        </>
      }
    >
      <SkillsList projectId={projectId} skills={skills} />
    </Fold>
  );
}
