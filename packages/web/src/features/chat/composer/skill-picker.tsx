import { Spinner } from "@/components/ui/spinner";
import { useProjectSkills } from "@/features/skills/queries";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type { SkillView } from "@pi-canopy/shared/installs/skills-extensions";
import { flushSync } from "react-dom";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";

/** The `/word` the caret is on: its skill query and where it sits in the draft. */
export interface SlashToken {
  query: string;
  /** Index of the `/`. */
  start: number;
  /** Index of the caret; the word ends here, and text after it stays as it is. */
  end: number;
}

/**
 * The skill query when the caret ends a `/` word (FR-S6, F54): `/`, `/td`, or pi's `/skill:td`,
 * at the start of the draft or after whitespace. Undefined otherwise, so a space or a new line
 * closes the picker, and a path (`a/b`, `/usr/bin`) never opens it. `caret` defaults to the end.
 */
export function slashQuery(text: string, caret = text.length): SlashToken | undefined {
  const match = /(?:^|\s)(\/(?:skill:)?([^\s/]*))$/.exec(text.slice(0, caret));
  const [, word, query] = match ?? [];
  if (word === undefined || query === undefined) return undefined;
  return { query, start: caret - word.length, end: caret };
}

/**
 * The draft after a pick (F54): `ref` replaces the typed `/word` and the rest stays. The caret
 * lands after the ref. When a space already follows, the ref's own trailing space is dropped.
 */
export function insertSkillRef(
  text: string,
  token: SlashToken,
  ref: string,
): { text: string; caret: number } {
  const rest = text.slice(token.end);
  const inserted = /^\s/.test(rest) ? ref.trimEnd() : ref;
  return {
    text: `${text.slice(0, token.start)}${inserted}${rest}`,
    caret: token.start + inserted.length,
  };
}

/** pi's reference prefix, without its colon: `/s`…`/skill` may be the start of `/skill:`. */
const SKILL_PREFIX = "skill";

/**
 * The present skills that aren't Off (Auto or Manual) that match `query`: name prefix first, then name, then description.
 * A query that is the start of `skill` (`/skil`, typed toward `/skill:`) also lists every other
 * skill after those matches, so the list doesn't vanish halfway through the prefix.
 */
export function matchSkills(skills: readonly SkillView[], query: string): SkillView[] {
  const needle = query.toLowerCase();
  const usable = skills.filter((skill) => skill.mode !== "off" && !skill.missing);
  const typingPrefix = needle !== "" && SKILL_PREFIX.startsWith(needle);
  const rank = (skill: SkillView) => {
    const name = skill.name.toLowerCase();
    if (name.startsWith(needle)) return 0;
    if (name.includes(needle)) return 1;
    if (skill.description.toLowerCase().includes(needle)) return 2;
    if (typingPrefix) return 3;
    return 4;
  };
  return usable
    .map((skill) => ({ skill, rank: rank(skill) }))
    .filter(({ rank }) => rank < 4)
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ skill }) => skill);
}

/**
 * What a pick puts in the draft (F26): pi's short `/skill:name` reference and a space, so the
 * message follows it. The server inlines the skill's text for the model at send
 * (`server/src/features/skills/skill-refs.ts`); the message keeps the short reference.
 */
export function skillPickRef(skill: Pick<SkillView, "name">): string {
  return `/skill:${skill.name} `;
}

/** One `/` row from a list other than the project's skills, e.g. a Terminal tab's pi commands. */
export interface SlashCommand {
  /** Without the slash: `review`, `skill:tdd`. A pick inserts `/name `. */
  readonly name: string;
  readonly description?: string;
  /** A short word on the row's right: `skill`, `prompt`, `extension`, `built-in`. */
  readonly tag: string;
  /** Runs in place of inserting: the typed `/word` is removed from the draft. */
  readonly run?: () => void;
}

/** The `/` list the picker shows in place of the project's skills. */
export interface SlashCommands {
  /** Undefined while loading. */
  readonly items: readonly SlashCommand[] | undefined;
  readonly error: unknown;
  /** The picker opened: start loading the list. Called on every open. */
  readonly load: () => void;
}

