import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LockKeyholeIcon } from "lucide-react";
import { useRef, useState } from "react";
import { signInWithPin } from "./auth-api";
import { pinErrorText } from "./pin-error";
import { sessionQueryKey } from "./session";

/** Signs in a browser on the machine canopy runs on. Other devices never see it (spec §8). */
export function PinScreen({
  command,
}: {
  /** Runs canopy's commands on this server's data. */
  command: string;
}) {
  const queryClient = useQueryClient();
  const [pin, setPin] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const signIn = useMutation({
    mutationFn: signInWithPin,
    onSuccess: async (result) => {
      if (result.kind === "signed-in") {
        // `AuthGate` lets the app in once the session is there.
        await queryClient.invalidateQueries({ queryKey: sessionQueryKey, exact: true });
        return;
      }
      setPin("");
      input.current?.focus();
    },
  });
  const error = signIn.isPending ? null : pinErrorText(signIn);

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Empty className="max-w-md">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LockKeyholeIcon />
          </EmptyMedia>
          <EmptyTitle>Enter your PIN</EmptyTitle>
          <EmptyDescription>
            Forgot it? Run <code>{command} pin</code> to choose a new one.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <form
            className="flex w-full max-w-60 flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (pin !== "" && !signIn.isPending) signIn.mutate(pin);
            }}
          >
            <Field data-invalid={error !== null}>
              <FieldLabel htmlFor="pin">PIN</FieldLabel>
              <Input
                ref={input}
                id="pin"
                // Not type="password": while one has focus, macOS turns on Secure Input, and window
                // managers such as AeroSpace stop getting their shortcuts.
                type="text"
                className="[-webkit-text-security:disc]"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                // eslint-disable-next-line jsx-a11y/no-autofocus -- the PIN is all this screen is for.
                autoFocus
                maxLength={32}
                value={pin}
                aria-invalid={error !== null}
                aria-describedby={error === null ? undefined : "pin-error"}
                onChange={(event) => setPin(event.target.value)}
              />
              {error === null ? null : <FieldError id="pin-error">{error}</FieldError>}
            </Field>
            <Button type="submit" disabled={pin === "" || signIn.isPending}>
              Sign in
            </Button>
          </form>
        </EmptyContent>
      </Empty>
    </main>
  );
}
