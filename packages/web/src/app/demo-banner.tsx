import { ArrowUpRightIcon } from "lucide-react";

/** The public demo build (`just demo-build`) runs against mocks; a normal build never shows this. */
export const IS_DEMO = import.meta.env.MODE === "demo";

const INSTALL_DOCS_URL = "https://canopy.rielj.xyz/start/install/";

/**
 * A 2rem strip at the top of the app header in the public demo, so nobody mistakes the sample data
 * for a live server. `--app-header-h` (index.css) counts its height.
 */
export function DemoBanner() {
  return (
    <div
      role="note"
      className="flex h-8 items-center justify-center gap-x-3 border-b bg-primary/10 px-4 text-xs text-foreground"
    >
      <p className="min-w-0 truncate">
        <span className="font-semibold text-primary">Interactive demo</span>
        <span className="sr-only"> · mock data, simulated responses, no provider calls</span>
        <span aria-hidden className="max-sm:hidden">
          {" "}
          · mock data, simulated responses, no provider calls
        </span>
        <span aria-hidden className="sm:hidden">
          {" "}
          · no provider calls
        </span>
      </p>
      <a
        href={INSTALL_DOCS_URL}
        target="_blank"
        rel="noreferrer"
        className="flex shrink-0 items-center gap-0.5 rounded-sm font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Run it yourself
        <ArrowUpRightIcon aria-hidden className="size-3" />
      </a>
    </div>
  );
}
