import { findPiCheckBin } from "./pi-check-bin";

const result = findPiCheckBin();

switch (result.kind) {
  case "found": {
    const stale = result.missingConfigured
      ? `; PI_CHECK_BIN did not resolve: ${result.missingConfigured}`
      : "";
    process.stderr.write(`setup: pi-check found at ${result.bin} (${result.source}${stale})\n`);
    break;
  }
  case "disabled":
    process.stderr.write("setup: pi-check disabled by PI_CHECK_BIN=off; checks run directly\n");
    break;
  case "missing": {
    const stale = result.missingConfigured
      ? ` PI_CHECK_BIN did not resolve: ${result.missingConfigured}.`
      : "";
    process.stderr.write(
      `setup: pi-check not found.${stale} Checks run directly until pi-check is installed in ~/.pi/agent/bin, ~/.local/bin, or PATH.\n`,
    );
    break;
  }
}
