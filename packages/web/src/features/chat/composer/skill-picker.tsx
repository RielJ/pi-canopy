import { Spinner } from "@/components/ui/spinner";
import { useProjectSkills } from "@/features/skills/queries";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type { SkillView } from "@pi-canopy/shared/skills/skill-view";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/**
 * The skill query when the whole draft is `/` plus one word (FR-S6): `/`, `/td`, or pi's
 * `/skill:td`. Undefined otherwise, so a space or a second line closes the picker.
 */
export function slashQuery(text: string): string | undefined {
  return /^\/(?:skill:)?(\S*)$/.exec(text)?.[1];
}

/** The enabled, present skills that match `query`: name prefix first, then name, then description. */
export function matchSkills(skills: readonly SkillView[], query: string): SkillView[] {
  const needle = query.toLowerCase();
  const usable = skills.filter((skill) => skill.enabled && !skill.missing);
  const rank = (skill: SkillView) => {
    const name = skill.name.toLowerCase();
    if (name.startsWith(needle)) return 0;
    if (name.includes(needle)) return 1;
    if (skill.description.toLowerCase().includes(needle)) return 2;
    return 3;
  };
  return usable
    .map((skill) => ({ skill, rank: rank(skill) }))
    .filter(({ rank }) => rank < 3)
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ skill }) => skill);
}

/**
 * The `<skill name location>` block a pick puts at the start of the message: the shape of pi's
 * `/skill:name` and the server's `skillBlock` (`server/src/features/skills/thread-skills.ts`).
 * The browser has no route that reads a file outside the project, so the block carries the
 * `SKILL.md` path instead of its body and the agent reads the file from `location`.
 */
export function skillPickBlock(skill: Pick<SkillView, "name" | "path">): string {
  const baseDir = skill.path.slice(0, skill.path.lastIndexOf("/")) || "/";
  return `<skill name="${skill.name}" location="${skill.path}">\nReferences are relative to ${baseDir}.\n</skill>\n\n`;
}

export interface SkillPicker {
  /** True while the list shows. */
  open: boolean;
  /** Arrow keys move, Enter or Tab picks, Esc closes. Returns true when it used the key. */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /**
   * Spread on the textarea. It keeps its `textbox` role (a multi-line message box, and what
   * tests and the journey find it by); `aria-autocomplete`, `aria-controls` and
   * `aria-activedescendant` are valid on a textbox and tie it to the list.
   */
  textboxProps: {
    "aria-controls": string | undefined;
    "aria-autocomplete": "list";
    "aria-activedescendant": string | undefined;
  };
  /** The list, plus a polite status that reads out how many skills match. */
  list: ReactNode;
}

/**
 * The `/` skill picker (FR-S6). Typing `/` at the start of an empty draft lists the skills enabled
 * for the project; more letters filter it. A pick replaces the `/word` with the skill block.
 * Without a `projectId` (a composer outside a project route) it never opens.
 */
export function useSkillPicker({
  projectId,
  text,
  onPick,
}: {
  projectId: string | undefined;
  text: string;
  onPick: (nextText: string) => void;
}): SkillPicker {
  const listId = useId();
  const query = projectId === undefined ? undefined : slashQuery(text);
  // Esc closes the list for this exact draft; typing another letter opens it again.
  const [dismissedAt, setDismissedAt] = useState<string | undefined>();
  const [active, setActive] = useState({ query: "", index: 0 });
  const skills = useProjectSkills(projectId ?? "", {
    enabled: projectId !== undefined && query !== undefined,
  });
  const open = query !== undefined && dismissedAt !== text;
  const matches =
    open && query !== undefined && skills.data ? matchSkills(skills.data.skills, query) : [];
  const index =
    active.query === query ? Math.min(active.index, Math.max(0, matches.length - 1)) : 0;
  const optionId = (i: number) => `${listId}-option-${i}`;

  const pick = (skill: SkillView) => onPick(skillPickBlock(skill));

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.nativeEvent.isComposing) return false;
    const move = (delta: number) => {
      if (matches.length === 0) return;
      const next = (index + delta + matches.length) % matches.length;
      setActive({ query: query ?? "", index: next });
    };
    switch (event.key) {
      case "ArrowDown":
        move(1);
        break;
      case "ArrowUp":
        move(-1);
        break;
      case "Enter":
      case "Tab": {
        if (event.shiftKey) return false;
        const skill = matches[index];
        if (skill === undefined) {
          // Nothing to pick: Enter sends `/word` as typed, Tab moves focus as usual.
          return false;
        }
        pick(skill);
        break;
      }
      case "Escape":
        setDismissedAt(text);
        break;
      default:
        return false;
    }
    event.preventDefault();
    return true;
  };

  const showList = open && (matches.length > 0 || skills.data === undefined || skills.isError);
  return {
    open: showList,
    onKeyDown,
    textboxProps: {
      "aria-controls": showList ? listId : undefined,
      "aria-autocomplete": "list",
      "aria-activedescendant": showList && matches.length > 0 ? optionId(index) : undefined,
    },
    list: (
      <>
        <p role="status" className="sr-only">
          {showList && matches.length > 0
            ? `${matches.length} ${matches.length === 1 ? "skill" : "skills"}. Up and down to choose, Enter to insert, Escape to close.`
            : ""}
        </p>
        {showList ? (
          <SkillList
            id={listId}
            matches={matches}
            activeIndex={index}
            optionId={optionId}
            loading={skills.data === undefined && !skills.isError}
            error={skills.isError ? skills.error : null}
            onHover={(i) => setActive({ query: query ?? "", index: i })}
            onPick={pick}
          />
        ) : null}
      </>
    ),
  };
}

function SkillList({
  id,
  matches,
  activeIndex,
  optionId,
  loading,
  error,
  onHover,
  onPick,
}: {
  id: string;
  matches: readonly SkillView[];
  activeIndex: number;
  optionId: (index: number) => string;
  loading: boolean;
  error: unknown;
  onHover: (index: number) => void;
  onPick: (skill: SkillView) => void;
}) {
  const activeRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);
  if (loading || error) {
    return (
      <div
        id={id}
        role="status"
        className="flex items-center gap-2 rounded-xl border bg-popover px-3 py-2.5 text-sm text-muted-foreground shadow-sm"
      >
        {error ? (
          <span className="text-destructive">Couldn't load skills: {errorMessage(error)}</span>
        ) : (
          <>
            <Spinner /> Loading skills…
          </>
        )}
      </div>
    );
  }
  return (
    <ul
      id={id}
      role="listbox"
      aria-label="Skills"
      className="max-h-[min(16rem,40dvh)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 text-popover-foreground shadow-sm"
    >
      {matches.map((skill, index) => {
        const active = index === activeIndex;
        return (
          <li
            key={skill.name}
            id={optionId(index)}
            ref={active ? activeRef : undefined}
            role="option"
            aria-selected={active}
            // Keep focus in the textarea, so the caret stays and the keyboard stays up on a phone.
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => {
              if (!active) onHover(index);
            }}
            onClick={() => onPick(skill)}
            className={cn(
              "flex min-h-11 cursor-pointer flex-col justify-center gap-0.5 rounded-lg px-2.5 py-1.5 select-none [-webkit-tap-highlight-color:transparent]",
              active && "bg-accent text-accent-foreground",
            )}
          >
            <span className="truncate font-mono text-sm font-medium">{skill.name}</span>
            {skill.description ? (
              <span className="line-clamp-2 text-xs text-muted-foreground">
                {skill.description}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
