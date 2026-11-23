import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * The web client relays nothing itself: it applies the server's Durable values and Chord ops with
 * its own copy of the same libraries. Both packages must pin the same exact versions, so a bump
 * in one cannot silently drift from the other.
 */
const PINNED = ["@earendil-works/pi-durable", "@earendil-works/chord"] as const;

const PackageSchema = z.object({ dependencies: z.record(z.string(), z.string()) });

function dependencies(path: string): Record<string, string> {
  const json: unknown = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  return PackageSchema.parse(json).dependencies;
}

describe("Durable versions", () => {
  const web = dependencies("../../../package.json");
  const server = dependencies("../../../../server/package.json");

  it.each(PINNED)("web and server pin the same exact %s", (name) => {
    expect(web[name]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(web[name]).toBe(server[name]);
  });
});
