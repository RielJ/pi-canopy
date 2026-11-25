import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { apiErrorCode, errorMessage } from "@/lib/api/errors";
import { zodResolver } from "@hookform/resolvers/zod";
import { CreateRootRequestSchema, type CreateRootResponse } from "@pi-canopy/shared/api/endpoints";
import { useNavigate } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { useCreateRoot, type CreateRootInput } from "./queries";

const fields = CreateRootRequestSchema.shape;

/**
 * W1 form. Title and repo path pipe into the shared request schema, with friendlier messages first. The optional fields are
 * text inputs, so an empty string means "not set" and is dropped before the request.
 */
export const CreateRootFormSchema = z.object({
  title: z.string().trim().min(1, "Enter a title.").pipe(fields.title.unwrap()),
  repoPath: z.string().trim().min(1, "Enter the repo path.").pipe(fields.repoPath),
  baseBranch: z.string().trim(),
  message: z.string().trim(),
});
type CreateRootFormInput = z.input<typeof CreateRootFormSchema>;
type CreateRootFormValues = z.output<typeof CreateRootFormSchema>;

const EMPTY_FORM: CreateRootFormInput = { title: "", repoPath: "", baseBranch: "", message: "" };

function toRequest(values: CreateRootFormValues): CreateRootInput {
  return {
    title: values.title,
    repoPath: values.repoPath,
    baseBranch: values.baseBranch || undefined,
    message: values.message || undefined,
  };
}

export function CreateRootDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs after a root is created, instead of opening its HEAD chat. */
  onCreated?: (root: CreateRootResponse) => void;
}) {
  const navigate = useNavigate();
  const createRoot = useCreateRoot();
  const form = useForm<CreateRootFormInput, unknown, CreateRootFormValues>({
    resolver: zodResolver(CreateRootFormSchema),
    defaultValues: EMPTY_FORM,
  });
  const { errors } = form.formState;

  const close = (next: boolean) => {
    if (!next) {
      form.reset(EMPTY_FORM);
      createRoot.reset();
    }
    onOpenChange(next);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const created = await createRoot.mutateAsync(toRequest(values));
      const { root } = created;
      close(false);
      toast.success(`Started “${root.title}”`);
      if (onCreated !== undefined) {
        onCreated(created);
        return;
      }
      // The HEAD thread's id is the root id (spec §5.2).
      await navigate({
        from: "/p/$projectId",
        to: "/p/$projectId/r/$rootId/t/$threadId",
        params: { rootId: root.id, threadId: root.id },
      });
    } catch (error) {
      if (apiErrorCode(error) === "repo_invalid") {
        form.setError("repoPath", { message: errorMessage(error) });
      }
    }
  });

  const submitError =
    createRoot.isError && apiErrorCode(createRoot.error) !== "repo_invalid"
      ? errorMessage(createRoot.error)
      : null;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>New chat</DialogTitle>
            <DialogDescription>
              Start a root conversation bound to a git repo on the server machine.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field data-invalid={errors.title ? true : undefined}>
              <FieldLabel htmlFor="root-title">Title</FieldLabel>
              <Input
                id="root-title"
                autoComplete="off"
                aria-invalid={errors.title ? true : undefined}
                {...form.register("title")}
              />
              <FieldError errors={[errors.title]} />
            </Field>

            <Field data-invalid={errors.repoPath ? true : undefined}>
              <FieldLabel htmlFor="root-repo">Repo path</FieldLabel>
              <Input
                id="root-repo"
                placeholder="/Users/you/code/project"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className="font-mono"
                aria-invalid={errors.repoPath ? true : undefined}
                {...form.register("repoPath")}
              />
              <FieldDescription>Absolute path to a git repository.</FieldDescription>
              <FieldError errors={[errors.repoPath]} />
            </Field>

            <Field>
              <FieldLabel htmlFor="root-branch">Base branch</FieldLabel>
              <Input
                id="root-branch"
                placeholder="Current branch"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className="font-mono"
                {...form.register("baseBranch")}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="root-message">First message</FieldLabel>
              <Textarea
                id="root-message"
                rows={3}
                placeholder="Optional"
                {...form.register("message")}
              />
            </Field>
          </FieldGroup>

          {submitError ? (
            <Alert variant="destructive">
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={createRoot.isPending}>
              {createRoot.isPending ? <Spinner data-icon="inline-start" /> : null}
              Start chat
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
