import { PlayIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { errorMessage } from "@/lib/api/errors";

/** The frame every step of the Ready to build card shares. */
export function BuildFrame({
  title,
  takesFocus = false,
  error,
  children,
}: {
  title: string;
  /** For a step the user went to: the button that led here is gone, and focus with it. */
  takesFocus?: boolean;
  error: Error | null;
  children: ReactNode;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (takesFocus) heading.current?.focus();
  }, [takesFocus]);
  return (
    <section
      aria-labelledby={id}
      data-role="build-card"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-primary/50 bg-card p-4"
    >
      <h3
        id={id}
        ref={heading}
        tabIndex={-1}
        className="flex items-center gap-2 text-sm font-semibold outline-none"
      >
        <PlayIcon aria-hidden className="size-4 shrink-0 text-primary" />
        {title}
      </h3>
      {children}
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(error)}
        </p>
      )}
    </section>
  );
}