/**
 * The commands that match `query`: name prefix first (a `skill:` name also by the part after the
 * colon), then name, then description.
 */
export function matchCommands(commands: readonly SlashCommand[], query: string): SlashCommand[] {
  const needle = query.toLowerCase();
  const rank = (command: SlashCommand) => {
    const name = command.name.toLowerCase();
    const bare = name.slice(name.indexOf(":") + 1);
    if (name.startsWith(needle) || bare.startsWith(needle)) return 0;
    if (name.includes(needle)) return 1;
    if (command.description?.toLowerCase().includes(needle)) return 2;
    return 3;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter(({ rank }) => rank < 3)
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ command }) => command);
}

/** A row of the list, from a skill or a command. */
interface Row {
  readonly key: string;
  readonly name: string;
  readonly description: string | undefined;
  readonly tag: string | undefined;
  /** What a pick does: insert text at the `/word`, or run a control. */
  readonly action: { readonly insert: string } | { readonly run: () => void };
}

const skillRow = (skill: SkillView): Row => ({
  key: skill.name,
  name: skill.name,
  description: skill.description === "" ? undefined : skill.description,
  tag: undefined,
  action: { insert: skillPickRef(skill) },
});

const commandRow = (command: SlashCommand): Row => ({
  key: `${command.tag}:${command.name}`,
  name: command.name,
  description: command.description,
  tag: command.tag,
  action: command.run === undefined ? { insert: `/${command.name} ` } : { run: command.run },
});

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
    /** Track the caret, so the picker reads the `/word` it is on. */
    onInput: (event: SyntheticEvent<HTMLTextAreaElement>) => void;
    onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => void;
  };
  /** The list, plus a polite status that reads out how many skills match. */
  list: ReactNode;
}

/**
 * The `/` skill picker (FR-S6). Typing `/` at the start of the draft or after whitespace lists the
 * skills enabled for the project; more letters filter it. A pick replaces the `/word` before the
 * caret with `/skill:name` and keeps the rest of the draft (F54).
 * Without a `projectId` (a composer outside a project route) it never opens.
 *
 * With `commands` it lists those instead (a Terminal tab's pi commands): a pick inserts `/name `,
 * or runs the command's control and removes the typed `/word`.
 */
