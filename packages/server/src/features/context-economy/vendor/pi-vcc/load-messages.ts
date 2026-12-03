// SPDX-License-Identifier: MIT
// Copyright (c) sting8k. License text: ./LICENSE.
// source: @sting8k/pi-vcc@0.12.1 src/core/load-messages.ts
// pi-canopy: only the type. Messages come from Durable entries (../../vcc-recall-tool.ts), not a
// session JSONL file.
import type { Message } from "@earendil-works/pi-ai";
import type { RenderedEntry } from "./render-entries";

export interface LoadedMessages {
  rendered: RenderedEntry[];
  rawMessages: Message[];
}
