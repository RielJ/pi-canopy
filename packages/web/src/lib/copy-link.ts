import { toast } from "sonner";

/** Copies the page's address, with a toast either way. */
export function copyLink(): void {
  navigator.clipboard.writeText(window.location.href).then(
    () => toast.success("Link copied"),
    () => toast.error("Couldn't copy the link"),
  );
}
