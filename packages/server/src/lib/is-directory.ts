import { stat } from "node:fs/promises";

/** Whether `path` is a directory on disk; `false` when it is missing or unreadable. */
export async function isDirectory(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch {
    return false;
  }
}
