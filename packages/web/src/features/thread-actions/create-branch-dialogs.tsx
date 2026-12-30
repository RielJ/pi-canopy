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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { zodResolver } from "@hookform/resolvers/zod";
import type { ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import {
  BuildExecutionSchema,
  type BuildExecution,
  ThreadModeSchema,
} from "@pi-canopy/shared/threads/thread-fields";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import type { BranchRef } from "./actions-context";
import { useAddBranch } from "./queries";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";

/** Shared request limits: title 1–200 characters, text not blank (`@pi-canopy/shared`). */
const Title = z.string().trim().min(1, "Enter a title.").max(200, "Keep it under 200 characters.");

type DialogProps = { open: boolean; onOpenChange: (open: boolean) => void };

/** "Open" in the success toast goes to the new branch; the user stays in the parent until then. */
export function useAnnounceBranch(rootId: string) {
  const navigate = useNavigate();
  return (message: string, threadId: string) =>
    toast.success(message, {
      action: {
        label: "Open",
        onClick: () =>
          void navigate({
            from: "/p/$projectId",
            to: "/p/$projectId/r/$rootId/t/$threadId",
            params: { rootId, threadId },
          }),
      },
    });
}

function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  pending,
  onSubmit,
  children,
}: DialogProps & {
  title: string;
  description: string;
  submitLabel: string;
  pending: boolean;
  onSubmit: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <form
          noValidate
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <FieldGroup>{children}</FieldGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {pending ? <Spinner data-icon="inline-start" /> : null}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The first line of a message, shortened, as a starting title for a fork from it. */
export function titleFrom(text: string): string {
  const line = text.trim().split("\n", 1)[0] ?? "";
  return line.length <= 60 ? line : `${line.slice(0, 59).trimEnd()}…`;
}

const AddBranchFormSchema = z.object({
  title: Title,
  brief: z.string().trim().min(1, "Say what the branch should do."),
  mode: ThreadModeSchema,
  execution: BuildExecutionSchema,
});

/**
 * FR-7: a draft branch in the parent's open fork group. Branch execution starts from the parent's
 * (W10.4) and goes into the branch's run settings. With `before`, the branch takes the place of that
 * node and gets its parent's execution. A refusal shows in the dialog and keeps the input.
 */
export function AddBranchDialog({
  threadId,
  rootId,
  spot,
  ...dialog
}: DialogProps & {
  /** The new branch's parent. */
  threadId: string;
  rootId: string;
  spot:
    | { readonly group: ForkGroupView; readonly parentExecution: BuildExecution }
    | { readonly before: BranchRef };
}) {
  const before = "before" in spot ? spot.before : undefined;
  const addBranch = useAddBranch(threadId);
  const requestId = useRequestId();
  const announce = useAnnounceBranch(rootId);
  const form = useForm({
    resolver: zodResolver(AddBranchFormSchema),
    defaultValues: {
      title: "",
      brief: "",
      mode: "discuss" as const,
      execution: "before" in spot ? ("queued" as const) : spot.parentExecution,
    },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit(async ({ execution, ...values }) => {
    const body = {
      ...values,
      ...(before === undefined ? { execution } : { beforeId: before.id }),
    };
    const created = await addBranch.mutateAsync({ ...body, requestId: requestId(body) });
    dialog.onOpenChange(false);
    announce(`Added “${values.title}”`, created.threadId);
  });

  return (
    <FormDialog
      {...dialog}
      title={before === undefined ? "Add branch" : `Add before “${before.title}”`}
      description={
        "before" in spot
          ? `The new branch takes the place of “${spot.before.title}”, which then waits for it.`
          : `A draft branch joins this fork (${spot.group.total === 1 ? "1 branch" : `${spot.group.total} branches`} so far). It starts when you open it and send a message.`
      }
      submitLabel="Add branch"
      pending={addBranch.isPending}
      onSubmit={() => void submit().catch(() => {})}
    >
      <Field data-invalid={errors.title ? true : undefined}>
        <FieldLabel htmlFor="branch-title">Title</FieldLabel>
        <Input
          id="branch-title"
          autoComplete="off"
          aria-invalid={errors.title ? true : undefined}
          {...form.register("title")}
        />
        <FieldError errors={[errors.title]} />
      </Field>
      <Field data-invalid={errors.brief ? true : undefined}>
        <FieldLabel htmlFor="branch-brief">Brief</FieldLabel>
        <Textarea
          id="branch-brief"
          rows={3}
          aria-invalid={errors.brief ? true : undefined}
          {...form.register("brief")}
        />
        <FieldDescription>The branch agent starts from this.</FieldDescription>
        <FieldError errors={[errors.brief]} />
      </Field>
      <Field>
        <FieldLabel id="branch-mode-label">Mode</FieldLabel>
        <Controller
          control={form.control}
          name="mode"
          render={({ field }) => (
            <ToggleGroup
              type="single"
              variant="outline"
              aria-labelledby="branch-mode-label"
              value={field.value}
              onValueChange={(value) => {
                const mode = ThreadModeSchema.safeParse(value);
                if (mode.success) field.onChange(mode.data);
              }}
            >
              <ToggleGroupItem value="discuss">Discuss</ToggleGroupItem>
              <ToggleGroupItem value="build">Build</ToggleGroupItem>
            </ToggleGroup>
          )}
        />
      </Field>
      {before === undefined ? (
        <Field>
          <FieldLabel id="branch-execution-label">Branch execution</FieldLabel>
          <Controller
            control={form.control}
            name="execution"
            render={({ field }) => (
              <ToggleGroup
                type="single"
                variant="outline"
                aria-labelledby="branch-execution-label"
                value={field.value}
                onValueChange={(value) => {
                  const execution = BuildExecutionSchema.safeParse(value);
                  if (execution.success) field.onChange(execution.data);
                }}
              >
                <ToggleGroupItem value="queued">Queued</ToggleGroupItem>
                <ToggleGroupItem value="off_queue">Off-queue</ToggleGroupItem>
              </ToggleGroup>
            )}
          />
        </Field>
      ) : null}
      {addBranch.isError ? (
        <FieldError className="wrap-anywhere">{errorMessage(addBranch.error)}</FieldError>
      ) : null}
    </FormDialog>
  );
}