export function useSkillPicker({
  projectId,
  text,
  onPick,
  commands,
}: {
  projectId: string | undefined;
  text: string;
  onPick: (nextText: string) => void;
  commands?: SlashCommands;
}): SkillPicker {
  const listId = useId();
  // The caret, with the draft it was read on. A draft changed some other way (a pick, a clear)
  // has no caret yet: read it as at the end.
  const [selection, setSelection] = useState({ text: "", caret: 0 });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const caret = selection.text === text ? selection.caret : text.length;
  const token =
    projectId === undefined && commands === undefined ? undefined : slashQuery(text, caret);
  const query = token?.query;
  const trackCaret = (event: SyntheticEvent<HTMLTextAreaElement>) => {
    const box = event.currentTarget;
    textareaRef.current = box;
    setSelection({ text: box.value, caret: box.selectionStart });
  };
  // Esc closes the list for this exact draft; typing another letter opens it again.
  const [dismissedAt, setDismissedAt] = useState<string | undefined>();
  const [active, setActive] = useState({ query: "", index: 0 });
  const skills = useProjectSkills(projectId ?? "", {
    enabled: commands === undefined && projectId !== undefined && query !== undefined,
  });
  const open = query !== undefined && dismissedAt !== text;
  const load = commands?.load;
  useEffect(() => {
    if (open) load?.();
  }, [open, load]);
  const loaded = commands === undefined ? skills.data?.skills : commands.items;
  const loadError =
    commands === undefined ? (skills.isError ? skills.error : null) : commands.error;
  const noun = commands === undefined ? "skill" : "command";
  let matches: Row[] = [];
  if (open && query !== undefined) {
    matches =
      commands === undefined
        ? matchSkills(skills.data?.skills ?? [], query).map(skillRow)
        : matchCommands(commands.items ?? [], query).map(commandRow);
  }
  const index =
    active.query === query ? Math.min(active.index, Math.max(0, matches.length - 1)) : 0;
  const optionId = (i: number) => `${listId}-option-${i}`;

  const showList = open && (matches.length > 0 || loaded === undefined || Boolean(loadError));

  const pick = (row: Row) => {
    if (token === undefined) return;
    const { action } = row;
    if ("run" in action) {
      // A control: drop the typed `/word` and its following space, then run it.
      const rest = text.slice(token.end).replace(/^ /, "");
      onPick(`${text.slice(0, token.start)}${rest}`);
      action.run();
      return;
    }
    const next = insertSkillRef(text, token, action.insert);
    // F57: commit the new draft now and place the caret in this same event, so a key typed before
    // the next frame lands after the ref instead of at the end where React's value write left it.
    flushSync(() => onPick(next.text));
    const box = textareaRef.current;
    if (box === null) return;
    box.focus();
    box.setSelectionRange(next.caret, next.caret);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Keys pass through when no list shows, so arrows still move the caret in a long draft.
    if (!showList || event.nativeEvent.isComposing) return false;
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
        const row = matches[index];
        if (row === undefined) {
          // Nothing to pick: Enter sends `/word` as typed, Tab moves focus as usual.
          return false;
        }
        pick(row);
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

  return {
    open: showList,
    onKeyDown,
    textboxProps: {
      "aria-controls": showList ? listId : undefined,
      "aria-autocomplete": "list",
      "aria-activedescendant": showList && matches.length > 0 ? optionId(index) : undefined,
      onInput: trackCaret,
      onSelect: trackCaret,
    },
    list: (
      <>
        <p role="status" className="sr-only">
          {showList && matches.length > 0
            ? `${matches.length} ${matches.length === 1 ? noun : `${noun}s`}. Up and down to choose, Enter to insert, Escape to close.`
            : ""}
        </p>
        {showList ? (
          <SkillList
            id={listId}
            matches={matches}
            activeIndex={index}
            optionId={optionId}
            noun={noun}
            loading={loaded === undefined && !loadError}
            error={loadError}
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
  noun,
  loading,
  error,
  onHover,
  onPick,
}: {
  id: string;
  matches: readonly Row[];
  activeIndex: number;
  optionId: (index: number) => string;
  noun: string;
  loading: boolean;
  error: unknown;
  onHover: (index: number) => void;
  onPick: (row: Row) => void;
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
          <span className="text-destructive">
            Couldn't load {noun}s: {errorMessage(error)}
          </span>
        ) : (
          <>
            <Spinner /> Loading {noun}s…
          </>
        )}
      </div>
    );
  }
  return (
    <ul
      id={id}
      // The ARIA listbox pattern: the textarea owns the keyboard through aria-activedescendant.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role
      role="listbox"
      aria-label={noun === "skill" ? "Skills" : "Commands"}
      className="max-h-[min(16rem,40dvh)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 text-popover-foreground shadow-sm"
    >
      {matches.map((row, index) => {
        const active = index === activeIndex;
        return (
          // ARIA option: keys go to the textarea (aria-activedescendant); the click is for mouse and touch.
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events
          <li
            key={row.key}
            id={optionId(index)}
            ref={active ? activeRef : undefined}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role
            role="option"
            aria-selected={active}
            // Keep focus in the textarea, so the caret stays and the keyboard stays up on a phone.
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => {
              if (!active) onHover(index);
            }}
            onClick={() => onPick(row)}
            className={cn(
              "flex min-h-11 cursor-pointer flex-col justify-center gap-0.5 rounded-lg px-2.5 py-1.5 select-none [-webkit-tap-highlight-color:transparent]",
              active && "bg-accent text-accent-foreground",
            )}
          >
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate font-mono text-sm font-medium">{row.name}</span>
              {row.tag === undefined ? null : (
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">{row.tag}</span>
              )}
            </span>
            {row.description ? (
              <span className="line-clamp-2 text-xs text-muted-foreground">{row.description}</span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
