/**
 * What the `afterTool` filter records on a tool result, under `details.contextEconomy`. The tool's
 * own details stay beside it. Durable persists these details on the stored `ToolResultMessage`
 * (spec §11, M0.4).
 */
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";
import { z } from "zod";
import { type BlobSha, isBlobSha } from "./blob-store";

export const DETAILS_KEY = "contextEconomy";

const FilterRecordSchema = z.object({
  filter: z.string(),
  rawBytes: z.number().int().nonnegative(),
  rawSha: z.string().refine(isBlobSha).optional(),
  sensitive: z.literal(true).optional(),
});

export type FilterRecord = {
  /** Registered filter name, such as "git log" or "*json". */
  readonly filter: string;
  /** UTF-8 bytes of the output before filtering. */
  readonly rawBytes: number;
  /** Blob holding the pre-filter text; absent for sensitive filters and ANSI-only changes. */
  readonly rawSha?: BlobSha;
  /** The filter hides secrets; the raw text was never stored. */
  readonly sensitive?: true;
};

function filterRecordJson(record: FilterRecord): JsonObject {
  return {
    filter: record.filter,
    rawBytes: record.rawBytes,
    ...(record.rawSha === undefined ? {} : { rawSha: record.rawSha }),
    ...(record.sensitive === undefined ? {} : { sensitive: true }),
  };
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The tool's details with the filter record added. An object keeps its keys; any other value moves
 * under `tool`, so nothing the tool reported is lost.
 */
export function withFilterRecord(details: JsonValue | undefined, record: FilterRecord): JsonObject {
  const entry = { [DETAILS_KEY]: filterRecordJson(record) };
  if (details === undefined) return entry;
  if (isJsonObject(details)) return { ...details, ...entry };
  return { tool: details, ...entry };
}

/** The filter record in a stored result's details, or undefined when none parses. */
export function readFilterRecord(details: unknown): FilterRecord | undefined {
  const parsed = z.object({ [DETAILS_KEY]: FilterRecordSchema }).safeParse(details);
  if (!parsed.success) return undefined;
  const { filter, rawBytes, rawSha, sensitive } = parsed.data[DETAILS_KEY];
  return {
    filter,
    rawBytes,
    ...(rawSha !== undefined && isBlobSha(rawSha) ? { rawSha } : {}),
    ...(sensitive === undefined ? {} : { sensitive }),
  };
}
