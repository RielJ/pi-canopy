import { Hono } from "hono";
import { version } from "@/app/version";

export function createApp(): Hono {
  const app = new Hono();
  app.get("/healthz", (c) => c.json({ ok: true, version }));
  return app;
}
