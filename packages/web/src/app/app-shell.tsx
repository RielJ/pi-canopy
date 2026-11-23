import { APP_NAME } from "@/app/app-name";
import { Link } from "@tanstack/react-router";
import { MessagesSquareIcon, NetworkIcon } from "lucide-react";
import type { ReactNode } from "react";

const navLinkClass =
  "flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm text-muted-foreground transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[status=active]:bg-accent data-[status=active]:text-foreground [@media(hover:hover)]:hover:text-foreground";

/** Top bar plus content. One layout for phone and desktop; the bar respects the notch. */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-10 border-b bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex h-14 w-full max-w-5xl items-center gap-2 px-[max(1rem,env(safe-area-inset-left))] sm:gap-6">
          <Link to="/chats" className="flex items-center gap-2 font-semibold tracking-tight">
            <span aria-hidden className="size-2.5 rounded-full bg-primary" />
            {APP_NAME}
          </Link>
          <nav aria-label="Main" className="ml-auto flex items-center gap-1 sm:ml-0">
            <Link to="/" className={navLinkClass} activeOptions={{ exact: true }}>
              <NetworkIcon aria-hidden className="size-4" />
              Graph
            </Link>
            <Link to="/chats" className={navLinkClass}>
              <MessagesSquareIcon aria-hidden className="size-4" />
              Chats
            </Link>
          </nav>
        </div>
      </header>
      <main className="flex flex-1 flex-col pb-[env(safe-area-inset-bottom)]">{children}</main>
    </div>
  );
}
