import type { UpdateStatus } from "@pi-canopy/shared/contract/devices/server-update";

/** The first 7 characters of a sha, as `git log --oneline` prints it. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** True while `release.sh` builds or the server waits to restart onto the new release. */
export function isUpdateInFlight(status: UpdateStatus | undefined): boolean {
  return (
    status?.available === true && (status.state === "building" || status.state === "restarting")
  );
}

/** `"42 s"`, `"3 min 5 s"`: the time since an update started. Negative spans read `"0 s"`. */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** `"3 new commits · feat: x"`; drops the count when git could not count them. */
export function behindText({ behind, subject }: { behind: number | null; subject: string }) {
  if (behind === null) return subject;
  const count = behind === 1 ? "1 new commit" : `${behind} new commits`;
  return subject === "" ? count : `${count} · ${subject}`;
}
