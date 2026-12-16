import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createInstallsPendingFeature } from "@/features/harness/pi/installs/pending-feature";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";

let dir: string;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await tempDir("installs-pending-");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

it("answers 501 not_built on an install route", async () => {
  server = await bootTestServer({ dir, features: [createInstallsPendingFeature()] });
  const { token } = await pair(server);
  const res = await server.app.request(`${TEST_ORIGIN}/api/installs/preview`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      "content-type": "application/json",
    },
    body: "{}",
  });
  expect(res.status).toBe(501);
  expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("not_built");
});
