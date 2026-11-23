import { chmod, open } from "node:fs/promises";

const OWNER_ONLY = 0o600;

/** Files SQLite keeps next to the database: WAL mode's log and shared-memory index, rollback mode's journal. */
const SIDE_FILE_SUFFIXES = ["-wal", "-shm", "-journal"] as const;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Make the SQLite database at `path` owner-only (0600) before SQLite opens it. `node:sqlite` takes no
 * file mode, so this creates the file first (an empty file is a valid empty database). SQLite then
 * creates `-wal`, `-shm` and `-journal` with the database file's mode (`findCreateFileMode` and
 * `unixOpenSharedMemory` in `os_unix.c`), so they are 0600 too. Files an older build left 0644 are
 * chmod-ed here.
 */
export async function preparePrivateSqliteFile(path: string): Promise<void> {
  const handle = await open(path, "a", OWNER_ONLY);
  try {
    await handle.chmod(OWNER_ONLY);
  } finally {
    await handle.close();
  }
  for (const suffix of SIDE_FILE_SUFFIXES) {
    try {
      await chmod(`${path}${suffix}`, OWNER_ONLY);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
}
