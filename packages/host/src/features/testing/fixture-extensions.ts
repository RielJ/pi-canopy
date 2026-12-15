/**
 * Writes pi extensions and packages into a test's agent dir. Each registers one tool named after
 * it, so a test can tell from the model's tool list whether pi loaded it. Optionally counts its
 * module evaluations on `globalThis[counter]`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function extensionSource(toolName: string, counter?: string): string {
  const count = counter
    ? `const previous = globalThis[${JSON.stringify(counter)}];
globalThis[${JSON.stringify(counter)}] = (typeof previous === "number" ? previous : 0) + 1;
`
    : "";
  return `${count}export default function (pi) {
  pi.registerTool({
    name: ${JSON.stringify(toolName)},
    label: ${JSON.stringify(toolName)},
    description: "fixture tool",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: ${JSON.stringify(`${toolName} ran`)} }], details: undefined };
    },
  });
}
`;
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** `<agentDir>/extensions/<name>/index.ts`, a folder extension. */
export function writeFolderExtension(
  agentDir: string,
  name: string,
  toolName: string,
  counter?: string,
): string {
  const path = join(agentDir, "extensions", name, "index.ts");
  write(path, extensionSource(toolName, counter));
  return path;
}

/** `<agentDir>/extensions/<file>`, a single-file extension. */
export function writeFileExtension(agentDir: string, file: string, toolName: string): string {
  const path = join(agentDir, "extensions", file);
  write(path, extensionSource(toolName));
  return path;
}

/** A local package folder with a `pi.extensions` manifest. Add its path to settings `packages`. */
export function writePackage(root: string, name: string, toolName: string): string {
  const dir = join(root, name);
  write(
    join(dir, "package.json"),
    JSON.stringify({ name, version: "1.0.0", pi: { extensions: ["./ext.ts"] } }),
  );
  write(join(dir, "ext.ts"), extensionSource(toolName));
  return dir;
}

export function writeSettings(agentDir: string, settings: Record<string, unknown>): void {
  write(join(agentDir, "settings.json"), JSON.stringify(settings, null, 2));
}
