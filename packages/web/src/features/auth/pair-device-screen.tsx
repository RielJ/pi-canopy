import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { LinkIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Shown when this device has no session and must open the server's pair link (spec §8). */
export function PairDeviceScreen({
  children,
  signedOut = false,
  pinCommand,
}: {
  children?: ReactNode;
  /** This tailnet device was signed out in Settings, so Tailscale sign-in won't let it back in. */
  signedOut?: boolean;
  /**
   * Runs canopy's commands on this server's data. Present when this browser runs on canopy's
   * machine, where a PIN would work, and none is set.
   */
  pinCommand?: string;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Empty className="max-w-md">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LinkIcon />
          </EmptyMedia>
          <EmptyTitle>Pair this device</EmptyTitle>
          <EmptyDescription>
            {signedOut ? "This device was signed out. " : ""}
            Open a pair link: the server prints one when it starts, and{" "}
            <code>{pinCommand ?? "bun canopy"} pair</code> prints a new one. Each link works once
            and expires after 5 minutes.
          </EmptyDescription>
          {pinCommand ? (
            <EmptyDescription>
              On this machine you can use a PIN instead. Run <code>{pinCommand} pin</code> to choose
              one, then reload this page.
            </EmptyDescription>
          ) : null}
        </EmptyHeader>
        {children ? <EmptyContent>{children}</EmptyContent> : null}
      </Empty>
    </main>
  );
}
