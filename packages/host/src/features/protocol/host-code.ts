/**
 * Which code a host runs. Hosts outlive the server, so after an update some still run the code of
 * the server that started them; the server compares this id to stop giving them sessions.
 *
 * It is a hash of the files, not a version or a commit: the working tree (`just dev`) has neither
 * for an edit, and a release that leaves the host alone keeps its hosts.
 *
 * The server imports this file as source, so it uses relative imports only.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../../../../", import.meta.url));

/**
 * What a host process loads: its source, the one shared folder it imports
 * (`package-boundary.test.ts` holds it to that), and the dependencies it installs.
 */
const FOLDERS = ["packages/host/src", "packages/shared/src/features/work-folders", "patches"];
const FILES = ["packages/host/package.json", "bun.lock"];

/** The id of the host code in the repo or release at `root`, by default the one this runs from. */
export async function hostCodeId(root: string = REPO): Promise<string> {
  const listed = await Promise.all(FOLDERS.map((folder) => filesIn(join(root, folder))));
  const paths = [...listed.flat(), ...FILES.map((file) => join(root, file))].sort();
  const contents = await Promise.all(paths.map((path) => readFile(path).catch(ifMissing)));
  const hash = createHash("sha256");
  for (const [index, path] of paths.entries()) {
    const content = contents[index];
    if (content === undefined) continue;
    // The length ends the content, so no two sets of files read the same.
    hash.update(`${relative(root, path)}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex").slice(0, 16);
}

async function filesIn(folder: string): Promise<string[]> {
  const entries = (await readdir(folder, { withFileTypes: true }).catch(ifMissing)) ?? [];
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : filesIn(path);
      return entry.isFile() ? [path] : [];
    }),
  );
  return found.flat();
}

/** An editor or git can remove a file between the listing and the read. */
function ifMissing(error: unknown): undefined {
  if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
  throw error;
}
