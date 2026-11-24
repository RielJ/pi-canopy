/** Stub: `lf-settings-web` replaces the body; keep the export name and props. */
export interface AddProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (projectId: string) => void;
}

export function AddProjectDialog({ open }: AddProjectDialogProps) {
  if (!open) return null;
  return <div data-add-project-stub="" />;
}
