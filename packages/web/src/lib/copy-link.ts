import { toast } from "sonner";

/** Copies the page's address, with a toast either way. */
export function copyLink(): void {
  copyUrl(window.location.href);
}

/** Copies `text`, with a toast either way. */
export function copyText(text: string, copied: string): void {
  navigator.clipboard.writeText(text).then(
    () => toast.success(copied),
    () => toast.error("Couldn't copy it"),
  );
}

/** Copies `href` as an absolute URL (a path resolves against this page), with a toast either way. */
export function copyUrl(href: string): void {
  navigator.clipboard.writeText(new URL(href, window.location.href).href).then(
    () => toast.success("Link copied"),
    () => toast.error("Couldn't copy the link"),
  );
}
