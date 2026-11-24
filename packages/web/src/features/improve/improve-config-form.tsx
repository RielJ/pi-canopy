import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { useState } from "react";
import { useSetImproveConfig } from "./queries";

/**
 * W13.2: no repo path yet. The path is saved through `PUT /improve/config`; the server validates
 * it like a new chat's repo (FR-1), and its error shows inline under the input.
 */
export function ImproveConfigForm() {
  const save = useSetImproveConfig();
  const requestIdFor = useRequestId();
  const [repoPath, setRepoPath] = useState("");
  const [localError, setLocalError] = useState<string | undefined>();
  const error = localError ?? (save.isError ? errorMessage(save.error) : undefined);

  return (
    <form
      noValidate
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:p-6"
      onSubmit={(event) => {
        event.preventDefault();
        const path = repoPath.trim();
        if (!path.startsWith("/")) {
          setLocalError("Enter an absolute path, starting with /.");
          return;
        }
        setLocalError(undefined);
        save.mutate({ repoPath: path, requestId: requestIdFor(path) });
      }}
    >
      <h2 className="text-base font-semibold tracking-tight text-balance">
        Point Improve at a pi-canopy checkout
      </h2>
      <FieldGroup>
        <Field data-invalid={error === undefined ? undefined : true}>
          <FieldLabel htmlFor="improve-repo">Repo path</FieldLabel>
          <Input
            id="improve-repo"
            placeholder="/Users/you/code/pi-canopy"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="font-mono"
            aria-invalid={error === undefined ? undefined : true}
            value={repoPath}
            onChange={(event) => {
              setRepoPath(event.target.value);
              setLocalError(undefined);
            }}
          />
          <FieldDescription>
            Improve threads branch from this git checkout of pi-canopy.
          </FieldDescription>
          <FieldError>{error}</FieldError>
        </Field>
      </FieldGroup>
      <Button type="submit" className="self-end" disabled={save.isPending}>
        {save.isPending ? <Spinner data-icon="inline-start" /> : null}
        Save
      </Button>
    </form>
  );
}
