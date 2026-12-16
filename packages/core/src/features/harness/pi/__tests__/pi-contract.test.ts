/** The harness contract suite on the pi adapter over real pi hosts (CP5a slice C, F33). */
import { afterAll, vi } from "vitest";
import { runHarnessContract } from "../../port/contract-suite";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

runHarnessContract({ name: "pi", make: async () => piContractFixture() });
