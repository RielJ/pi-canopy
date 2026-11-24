import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api/errors";
import { useEffect, useId, useRef, useState } from "react";
import type { z } from "zod";
import { formatConfig, parseConfig } from "./config-json";

/**
 * The raw JSON config (FR-U3): a monospace text area, checked with `schema` before `onSave`. Invalid
 * JSON and schema errors list under the field with their paths; nothing is sent until it parses.
 */
export function ConfigEditor<S extends z.ZodType>({
  label,
  schema,
  value,
  onSave,
  saving,
  saveError,
  autoFocus = false,
}: {
  label: string;
  schema: S;
  value: z.output<S>;
  onSave: (value: z.output<S>) => void;
  saving: boolean;
  saveError: unknown;
  autoFocus?: boolean;
}) {
  const id = useId();
  const initial = formatConfig(value);
  const [text, setText] = useState(initial);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    ref.current?.scrollIntoView({ block: "start" });
    ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  const dirty = text !== initial;
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const result = parseConfig(text, schema);
        if (!result.ok) {
          setErrors(result.errors);
          return;
        }
        setErrors([]);
        onSave(result.value);
      }}
    >
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Textarea
        ref={ref}
        id={id}
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-invalid={errors.length > 0}
        aria-describedby={errors.length > 0 ? `${id}-errors` : undefined}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={14}
        className="min-h-64 font-mono text-base leading-relaxed md:text-xs"
      />
      {errors.length > 0 ? (
        <ul
          id={`${id}-errors`}
          role="alert"
          aria-label="Config errors"
          className="flex flex-col gap-1 font-mono text-xs text-destructive"
        >
          {errors.map((error) => (
            <li key={error} className="break-words">
              {error}
            </li>
          ))}
        </ul>
      ) : null}
      {saveError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(saveError)}
        </p>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="ghost"
          disabled={!dirty}
          onClick={() => {
            setText(initial);
            setErrors([]);
          }}
          className="h-11 md:h-9"
        >
          Revert
        </Button>
        {/* Filled only with changes to save, like the General form's Save. */}
        <Button
          type="submit"
          variant={dirty ? "default" : "secondary"}
          disabled={!dirty || saving}
          className="h-11 md:h-9"
        >
          {saving ? <Spinner /> : null}
          Save config
        </Button>
      </div>
    </form>
  );
}
