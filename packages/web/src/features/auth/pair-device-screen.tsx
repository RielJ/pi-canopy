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
  canUsePin = false,
}: {
  children?: ReactNode;
  /** This tailnet device was signed out in Settings, so Tailscale sign-in won't let it back in. */
  signedOut?: boolean;
  /** This browser runs on canopy's machine, where a PIN would work, and none is set. */
  canUsePin?: boolean;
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
            Open a pair link: the server prints one when it starts, and <code>
              bun canopy pair
            </code>{" "}
            prints a new one. Each link works once and expires after 5 minutes.
          </EmptyDescription>
          {canUsePin ? (
            <EmptyDescription>
              On this machine you can use a PIN instead. Run <code>bun canopy pin</code> to choose
              one, then reload this page.
            </EmptyDescription>
          ) : null}
        </EmptyHeader>
        {children ? <EmptyContent>{children}</EmptyContent> : null}
      </Empty>
    </main>
  );
}
