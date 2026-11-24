/**
 * The jsdom tests run in `vmThreads` (vitest.config.ts): each worker keeps one jsdom and reuses it
 * across files, which halves the suite's CPU. A VM context only gets jsdom's globals, so Node's web
 * streams (msw and Streamdown use them) are passed through here, before `setup.ts` loads.
 */
import * as webStreams from "node:stream/web";

const STREAM_GLOBALS = [
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "TextEncoderStream",
  "TextDecoderStream",
  "CompressionStream",
  "DecompressionStream",
  "ByteLengthQueuingStrategy",
  "CountQueuingStrategy",
] as const;

for (const name of STREAM_GLOBALS) {
  if (!(name in globalThis)) {
    Object.defineProperty(globalThis, name, {
      value: webStreams[name],
      configurable: true,
      writable: true,
    });
  }
}
