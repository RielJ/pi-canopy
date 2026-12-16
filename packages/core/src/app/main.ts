import { runServer } from "./run-server";

// Boots on `$PI_CANOPY_PORT` (default 7420) and the data dir (`$PI_CANOPY_DATA_DIR`).
await runServer();
