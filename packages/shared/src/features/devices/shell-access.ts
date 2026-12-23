import { z } from "zod";
import { RequestIdSchema } from "../route";

/** What the calling device may do with shells (spec SH-7). */
export const ThisDeviceSchema = z.object({
  /** The request came from the machine canopy runs on. It has shells and allows other devices to. */
  local: z.boolean(),
  /** Whether this device may open shells. Always true when `local`. */
  shells: z.boolean(),
});
export type ThisDevice = z.infer<typeof ThisDeviceSchema>;

/** `id` is the device's session id, never its token. */
export const DeviceParamsSchema = z.object({ id: z.string().min(1) });

export const SetDeviceShellsRequestSchema = z.object({
  requestId: RequestIdSchema,
  allowed: z.boolean(),
});
