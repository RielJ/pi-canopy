import { PiExtensionsStep, PiSkillsStep } from "./pi-switch-steps";

/** By the ids pi's adapter gives its steps (`core/src/features/harness/pi/pi-harness.ts`). */
export const PI_SETUP_STEPS = {
  "pi:skills": PiSkillsStep,
  "pi:extensions": PiExtensionsStep,
} as const;
