import type { HarnessSetupSteps } from "@/features/project-setup/setup-page";
import { PiExtensionsStep } from "./pi-extensions-step";
import { PiSkillsSkipNote, PiSkillsStep } from "./pi-skills-step";

/** By the ids pi's adapter gives its steps (`core/src/features/harness/pi/pi-harness.ts`). */
export const PI_SETUP_STEPS: HarnessSetupSteps = {
  "pi:skills": { Body: PiSkillsStep, SkipNote: PiSkillsSkipNote },
  "pi:extensions": { Body: PiExtensionsStep },
};
