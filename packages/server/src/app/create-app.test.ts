import { describe, expect, it } from "vitest";
import { createApp } from "@/app/create-app";
import { version } from "@/app/version";

describe("GET /healthz", () => {
  it("returns ok and the server version", async () => {
    const res = await createApp().request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version });
  });
});
