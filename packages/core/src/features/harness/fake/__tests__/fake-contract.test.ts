import { runHarnessContract } from "../../port/contract-suite";
import type { ContractFixture } from "../../port/contract-fixture";
import type { OptionalCapability } from "../../port/capabilities";
import { FakeHarness, type FakeOff } from "../fake-harness";

function fakeFixture(off: FakeOff = {}): () => Promise<ContractFixture> {
  return async () => {
    let harness = new FakeHarness({ off });
    return {
      get harness() {
        return harness;
      },
      script: (turns) => harness.script(turns),
      holdCompaction: () => harness.holdCompaction(),
      release: (args) => harness.release(args),
      finishBackground: (args) => harness.finishBackground(args),
      restart: async () => {
        harness = new FakeHarness({ store: harness.store, off });
        return harness;
      },
      saveOutside: (message) => harness.saveOutside({ cwd: "/repo", message }),
      cwd: "/repo",
      model: { provider: "fake", id: "fake-large" },
      thinkingLevel: "high",
    };
  };
}

const ALL_OFF: Record<Exclude<OptionalCapability, "settingsPanel">, string> = {
  fork: "Off in this run.",
  setModel: "Off in this run.",
  setThinking: "Off in this run.",
  compact: "Off in this run.",
  retry: "Off in this run.",
  terminal: "Off in this run.",
  backgroundWork: "Off in this run.",
  usage: "Off in this run.",
  setupSteps: "Off in this run.",
  toolApprovals: "Off in this run.",
  nativeAsks: "Off in this run.",
  agentProfiles: "Off in this run.",
};

runHarnessContract({ name: "fake (all on)", make: fakeFixture() });
runHarnessContract({ name: "fake (all optional off)", make: fakeFixture(ALL_OFF) });
