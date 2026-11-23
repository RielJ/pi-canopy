import { serve } from "@hono/node-server";
import { pino } from "pino";
import { createApp } from "@/app/create-app";

const HOST = "127.0.0.1";
const DEFAULT_PORT = 7420;

const log = pino({ name: "pi-canopy" });
const port = Number(process.env["PI_CANOPY_PORT"] ?? DEFAULT_PORT);

const server = serve({ fetch: createApp().fetch, hostname: HOST, port }, (info) => {
  log.info({ host: info.address, port: info.port }, "server listening");
});

function shutdown(signal: NodeJS.Signals): void {
  log.info({ signal }, "shutting down");
  server.close(() => process.exit(0));
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
