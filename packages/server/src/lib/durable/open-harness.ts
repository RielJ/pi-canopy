import type { Context } from "@earendil-works/chord/context";
import { Harness, type HarnessOptions, type Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { preparePrivateSqliteFile } from "@/lib/private-sqlite-file";

/**
 * A Harness and the Storage it runs on. Keep the Storage: `scanDocuments` exists only on `Storage`
 * (pi-durable 1.6.0 `dist/types.d.ts:1232`), not on `Tx`, `Session`, or `Harness`.
 */
export type OpenedHarness = {
  readonly harness: Harness;
  readonly storage: Storage;
};

/**
 * Open the SQLite file at `path` (created 0600 when absent, made 0600 when present) and a Harness over
 * it. Does not call `resume()`.
 */
export async function openSqliteHarness(input: {
  readonly path: string;
  readonly options: HarnessOptions;
  readonly context: Context;
}): Promise<OpenedHarness> {
  await preparePrivateSqliteFile(input.path);
  const storage = await openNodeSqliteStorage(input.path);
  const harness = await Harness.open(storage, input.options, input.context);
  return { harness, storage };
}
