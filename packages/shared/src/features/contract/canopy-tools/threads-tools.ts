/** The agent tool that proposes the threads of a plan. */
export const PROPOSE_THREADS_TOOL_NAME = "propose_threads";

/** The agent tool a driver calls to split its request into several features. */
export const SPLIT_REQUEST_TOOL_NAME = "split_request";

const STAYS_HERE = " (stays here)";
const NEW_DRIVER = " → new driver";

/** The approval card's detail of a split: one line per part, the first one staying here. */
export function splitDetail(parts: readonly { readonly title: string }[]): string {
  return parts
    .map((part, index) => `${part.title}${index === 0 ? STAYS_HERE : NEW_DRIVER}`)
    .join("\n");
}

/** The parts a {@link splitDetail} lists, for the split card. */
export function splitDetailParts(
  detail: string,
): readonly { readonly title: string; readonly stays: boolean }[] {
  return detail
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      if (line.endsWith(STAYS_HERE))
        return { title: line.slice(0, -STAYS_HERE.length), stays: true };
      const title = line.endsWith(NEW_DRIVER) ? line.slice(0, -NEW_DRIVER.length) : line;
      return { title, stays: false };
    });
}
