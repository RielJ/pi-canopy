import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { readOneTimeToken, verifyOneTimeToken } from "./auth-api";
import { PairDeviceScreen } from "./pair-device-screen";
import { pairErrorText } from "./pair-error";
import { setSession, useSession } from "./session";

/**
 * `/pair#ott=<token>`. Reads the one-time token from the fragment, removes the fragment from the
 * URL at once, and posts the token to better-auth. The server answers with an httpOnly session
 * cookie, so the token is never stored on the client.
 */
export function PairPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const session = useSession();
  const verify = useMutation({
    mutationFn: verifyOneTimeToken,
    onSuccess: (paired) => {
      setSession(queryClient, paired);
      // `/chats` is a legacy path: the app redirects it to the start project's chats (FR-P4).
      void navigate({ to: "/$", params: { _splat: "chats" }, replace: true });
    },
  });

  // Read once on mount; the fragment is gone after the effect below.
  const [token] = useState(() => readOneTimeToken(window.location.hash));
  // StrictMode replays effects; the single-use token must be posted once.
  const posted = useRef(false);
  useEffect(() => {
    if (window.location.hash) {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
    }
    if (token && !posted.current) {
      posted.current = true;
      verify.mutate(token);
    }
  }, [token, verify]);

  if (token && (verify.isIdle || verify.isPending || verify.isSuccess)) {
    return (
      <main className="flex min-h-dvh items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        Pairing this device…
      </main>
    );
  }

  if (verify.isError) {
    return (
      <PairDeviceScreen>
        <Alert variant="destructive" className="text-left">
          <AlertTitle>This pair link didn't work</AlertTitle>
          <AlertDescription>{pairErrorText(verify.error)}</AlertDescription>
        </Alert>
      </PairDeviceScreen>
    );
  }

  if (session.data) return <Navigate to="/$" params={{ _splat: "chats" }} replace />;
  return <PairDeviceScreen />;
}
