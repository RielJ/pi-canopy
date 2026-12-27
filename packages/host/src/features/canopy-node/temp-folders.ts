/** The machine's temp folders, for the guard's path checks and for `shell-writes.ts`. */
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";

export function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Each temp folder by its name and its real path (`/tmp` is `/private/tmp` on macOS). `TMPDIR` can
 * be anything, so a folder that is or holds the home folder does not count.
 */
export function tempFolders({
  tmp = tmpdir(),
  home = homedir(),
}: { readonly tmp?: string; readonly home?: string } = {}): string[] {
  const homes = [resolve(home), realPath(home)];
  const folders = [tmp, "/tmp", "/var/tmp"]
    .filter((folder) => isAbsolute(folder))
    .map((folder) => ({ name: resolve(folder), real: realPath(folder) }))
    .filter(
      ({ name, real }) => !homes.some((folder) => inside(name, folder) || inside(real, folder)),
    );
  return [...new Set(folders.flatMap(({ name, real }) => [name, real]))];
}
