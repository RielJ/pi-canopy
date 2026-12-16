/**
 * A port pi-canopy cannot listen on, said plainly. Startup probes the port before the harness
 * opens, so a taken port fails in a second instead of after every feature has started; the real
 * listen maps the same errors in case the port is taken in between.
 */
import { createServer } from "node:net";
import { z } from "zod";

/** The address the server listens on, and the config file that sets its port. */
export type ListenAddress = {
  readonly bind: string;
  readonly port: number;
  readonly configJson: string;
};

/** Startup logs only `message`: it says what happened and how to fix it, so a stack adds nothing. */
export class PortUnavailableError extends Error {
  override readonly name = "PortUnavailableError";
}

/** A Node system error, as `listen` raises it. */
const SystemErrorSchema = z.object({ code: z.string() });

/** A {@link PortUnavailableError} for a listen error that means the port cannot be used, else null. */
export function portUnavailable(
  error: unknown,
  { bind, port, configJson }: ListenAddress,
): PortUnavailableError | null {
  const another =
    `start pi-canopy on another port: \`PI_CANOPY_PORT=${port + 1} pnpm canopy\`, ` +
    `or set "port" in ${configJson}.`;
  const parsed = SystemErrorSchema.safeParse(error);
  switch (parsed.success ? parsed.data.code : undefined) {
    case "EADDRINUSE":
      return new PortUnavailableError(
        `Port ${port} on ${bind} is already in use. Stop the program using it ` +
          `(\`lsof -nP -iTCP:${port} -sTCP:LISTEN\` shows which one), or ${another}`,
        { cause: error },
      );
    case "EACCES":
      return new PortUnavailableError(
        `Port ${port} on ${bind} needs extra permissions to listen on. Use a port above 1023: ${another}`,
        { cause: error },
      );
    case "EADDRNOTAVAIL":
      return new PortUnavailableError(
        `${bind} is not an address of this machine, so pi-canopy cannot listen on it. ` +
          `Fix "bind" in ${configJson}.`,
        { cause: error },
      );
    default:
      return null;
  }
}

/**
 * Resolves when `bind:port` can be listened on; rejects with a {@link PortUnavailableError} when it
 * cannot. The probe socket is closed before this resolves. Port 0 (the OS picks one) is skipped.
 */
export async function assertPortFree(address: ListenAddress): Promise<void> {
  if (address.port === 0) return;
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", (error) => reject(portUnavailable(error, address) ?? error));
    probe.listen(address.port, address.bind, () => probe.close(() => resolve()));
  });
}
