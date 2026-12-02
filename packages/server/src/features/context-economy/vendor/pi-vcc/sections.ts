// SPDX-License-Identifier: MIT
// Copyright (c) sting8k. License text: ./LICENSE.
// source: @sting8k/pi-vcc@0.12.1 src/sections.ts
export interface SectionData {
  filesAndChanges: string[];
  commits: string[];
  userMessages: string[];
  /** Populated only when settings.trackCommands is non-empty -- see
   * core/settings.ts. Empty array otherwise, same as any other section
   * with nothing to report. */
  trackedCommands: string[];
  briefTranscript: string;
}
