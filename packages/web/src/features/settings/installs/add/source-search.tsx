import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorCode, errorMessage } from "@/lib/api/errors";
import {
  SKILL_SEARCH_MIN_LENGTH,
  type InstallKind,
  type PackageSearchResult,
  type SkillSearchResult,
} from "@pi-canopy/shared/installs/install";
import { ArrowRightIcon, SearchIcon } from "lucide-react";
import { useId, useState } from "react";
import { pastedSource, SOURCE_FORMS_TEXT } from "./install-source";
import { usePackageCatalog, useSkillCatalog } from "./queries";
import { useDebouncedValue } from "./use-debounced-value";

/** FR-6: how long typing must pause before a catalog search goes out. */
export const SEARCH_DEBOUNCE_MS = 300;

const count = new Intl.NumberFormat("en", { notation: "compact" });

/**
 * The dialog's first step (W1–W3): search the catalog, or paste a source (FR-7). Picking a result
 * or submitting a pasted source calls `onPick` with the source to preview. Catalog text is
 * untrusted and is only ever rendered as text (§8).
 */
export function SourceSearch({
  kind,
  initialText = "",
  error,
  onPick,
}: {
  kind: InstallKind;
  initialText?: string;
  /** Why the last preview was refused, e.g. a source in none of the accepted forms. */
  error?: string;
  onPick: (source: string, text: string) => void;
}) {
  const inputId = useId();
  const [text, setText] = useState(initialText);
  const pasted = pastedSource(text);
  const q = useDebouncedValue(text.trim(), SEARCH_DEBOUNCE_MS);
  const skills = useSkillCatalog(
    q,
    kind === "skill" && pasted === null && q.length >= SKILL_SEARCH_MIN_LENGTH,
  );
  const packages = usePackageCatalog(q, kind === "package" && pasted === null);
  const search = kind === "skill" ? skills : packages;
  const tooShort = kind === "skill" && text.trim().length < SKILL_SEARCH_MIN_LENGTH;

  return (
    <div className="flex flex-col gap-4">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (pasted !== null) onPick(pasted, text);
        }}
      >
        <Field data-invalid={error !== undefined || undefined}>
          <FieldLabel htmlFor={inputId}>
            {kind === "skill"
              ? "Search skills.sh or paste a source"
              : "Search npm or paste a source"}
          </FieldLabel>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              id={inputId}
              type="search"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint={pasted === null ? "search" : "go"}
              // The dialog opens on this field; typing is the first thing to do.
              // eslint-disable-next-line jsx-a11y/no-autofocus -- see above.
              autoFocus
              value={text}
              aria-invalid={error !== undefined || undefined}
              placeholder={kind === "skill" ? "react, owner/repo…" : "pi-hello, npm:<name>…"}
              onChange={(event) => setText(event.target.value)}
            />
          </InputGroup>
          {error === undefined ? (
            <FieldDescription>Paste {SOURCE_FORMS_TEXT}.</FieldDescription>
          ) : (
            <FieldError>{error}</FieldError>
          )}
        </Field>
      </form>

      {pasted !== null ? (
        <Button type="button" className="justify-between" onClick={() => onPick(pasted, text)}>
          <span className="truncate">Preview {pasted}</span>
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
      ) : tooShort ? (
        <p className="text-sm text-muted-foreground">
          Type at least {SKILL_SEARCH_MIN_LENGTH} characters to search.
        </p>
      ) : search.isError ? (
        <Alert variant="destructive">
          <AlertTitle>
            {apiErrorCode(search.error) === "catalog_unavailable"
              ? `Search is unavailable`
              : "Search failed"}
          </AlertTitle>
          <AlertDescription>
            {errorMessage(search.error)} You can still paste a source.
          </AlertDescription>
        </Alert>
      ) : search.data === undefined ? (
        <SearchSkeleton />
      ) : search.data.results.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No {kind === "skill" ? "skills" : "packages"} match “{q}”. Try another word, or paste a
          source.
        </p>
      ) : (
        <ul
          aria-label="Search results"
          aria-busy={search.isFetching || q !== text.trim()}
          className="-mx-2 flex flex-col"
        >
          {kind === "skill"
            ? skills.data?.results.map((hit) => (
                <SkillHit key={hit.id} hit={hit} onPick={() => onPick(hit.id, text)} />
              ))
            : packages.data?.results.map((hit) => (
                <PackageHit
                  key={hit.name}
                  hit={hit}
                  onPick={() => onPick(`npm:${hit.name}`, text)}
                />
              ))}
        </ul>
      )}
    </div>
  );
}

function SearchSkeleton() {
  return (
    <div aria-label="Searching" className="flex flex-col gap-3">
      <Skeleton className="h-10" />
      <Skeleton className="h-10" />
      <Skeleton className="h-10" />
    </div>
  );
}

function HitButton({ onPick, children }: { onPick: () => void; children: React.ReactNode }) {
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="flex w-full min-w-0 items-start gap-3 rounded-lg px-2 py-2.5 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {children}
      </button>
    </li>
  );
}

export function SkillHit({ hit, onPick }: { hit: SkillSearchResult; onPick: () => void }) {
  return (
    <HitButton onPick={onPick}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium" title={hit.name}>
          {hit.name}
        </span>
        <span className="truncate text-xs text-muted-foreground" title={hit.source}>
          {hit.source}
        </span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {count.format(hit.installs)} installs
      </span>
    </HitButton>
  );
}

function PackageHit({ hit, onPick }: { hit: PackageSearchResult; onPick: () => void }) {
  return (
    <HitButton onPick={onPick}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium" title={hit.name}>
            {hit.name}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{hit.version}</span>
        </span>
        {hit.description.length > 0 ? (
          <span className="line-clamp-2 text-xs text-muted-foreground">{hit.description}</span>
        ) : null}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {hit.weeklyDownloads === null ? "—" : `${count.format(hit.weeklyDownloads)}/wk`}
      </span>
    </HitButton>
  );
}
