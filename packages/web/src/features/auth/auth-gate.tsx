import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { ReactNode } from "react";
import { PairDeviceScreen } from "./pair-device-screen";
import { PinScreen } from "./pin-screen";
import { usePinStatus, useSession, useTailscaleSignIn } from "./session";

/** Renders `children` only with a valid session; otherwise the PIN or pair screen (spec §8). */
export function AuthGate({ children }: { children: ReactNode }) {
  const session = useSession();
  const tailscale = useTailscaleSignIn({ enabled: session.data === null });

  const pin = usePinStatus({ enabled: session.data === null });

  // The Tailscale attempt refetches the session before it settles, so a success never flashes the pair screen.
  if (session.isPending || (session.data === null && (tailscale.isPending || pin.isPending))) {
    return (
      <main className="flex min-h-dvh items-center justify-center">
        <Spinner className="text-muted-foreground" />
      </main>
    );
  }

  if (session.isError) {
    return (
      <main className="flex min-h-dvh items-center justify-center p-6">
        <Alert variant="destructive" className="max-w-md">
          <AlertTitle>Can't check this device's session</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            {errorMessage(session.error)}
            <Button variant="outline" size="sm" onClick={() => void session.refetch()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      </main>
    );
  }

  if (session.data === null) {
    if (pin.data?.set) return <PinScreen command={pin.data.command} />;
    return (
      <PairDeviceScreen
        signedOut={tailscale.data?.kind === "device-signed-out"}
        pinCommand={pin.data?.command}
      />
    );
  }
  return children;
}
