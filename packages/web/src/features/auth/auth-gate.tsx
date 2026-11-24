import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { ReactNode } from "react";
import { PairDeviceScreen } from "./pair-device-screen";
import { useSession } from "./session";

/** Renders `children` only with a valid session; otherwise the pair screen (spec §8). */
export function AuthGate({ children }: { children: ReactNode }) {
  const session = useSession();

  if (session.isPending) {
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

  if (session.data === null) return <PairDeviceScreen />;
  return children;
}
