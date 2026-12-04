import { describe, expect, it } from "vitest";
import { findPiCheckBin } from "./pi-check-bin";

function detector(options: {
  readonly executable: readonly string[];
  readonly configured?: string | null;
  readonly envBin?: string;
  readonly path?: string;
}) {
  const executable = new Set(options.executable);
  return findPiCheckBin({
    configured: options.configured,
    env: options.envBin === undefined ? {} : { PI_CHECK_BIN: options.envBin },
    home: "/home/tester",
    cwd: "/repo",
    path: options.path ?? "/usr/local/bin:/usr/bin",
    isExecutable: (candidate) => executable.has(candidate),
  });
}

describe("findPiCheckBin", () => {
  it("prefers an explicit configured binary", () => {
    expect(
      detector({
        configured: "/custom/pi-check",
        envBin: "/env/pi-check",
        executable: ["/custom/pi-check", "/env/pi-check"],
      }),
    ).toEqual({ kind: "found", bin: "/custom/pi-check", source: "configured" });
  });

  it("uses PI_CHECK_BIN when no explicit option is supplied", () => {
    expect(
      detector({ envBin: "~/bin/pi-check", executable: ["/home/tester/bin/pi-check"] }),
    ).toEqual({ kind: "found", bin: "/home/tester/bin/pi-check", source: "environment" });
  });

  it("falls through a missing configured path to the managed Pi binary", () => {
    expect(
      detector({
        envBin: "/missing/pi-check",
        executable: ["/home/tester/.pi/agent/bin/pi-check"],
      }),
    ).toEqual({
      kind: "found",
      bin: "/home/tester/.pi/agent/bin/pi-check",
      source: "managed",
      missingConfigured: "/missing/pi-check",
    });
  });

  it("finds pi-check on PATH after managed and legacy locations", () => {
    expect(
      detector({
        executable: ["/usr/local/bin/pi-check"],
      }),
    ).toEqual({ kind: "found", bin: "/usr/local/bin/pi-check", source: "path" });
  });

  it("supports the legacy local-bin location", () => {
    expect(
      detector({
        executable: ["/home/tester/.local/bin/pi-check"],
      }),
    ).toEqual({
      kind: "found",
      bin: "/home/tester/.local/bin/pi-check",
      source: "legacy",
    });
  });

  it("allows explicit opt-out with PI_CHECK_BIN=off", () => {
    expect(
      detector({ envBin: "off", executable: ["/home/tester/.pi/agent/bin/pi-check"] }),
    ).toEqual({
      kind: "disabled",
    });
  });

  it("reports unavailable when no candidate is executable", () => {
    expect(detector({ executable: [] })).toEqual({ kind: "missing" });
  });
});
